// Print the AI dialer daily report. Read-only unless --send; safe on production.
//
//   Campaign snapshots (the 19:20 IST email since 3 Dec 2026):
//     node --import tsx --env-file=.env.local scripts/ai-dialer-nightly-readout.ts --snapshot
//         [--campaign=<id>]     only this campaign (printing works for any campaign;
//                               --send only for one due a snapshot today)
//         [--at=<ISO time>]     report as if it were that moment (replay a past day)
//         [--no-ai]             skip the AI issues / actions
//         [--html=<dir>]        also write each email's HTML to <dir>/<campaign id>.html
//         [--send]              email them now (to Settings › Dialer alerts)
//         [--to=a@x.com,b@y.com] with --send: email only these addresses instead
//
//   The old all-campaigns quality table (no longer emailed):
//     node --import tsx --env-file=.env.local scripts/ai-dialer-nightly-readout.ts [--days=7]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { db } from "../src/lib/db";
import { buildReadout } from "../src/lib/ai-dialer/readout/readoutQuery";
import { readoutLines } from "../src/lib/ai-dialer/readout/readout";
import { getDialerAlertSettings } from "../src/lib/ai-dialer/dialerAlerts";
import {
    activeSnapshotCampaigns,
    renderCampaignSnapshot,
    runDailyCampaignSnapshots,
} from "../src/lib/ai-dialer/readout/campaignSnapshotQuery";
import type { SnapshotCampaign } from "../src/lib/ai-dialer/readout/campaignSnapshot";

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const flag = (name: string) => process.argv.includes(`--${name}`);

async function oneCampaign(id: string): Promise<SnapshotCampaign | null> {
    const r = (await db.execute(sql`
        SELECT id, name, provider, status, started_at, completed_at, total_leads, max_retries
          FROM dialer_campaigns WHERE id = ${id}
    `)) as unknown;
    const x = (Array.isArray(r) ? r : ((r as { rows?: unknown[] }).rows ?? []))[0] as Record<string, unknown> | undefined;
    if (!x) return null;
    const iso = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));
    return {
        id: String(x.id),
        name: String(x.name),
        provider: String(x.provider ?? ""),
        status: String(x.status),
        startedAt: iso(x.started_at) ?? new Date().toISOString(),
        completedAt: iso(x.completed_at),
        totalLeads: Number(x.total_leads ?? 0),
        maxRetries: x.max_retries == null ? null : Number(x.max_retries),
    };
}

async function snapshots() {
    const at = arg("at");
    const now = at ? new Date(at) : new Date();
    if (Number.isNaN(now.getTime())) throw new Error(`--at is not a date: ${at}`);
    const id = arg("campaign");
    const campaigns = id
        ? [await oneCampaign(id)].filter((c): c is SnapshotCampaign => c != null)
        : await activeSnapshotCampaigns(now);
    console.log(`${campaigns.length} campaign(s)${id ? "" : " due a snapshot today"}\n`);
    const htmlDir = arg("html");
    if (htmlDir) mkdirSync(htmlDir, { recursive: true });
    for (const c of campaigns) {
        const r = await renderCampaignSnapshot(c, now, { ai: !flag("no-ai") });
        console.log("=".repeat(78));
        console.log(`Subject: ${r.subject}\n`);
        console.log(r.text);
        console.log();
        if (htmlDir) {
            const file = join(htmlDir, `${c.id.replace(/[^\w-]/g, "_")}.html`);
            writeFileSync(file, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">${r.html}`);
            console.log(`HTML: ${file}\n`);
        }
    }
    if (flag("send")) {
        const to = arg("to")?.split(",").map((e) => e.trim()).filter(Boolean);
        console.log("sent:", JSON.stringify(await runDailyCampaignSnapshots(now, { to, campaignId: id })));
    }
}

async function legacy() {
    const days = Number(arg("days") ?? 7) || 7;
    const rows = await buildReadout(new Date(), days);
    const s = await getDialerAlertSettings();
    console.log(readoutLines(rows, { version: s.agentVersion, changeTested: s.changeTested }).join("\n"));
}

(flag("snapshot") ? snapshots() : legacy())
    .catch((e) => {
        console.error(e);
        process.exitCode = 1;
    })
    .finally(() => process.exit());
