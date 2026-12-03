// The daily "Current Campaign Snapshot" (3 Dec 2026) — the I/O half.
//
//   activeSnapshotCampaigns()  which campaigns get an email today (wantsSnapshot)
//   loadCampaignSnapshot()     one campaign's dials, outcomes, leads and KPIs → snapshot
//   runDailyCampaignSnapshots() the 19:20 IST job: one email per campaign to
//                              Settings › Dialer alerts. Replaces the
//                              all-campaigns nightly readout email.
//
// Read-only except for the email. The pure rules are in campaignSnapshot.ts.

import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { hasCallOutcomeTables } from "@/lib/ai/storage/callOutcomeStore";
import { hasDialDispositionTables } from "@/lib/ai/storage/dialDisposition";
import { crmBaseUrl } from "@/lib/assistant/config";
import { getDialerAlertSettings } from "../dialerAlerts";
import { readoutRow } from "./readout";
import { readoutDialsForCampaign, readoutRecipients } from "./readoutQuery";
import {
    buildCampaignSnapshot,
    snapshotHtml,
    snapshotLines,
    snapshotSubject,
    wantsSnapshot,
    type CampaignSnapshot,
    type SnapshotAttempt,
    type SnapshotCampaign,
    type SnapshotInsights,
    type SnapshotLead,
    type SnapshotOutcome,
} from "./campaignSnapshot";

const DAY_MS = 86_400_000;

function rowsOf<T>(r: unknown): T[] {
    return Array.isArray(r) ? (r as T[]) : ((r as { rows?: T[] }).rows ?? []);
}

const iso = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));

type CampaignRow = SnapshotCampaign & { lastDialAt: string | null };

/** Campaigns that may want a report: live, or touched in the last 48 h. wantsSnapshot decides. */
async function candidateCampaigns(now: Date): Promise<CampaignRow[]> {
    const since = new Date(now.getTime() - 2 * DAY_MS).toISOString();
    const r = rowsOf<Record<string, unknown>>(
        await db.execute(sql`
            SELECT c.id, c.name, c.provider, c.status, c.started_at, c.completed_at, c.total_leads, c.max_retries,
                   GREATEST(c.last_advanced_at,
                            (SELECT max(l.completed_at) FROM dialer_campaign_leads l WHERE l.campaign_id = c.id)) AS last_dial_at
              FROM dialer_campaigns c
             WHERE c.status IN ('running', 'scheduled', 'paused')
                OR c.completed_at > ${since}::timestamptz
                OR c.last_advanced_at > ${since}::timestamptz
             ORDER BY c.started_at
        `),
    );
    return r.map((x) => ({
        id: String(x.id),
        name: String(x.name ?? x.id),
        provider: String(x.provider ?? ""),
        status: String(x.status ?? ""),
        startedAt: iso(x.started_at) ?? now.toISOString(),
        completedAt: iso(x.completed_at),
        totalLeads: Number(x.total_leads ?? 0),
        maxRetries: x.max_retries == null ? null : Number(x.max_retries),
        lastDialAt: iso(x.last_dial_at),
    }));
}

export async function activeSnapshotCampaigns(now: Date = new Date()): Promise<SnapshotCampaign[]> {
    return (await candidateCampaigns(now)).filter((c) => wantsSnapshot(c, now));
}

/** Every dial of the campaign, from the rows' attempt history (retries included). */
async function campaignAttempts(campaignId: string): Promise<SnapshotAttempt[]> {
    const dispositions = await hasDialDispositionTables();
    const join = dispositions
        ? sql`LEFT JOIN ai_dial_dispositions d ON d.dial_key = a.call_id`
        : sql`LEFT JOIN (SELECT NULL::text AS dial_key, NULL::text AS rule_no, NULL::numeric AS duration_secs) d ON false`;
    const r = rowsOf<{ status: string; at: unknown; rule: string | null; duration: string | number | null }>(
        await db.execute(sql`
            WITH a AS (
                SELECT h ->> 'status' AS status, (h ->> 'at')::timestamptz AS at, NULLIF(h ->> 'call_id', '') AS call_id
                  FROM dialer_campaign_leads l
                 CROSS JOIN LATERAL jsonb_array_elements(l.attempt_history) h
                 WHERE l.campaign_id = ${campaignId}
                   AND jsonb_typeof(l.attempt_history) = 'array'
                   AND COALESCE(h ->> 'counted', 'true') <> 'false'
                UNION ALL
                -- Rows from before attempt_history: the row is its one attempt.
                SELECT l.status, COALESCE(l.completed_at, l.started_at), l.bolna_call_id
                  FROM dialer_campaign_leads l
                 WHERE l.campaign_id = ${campaignId}
                   AND (jsonb_typeof(l.attempt_history) IS DISTINCT FROM 'array' OR jsonb_array_length(l.attempt_history) = 0)
                   AND l.status NOT IN ('pending', 'calling', 'skipped')
            )
            SELECT a.status, a.at, d.rule_no AS rule, COALESCE(d.duration_secs, acl.call_duration) AS duration
              FROM a
              ${join}
              LEFT JOIN ai_call_logs acl ON acl.call_id = a.call_id
             WHERE a.at IS NOT NULL
        `),
    );
    return r.map((x) => ({
        status: x.status,
        at: iso(x.at) as string,
        rule: x.rule,
        durationSecs: x.duration == null ? null : Number(x.duration),
    }));
}

async function campaignOutcomes(campaignId: string): Promise<SnapshotOutcome[]> {
    if (!(await hasCallOutcomeTables())) return [];
    const r = rowsOf<{ lead_id: string | null; campaign_lead_id: string | null; category: string; created_at: unknown }>(
        await db.execute(sql`
            SELECT lead_id, campaign_lead_id, category, created_at
              FROM ai_call_outcomes
             WHERE campaign_id = ${campaignId}
        `),
    );
    return r
        .map((x) => ({ leadId: x.lead_id ?? x.campaign_lead_id ?? "", category: x.category, at: iso(x.created_at) as string }))
        .filter((o) => o.leadId !== "");
}

async function campaignLeads(campaignId: string): Promise<SnapshotLead[]> {
    const r = rowsOf<{ status: string; attempt_count: number; next_attempt_at: unknown }>(
        await db.execute(sql`
            SELECT status, attempt_count, next_attempt_at
              FROM dialer_campaign_leads
             WHERE campaign_id = ${campaignId}
        `),
    );
    return r.map((x) => ({ status: x.status, attemptCount: Number(x.attempt_count ?? 0), nextAttemptAt: iso(x.next_attempt_at) }));
}

async function kpiRow(campaignId: string, from: Date, to: Date) {
    const dials = await readoutDialsForCampaign(campaignId, from, to);
    if (dials.length === 0) return null;
    return readoutRow({ day: to.toISOString().slice(0, 10), dials, inbound: { total: 0, answered: 0 } });
}

export async function loadCampaignSnapshot(campaign: SnapshotCampaign, now: Date = new Date()): Promise<CampaignSnapshot> {
    const t1 = new Date(now.getTime() - DAY_MS);
    const t2 = new Date(now.getTime() - 2 * DAY_MS);
    const [attempts, outcomes, leads, kpiLast, kpiPrev] = await Promise.all([
        campaignAttempts(campaign.id),
        campaignOutcomes(campaign.id),
        campaignLeads(campaign.id),
        kpiRow(campaign.id, t1, now),
        kpiRow(campaign.id, t2, t1),
    ]);
    return buildCampaignSnapshot({ now, campaign, attempts, outcomes, leads, kpiLast, kpiPrev });
}

export type RenderedSnapshot = {
    snapshot: CampaignSnapshot;
    insights: SnapshotInsights | null;
    subject: string;
    text: string;
    html: string;
};

export async function renderCampaignSnapshot(
    campaign: SnapshotCampaign,
    now: Date = new Date(),
    opts: { ai?: boolean } = {},
): Promise<RenderedSnapshot> {
    const settings = await getDialerAlertSettings();
    const meta = {
        version: settings.agentVersion,
        changeTested: settings.changeTested,
        campaignUrl: `${crmBaseUrl()}/leads/campaigns/${encodeURIComponent(campaign.id)}`,
    };
    const snapshot = await loadCampaignSnapshot(campaign, now);
    // Lazy: the LLM client (langchain) only loads when the AI part runs.
    const insights =
        opts.ai === false ? null : await (await import("./snapshotInsights")).snapshotInsights(snapshot, meta);
    return {
        snapshot,
        insights,
        subject: snapshotSubject(snapshot),
        text: snapshotLines(snapshot, meta, insights).join("\n"),
        html: snapshotHtml(snapshot, meta, insights),
    };
}

/**
 * The daily job (19:20 IST): one email per campaign. A campaign that fails is
 * logged and skipped — the job only reports failure (and so is retried, which
 * would resend every email) when every campaign failed.
 */
export async function runDailyCampaignSnapshots(
    now: Date = new Date(),
    opts: { to?: string[]; campaignId?: string } = {},
): Promise<Record<string, unknown>> {
    const all = await activeSnapshotCampaigns(now);
    const campaigns = opts.campaignId ? all.filter((c) => c.id === opts.campaignId) : all;
    if (campaigns.length === 0) return { campaigns: 0, sent: 0, note: "no active campaigns" };
    const to = opts.to ?? (await readoutRecipients());
    if (to.length === 0) return { campaigns: campaigns.length, sent: 0, note: "no recipients" };
    const { sendEmail } = await import("@/lib/email/mailer");
    let sent = 0;
    const errors: string[] = [];
    for (const c of campaigns) {
        try {
            const r = await renderCampaignSnapshot(c, now);
            await sendEmail({ to, subject: r.subject, text: r.text, html: r.html });
            sent += 1;
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error(`[campaignSnapshot] ${c.id} (${c.name}) failed:`, msg);
            errors.push(`${c.name}: ${msg.slice(0, 120)}`);
        }
    }
    return {
        campaigns: campaigns.length,
        sent,
        recipients: to.length,
        ...(errors.length ? { errors } : {}),
        ...(sent === 0 ? { failed: true } : {}),
    };
}
