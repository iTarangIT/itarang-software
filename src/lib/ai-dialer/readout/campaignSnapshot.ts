// The daily "Current Campaign Snapshot" (3 Dec 2026) — the pure half.
//
// Replaces the all-campaigns nightly readout email: one email per active
// campaign, every day at 19:20 IST, instead of waiting for a campaign to end.
// It shows the funnel, the outcome mix, retries, drops and the AI dialer
// quality KPIs, and compares the LAST 24 HOURS with the 24 HOURS BEFORE (the
// window the previous report covered). So no snapshot table is needed: both
// windows are re-derived from timestamps.
//
// Every dial is filed into exactly ONE bucket by its attempt status (the
// campaignLeadStatus vocabulary), so the buckets add up to "Calls attempted":
//
//   conversation   completed                       the dealer spoke
//   noTalk         hung_up, silent, no_conversation picked up, nobody spoke
//   machine        voicemail, switchboard          an answering machine / IVR
//   busy           busy, rejected
//   noAnswer       no_response
//   failed         failed
//
//   connected       = conversation + noTalk + machine (someone or something picked up)
//   pickup rate     = connected ÷ attempted
//   response rate   = conversations ÷ connected
//   drop rate       = (hung up before speaking + conversations that dropped
//                     mid-call or ended during the intro, rules 17 / 19)
//                     ÷ (conversations + hung up)
//
// Qualified / Interested / Not interested are LEADS (counted once each) from
// ai_call_outcomes categories. Qualified = interested + a callback (AI or
// sales) + asked for a Sales Manager.
//
// The Improving / Declining / Flat verdict is decided HERE, from the numbers,
// never by the AI. The AI only writes the issues and the actions
// (snapshotInsights.ts).
//
// Pure: no database, no clock (`now` is passed in). The I/O is in
// campaignSnapshotQuery.ts.

import type { ReadoutRow } from "./readout";

// ── Inputs ───────────────────────────────────────────────────────────────────

export type SnapshotCampaign = {
    id: string;
    name: string;
    provider: string;
    status: string;
    startedAt: string; // ISO
    completedAt: string | null; // ISO
    totalLeads: number;
    maxRetries: number | null;
};

export type SnapshotAttempt = {
    status: string;
    at: string; // ISO
    /** Dispositions v3 rule number, when the dial has one. */
    rule: string | null;
    durationSecs: number | null;
};

export type SnapshotOutcome = { leadId: string; category: string; at: string };

export type SnapshotLead = {
    status: string;
    attemptCount: number;
    nextAttemptAt: string | null;
};

export type SnapshotInput = {
    now: Date;
    campaign: SnapshotCampaign;
    attempts: ReadonlyArray<SnapshotAttempt>;
    outcomes: ReadonlyArray<SnapshotOutcome>;
    leads: ReadonlyArray<SnapshotLead>;
    /** readoutRow over this campaign's dials in each window (quality KPIs). */
    kpiLast: ReadoutRow | null;
    kpiPrev: ReadoutRow | null;
};

// ── Outputs ──────────────────────────────────────────────────────────────────

export type WindowStats = {
    attempted: number;
    connected: number;
    conversations: number;
    noTalk: number;
    machine: number;
    busy: number;
    noAnswer: number;
    failed: number;
    drops: number;
    /** Whole percent; null when the base is 0. */
    pickupPct: number | null;
    responsePct: number | null;
    dropPct: number | null;
    /** Mean seconds of the conversations that have a duration; null with none. */
    avgConversationSecs: number | null;
    qualified: number;
    interested: number;
    notInterested: number;
};

export type RetryStatus = {
    /** A redial is booked (campaign still live). */
    booked: number;
    /** Not reached and no redial left. */
    exhausted: number;
    /** Never dialled yet. */
    notDialled: number;
    /** The dealer spoke at least once. */
    reached: number;
};

export type Verdict = "improving" | "declining" | "flat" | "no_data";

export type CampaignSnapshot = {
    campaign: SnapshotCampaign;
    /** IST date the report is for, YYYY-MM-DD. */
    day: string;
    /** Day N of the campaign (1 = the day it started). */
    dayNumber: number;
    /** Finished in the last 24 h — this is its last report. */
    final: boolean;
    last: WindowStats;
    prev: WindowStats;
    total: WindowStats;
    retry: RetryStatus;
    kpiLast: ReadoutRow | null;
    kpiPrev: ReadoutRow | null;
    verdict: Verdict;
    /** Why the verdict, one short line per moved metric. */
    verdictReasons: string[];
};

export type SnapshotInsights = {
    headline: string;
    issues: string[];
    actions: string[];
};

// ── Buckets ──────────────────────────────────────────────────────────────────

const BUCKET: Record<string, keyof Pick<WindowStats, "conversations" | "noTalk" | "machine" | "busy" | "noAnswer" | "failed">> = {
    completed: "conversations",
    hung_up: "noTalk",
    silent: "noTalk",
    no_conversation: "noTalk",
    voicemail: "machine",
    switchboard: "machine",
    busy: "busy",
    rejected: "busy",
    no_response: "noAnswer",
    failed: "failed",
};

/** v3 rules that end a conversation early: 17 dropped mid-call, 19 hung up during the intro. */
export const DROP_RULES: ReadonlySet<string> = new Set(["17", "19"]);

/** ai_call_outcomes categories that count as Qualified. */
export const QUALIFIED_CATEGORIES: ReadonlySet<string> = new Set([
    "interested",
    "callback_ai",
    "callback_sales",
    "sales_manager_request",
]);

const DAY_MS = 86_400_000;

const pct = (n: number, d: number): number | null => (d > 0 ? Math.round((n / d) * 100) : null);

function inWindow(iso: string, from: number | null, to: number): boolean {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return false;
    return t <= to && (from == null || t > from);
}

/** The stats of every dial / outcome with from < at <= to (from null = since the start). */
export function windowStats(
    attempts: ReadonlyArray<SnapshotAttempt>,
    outcomes: ReadonlyArray<SnapshotOutcome>,
    from: number | null,
    to: number,
): WindowStats {
    const s: WindowStats = {
        attempted: 0,
        connected: 0,
        conversations: 0,
        noTalk: 0,
        machine: 0,
        busy: 0,
        noAnswer: 0,
        failed: 0,
        drops: 0,
        pickupPct: null,
        responsePct: null,
        dropPct: null,
        avgConversationSecs: null,
        qualified: 0,
        interested: 0,
        notInterested: 0,
    };
    let durSum = 0;
    let durN = 0;
    let hungUp = 0;
    for (const a of attempts) {
        const bucket = BUCKET[a.status];
        if (!bucket || !inWindow(a.at, from, to)) continue;
        s.attempted += 1;
        s[bucket] += 1;
        if (a.status === "hung_up") hungUp += 1;
        if (bucket === "conversations") {
            if (a.rule != null && DROP_RULES.has(a.rule)) s.drops += 1;
            if (a.durationSecs != null && a.durationSecs > 0) {
                durSum += a.durationSecs;
                durN += 1;
            }
        }
    }
    s.drops += hungUp;
    s.connected = s.conversations + s.noTalk + s.machine;
    s.pickupPct = pct(s.connected, s.attempted);
    s.responsePct = pct(s.conversations, s.connected);
    s.dropPct = pct(s.drops, s.conversations + hungUp);
    s.avgConversationSecs = durN ? Math.round(durSum / durN) : null;

    // Leads, once each: the latest outcome inside the window decides.
    const latest = new Map<string, SnapshotOutcome>();
    for (const o of outcomes) {
        if (!inWindow(o.at, from, to)) continue;
        const prev = latest.get(o.leadId);
        if (!prev || Date.parse(o.at) >= Date.parse(prev.at)) latest.set(o.leadId, o);
    }
    for (const o of latest.values()) {
        if (QUALIFIED_CATEGORIES.has(o.category)) s.qualified += 1;
        if (o.category === "interested") s.interested += 1;
        if (o.category === "not_interested") s.notInterested += 1;
    }
    return s;
}

const LIVE = new Set(["running", "scheduled", "paused"]);

export function retryStatus(leads: ReadonlyArray<SnapshotLead>, campaignStatus: string): RetryStatus {
    const r: RetryStatus = { booked: 0, exhausted: 0, notDialled: 0, reached: 0 };
    const live = LIVE.has(campaignStatus);
    for (const l of leads) {
        if (l.status === "completed") r.reached += 1;
        else if (l.status === "pending" && l.attemptCount === 0) r.notDialled += 1;
        else if (l.nextAttemptAt && live) r.booked += 1;
        else if (l.status !== "pending" && l.status !== "calling" && l.status !== "skipped") r.exhausted += 1;
    }
    return r;
}

// ── Verdict ──────────────────────────────────────────────────────────────────

/** Fewer dials than this in either window and the verdict is not called. */
export const MIN_DIALS_FOR_VERDICT = 20;

type Move = { label: string; last: number | null; prev: number | null; higherIsBetter: boolean; threshold: number; unit: string };

/**
 * Improving / declining / flat, from the rates that matter, last 24 h vs the
 * 24 h before. A metric counts when it moved by at least its threshold; the
 * verdict is the side with more moves (a tie, or no moves, is flat).
 */
export function decideVerdict(
    last: WindowStats,
    prev: WindowStats,
    kpiLast: ReadoutRow | null,
    kpiPrev: ReadoutRow | null,
): { verdict: Verdict; reasons: string[] } {
    if (last.attempted < MIN_DIALS_FOR_VERDICT || prev.attempted < MIN_DIALS_FOR_VERDICT) {
        return { verdict: "no_data", reasons: [`Fewer than ${MIN_DIALS_FOR_VERDICT} dials in one of the two days — too few to compare.`] };
    }
    const moves: Move[] = [
        { label: "Pickup rate", last: last.pickupPct, prev: prev.pickupPct, higherIsBetter: true, threshold: 3, unit: " pts" },
        { label: "Response rate", last: last.responsePct, prev: prev.responsePct, higherIsBetter: true, threshold: 3, unit: " pts" },
        { label: "Drop rate", last: last.dropPct, prev: prev.dropPct, higherIsBetter: false, threshold: 3, unit: " pts" },
        {
            label: "Complete per 100 dials",
            last: kpiLast?.per100 ?? null,
            prev: kpiPrev?.per100 ?? null,
            higherIsBetter: true,
            threshold: 1,
            unit: "",
        },
    ];
    let up = 0;
    let down = 0;
    const reasons: string[] = [];
    for (const m of moves) {
        if (m.last == null || m.prev == null) continue;
        const diff = Math.round((m.last - m.prev) * 10) / 10;
        if (Math.abs(diff) < m.threshold) continue;
        const better = m.higherIsBetter ? diff > 0 : diff < 0;
        if (better) up += 1;
        else down += 1;
        reasons.push(`${m.label} ${diff > 0 ? "up" : "down"} ${Math.abs(diff)}${m.unit} (${m.prev} → ${m.last}) — ${better ? "better" : "worse"}`);
    }
    if (up === down) return { verdict: "flat", reasons: reasons.length ? reasons : ["No key rate moved enough to call."] };
    return { verdict: up > down ? "improving" : "declining", reasons };
}

// ── Build ────────────────────────────────────────────────────────────────────

/** IST calendar date of `t`, YYYY-MM-DD. */
export function istDate(t: number): string {
    return new Date(t + 330 * 60_000).toISOString().slice(0, 10);
}

export function buildCampaignSnapshot(input: SnapshotInput): CampaignSnapshot {
    const now = input.now.getTime();
    const t1 = now - DAY_MS;
    const t2 = now - 2 * DAY_MS;
    const last = windowStats(input.attempts, input.outcomes, t1, now);
    const prev = windowStats(input.attempts, input.outcomes, t2, t1);
    const total = windowStats(input.attempts, input.outcomes, null, now);
    const started = Date.parse(input.campaign.startedAt);
    const dayNumber = Number.isFinite(started)
        ? Math.max(1, Math.round((Date.parse(istDate(now)) - Date.parse(istDate(started))) / DAY_MS) + 1)
        : 1;
    const completedAt = input.campaign.completedAt ? Date.parse(input.campaign.completedAt) : NaN;
    const final = !LIVE.has(input.campaign.status) && Number.isFinite(completedAt) && completedAt > t1;
    const { verdict, reasons } = decideVerdict(last, prev, input.kpiLast, input.kpiPrev);
    return {
        campaign: input.campaign,
        day: istDate(now),
        dayNumber,
        final,
        last,
        prev,
        total,
        retry: retryStatus(input.leads, input.campaign.status),
        kpiLast: input.kpiLast,
        kpiPrev: input.kpiPrev,
        verdict,
        verdictReasons: reasons,
    };
}

/**
 * Send a report for this campaign today? When it dialled or finished in the
 * last 24 h, or is live and was started in the last 24 h. A live campaign that
 * has sat idle for a day (paused and forgotten, a window that never opens)
 * gets no email — a daily page of zeros is noise.
 */
export function wantsSnapshot(
    c: { status: string; startedAt: string | null; completedAt: string | null; lastDialAt: string | null },
    now: Date,
): boolean {
    const since = now.getTime() - DAY_MS;
    const recent = (iso: string | null) => iso != null && Date.parse(iso) > since;
    if (recent(c.lastDialAt) || recent(c.completedAt)) return true;
    return LIVE.has(c.status) && recent(c.startedAt);
}

// ── The numbers the AI may use ───────────────────────────────────────────────

/** How each figure is counted, so the AI does not pair a number with the wrong base. */
const FACT_DEFINITIONS = {
    attempted: "every dial, retries included",
    connected: "picked up by anyone: conversations + noTalk (picked up, nobody spoke) + machine (voicemail / IVR)",
    pickupPct: "connected / attempted",
    conversations: "the dealer actually spoke",
    responsePct: "conversations / connected",
    drops: "hung up before speaking + conversations that dropped mid-call or ended during the intro",
    dropPct: "drops / (conversations + hung up before speaking)",
    failed: "the call could not be placed or the line failed",
    qualified: "leads (once each) marked interested, a callback, or asked for a Sales Manager",
    retries: "leads now: booked = redial scheduled, exhausted = no redial left and never reached",
    completePer100Dials: "complete conversations per 100 dials (the AI dialer's main target)",
    goneIn15sPctOfHumans: "share of human calls that ended inside 15 seconds",
};

/** The facts handed to the AI — and the only figures its text may contain. */
export function snapshotFacts(s: CampaignSnapshot, meta: { version: string; changeTested: string }): Record<string, unknown> {
    const kpi = (r: ReadoutRow | null) =>
        r
            ? {
                  completePer100Dials: r.per100,
                  goneIn15sPctOfHumans: r.gone15Pct,
                  introRestartCalls: r.defects.introRestartCalls,
                  slowReplyCalls: r.defects.slowReplyCalls,
                  languageFlipCalls: r.defects.languageFlipCalls,
              }
            : null;
    return {
        campaign: s.campaign.name,
        provider: s.campaign.provider,
        status: s.campaign.status,
        dayNumber: s.dayNumber,
        finalReport: s.final,
        totalLeads: s.campaign.totalLeads,
        agentVersion: meta.version || null,
        changeTested: meta.changeTested || null,
        verdict: s.verdict,
        verdictReasons: s.verdictReasons,
        definitions: FACT_DEFINITIONS,
        last24h: s.last,
        previous24h: s.prev,
        campaignTotal: s.total,
        retries: s.retry,
        qualityLast24h: kpi(s.kpiLast),
        qualityPrevious24h: kpi(s.kpiPrev),
    };
}

/** Every number in the facts, as text ("12", "12.5"), for the invented-figure filter. */
export function factNumbers(facts: unknown): Set<string> {
    const out = new Set<string>();
    const walk = (v: unknown) => {
        if (typeof v === "number" && Number.isFinite(v)) {
            out.add(String(v));
            out.add(String(Math.abs(v)));
        } else if (typeof v === "string") {
            for (const m of v.match(/\d+(?:\.\d+)?/g) ?? []) out.add(m);
        } else if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(facts);
    return out;
}

/**
 * Keep only the AI's lines whose every figure is in the facts (or is a
 * difference of two of them, e.g. "pickup fell 6 pts" from 30 → 24). A
 * line with an invented number is dropped, not corrected.
 */
export function onlyKnownFigures(lines: ReadonlyArray<string>, known: Set<string>): string[] {
    const nums = [...known].map(Number).filter(Number.isFinite);
    const diffs = new Set<string>();
    for (const a of nums) for (const b of nums) if (a > b) diffs.add(String(Math.round((a - b) * 10) / 10));
    return lines.filter((line) =>
        (line.match(/\d+(?:\.\d+)?/g) ?? []).every((n) => known.has(n) || diffs.has(n) || known.has(String(Number(n)))),
    );
}

/** The AI's raw JSON → clean insights, or null when unusable. */
export function parseInsights(raw: unknown, known: Set<string>): SnapshotInsights | null {
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Record<string, unknown>;
    const strs = (v: unknown) =>
        Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim().slice(0, 300)) : [];
    const headline = typeof r.headline === "string" ? r.headline.trim().slice(0, 200) : "";
    const issues = onlyKnownFigures(strs(r.issues), known).slice(0, 4);
    const actions = onlyKnownFigures(strs(r.actions), known).slice(0, 4);
    const head = onlyKnownFigures(headline ? [headline] : [], known)[0] ?? "";
    if (!head && issues.length === 0 && actions.length === 0) return null;
    return { headline: head, issues, actions };
}

// ── Render ───────────────────────────────────────────────────────────────────

export const VERDICT_LABEL: Record<Verdict, string> = {
    improving: "Improving",
    declining: "Declining",
    flat: "Flat",
    no_data: "Too early to tell",
};

const VERDICT_COLOURS: Record<Verdict, { bg: string; border: string; fg: string }> = {
    improving: { bg: "#ecfdf5", border: "#a7f3d0", fg: "#065f46" },
    declining: { bg: "#fef2f2", border: "#fecaca", fg: "#991b1b" },
    flat: { bg: "#f3f4f6", border: "#e5e7eb", fg: "#374151" },
    no_data: { bg: "#f3f4f6", border: "#e5e7eb", fg: "#374151" },
};

function escapeHtml(s: string): string {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-03" → "3 Dec". */
function shortDay(day: string): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : day;
}

const fmtPct = (n: number | null) => (n == null ? "—" : `${n}%`);
const fmtSecs = (n: number | null) => (n == null ? "—" : n >= 60 ? `${Math.floor(n / 60)}m ${n % 60}s` : `${n}s`);
const fmtNum = (n: number | null) => (n == null ? "—" : Number.isInteger(n) ? String(n) : n.toFixed(1));

type RowSpec = {
    label: string;
    last: number | null;
    prev: number | null;
    total: number | null;
    fmt: (n: number | null) => string;
    /** true = up is good, false = down is good, null = neutral (volume). */
    higherIsBetter: boolean | null;
    /** Unit of the change: points for a rate, plain for a count. */
    pts?: boolean;
};

function change(r: RowSpec): { text: string; tone: "good" | "bad" | "neutral" } {
    if (r.last == null || r.prev == null) return { text: "—", tone: "neutral" };
    const diff = Math.round((r.last - r.prev) * 10) / 10;
    if (diff === 0) return { text: "=", tone: "neutral" };
    const arrow = diff > 0 ? "▲" : "▼";
    const text = `${arrow} ${fmtNum(Math.abs(diff))}${r.pts ? " pts" : r.fmt === fmtSecs ? "s" : ""}`;
    if (r.higherIsBetter == null) return { text, tone: "neutral" };
    return { text, tone: (diff > 0) === r.higherIsBetter ? "good" : "bad" };
}

function rowSpecs(s: CampaignSnapshot): { section: string; rows: RowSpec[] }[] {
    const k = (r: ReadoutRow | null, f: (r: ReadoutRow) => number | null) => (r ? f(r) : null);
    return [
        {
            section: "Funnel",
            rows: [
                { label: "Calls attempted", last: s.last.attempted, prev: s.prev.attempted, total: s.total.attempted, fmt: fmtNum, higherIsBetter: null },
                { label: "Calls connected", last: s.last.connected, prev: s.prev.connected, total: s.total.connected, fmt: fmtNum, higherIsBetter: null },
                { label: "Pickup rate", last: s.last.pickupPct, prev: s.prev.pickupPct, total: s.total.pickupPct, fmt: fmtPct, higherIsBetter: true, pts: true },
                { label: "Conversations started", last: s.last.conversations, prev: s.prev.conversations, total: s.total.conversations, fmt: fmtNum, higherIsBetter: true },
                { label: "Response rate", last: s.last.responsePct, prev: s.prev.responsePct, total: s.total.responsePct, fmt: fmtPct, higherIsBetter: true, pts: true },
                { label: "Avg conversation", last: s.last.avgConversationSecs, prev: s.prev.avgConversationSecs, total: s.total.avgConversationSecs, fmt: fmtSecs, higherIsBetter: true },
                { label: "Drop rate", last: s.last.dropPct, prev: s.prev.dropPct, total: s.total.dropPct, fmt: fmtPct, higherIsBetter: false, pts: true },
            ],
        },
        {
            section: "Outcomes",
            rows: [
                { label: "Qualified (leads)", last: s.last.qualified, prev: s.prev.qualified, total: s.total.qualified, fmt: fmtNum, higherIsBetter: true },
                { label: "Interested (leads)", last: s.last.interested, prev: s.prev.interested, total: s.total.interested, fmt: fmtNum, higherIsBetter: true },
                { label: "Not interested (leads)", last: s.last.notInterested, prev: s.prev.notInterested, total: s.total.notInterested, fmt: fmtNum, higherIsBetter: null },
                { label: "Busy / rejected", last: s.last.busy, prev: s.prev.busy, total: s.total.busy, fmt: fmtNum, higherIsBetter: null },
                { label: "No answer", last: s.last.noAnswer, prev: s.prev.noAnswer, total: s.total.noAnswer, fmt: fmtNum, higherIsBetter: null },
                { label: "Picked up, no talk", last: s.last.noTalk, prev: s.prev.noTalk, total: s.total.noTalk, fmt: fmtNum, higherIsBetter: null },
                { label: "Voicemail / IVR", last: s.last.machine, prev: s.prev.machine, total: s.total.machine, fmt: fmtNum, higherIsBetter: null },
                { label: "Failed", last: s.last.failed, prev: s.prev.failed, total: s.total.failed, fmt: fmtNum, higherIsBetter: false },
            ],
        },
        {
            section: "AI dialer KPIs",
            rows: [
                { label: "Complete per 100 dials", last: k(s.kpiLast, (r) => r.per100), prev: k(s.kpiPrev, (r) => r.per100), total: null, fmt: fmtNum, higherIsBetter: true },
                { label: "Gone in 15 s (of humans)", last: k(s.kpiLast, (r) => r.gone15Pct), prev: k(s.kpiPrev, (r) => r.gone15Pct), total: null, fmt: fmtPct, higherIsBetter: false, pts: true },
                { label: "Intro restarted (calls)", last: k(s.kpiLast, (r) => r.defects.introRestartCalls), prev: k(s.kpiPrev, (r) => r.defects.introRestartCalls), total: null, fmt: fmtNum, higherIsBetter: false },
                { label: "Slow reply > 2 s (calls)", last: k(s.kpiLast, (r) => r.defects.slowReplyCalls), prev: k(s.kpiPrev, (r) => r.defects.slowReplyCalls), total: null, fmt: fmtNum, higherIsBetter: false },
                { label: "Language flip (calls)", last: k(s.kpiLast, (r) => r.defects.languageFlipCalls), prev: k(s.kpiPrev, (r) => r.defects.languageFlipCalls), total: null, fmt: fmtNum, higherIsBetter: false },
            ],
        },
    ];
}

export type SnapshotMeta = { version: string; changeTested: string; campaignUrl: string | null };

export function snapshotSubject(s: CampaignSnapshot): string {
    return (
        `Campaign snapshot · ${s.campaign.name} · ${shortDay(s.day)}: ` +
        `${fmtPct(s.last.pickupPct)} pickup, ${s.last.qualified} qualified — ${VERDICT_LABEL[s.verdict]}` +
        (s.final ? " (final)" : "")
    );
}

const ZERO_ANSWER_MIN = 20;
const zeroAnswered = (s: CampaignSnapshot) => s.last.attempted >= ZERO_ANSWER_MIN && s.last.connected === 0;

/** Plain-text fallback, same content as the HTML. */
export function snapshotLines(s: CampaignSnapshot, meta: SnapshotMeta, insights: SnapshotInsights | null): string[] {
    const out: string[] = [];
    out.push(`CURRENT CAMPAIGN SNAPSHOT — ${s.campaign.name}${s.final ? " (FINAL REPORT)" : ""}`);
    out.push(
        `${shortDay(s.day)} · day ${s.dayNumber} · ${s.campaign.status} · ${s.campaign.provider} · ${s.campaign.totalLeads} leads`,
    );
    out.push(`Version: ${meta.version || "—"} · Change tested: ${meta.changeTested || "—"}`);
    if (zeroAnswered(s)) out.push(`ZERO ANSWERED in the last 24 h: ${s.last.attempted} dials, nobody picked up. Check the caller id and the provider route.`);
    out.push("");
    out.push(`Verdict: ${VERDICT_LABEL[s.verdict].toUpperCase()}`);
    for (const r of s.verdictReasons) out.push(`  - ${r}`);
    if (insights?.headline) out.push(insights.headline);
    for (const sec of rowSpecs(s)) {
        out.push("", `${sec.section.padEnd(26)}Last 24h Prev 24h   Change   Total`);
        for (const r of sec.rows) {
            out.push(
                [
                    r.label.padEnd(26),
                    r.fmt(r.last).padStart(8),
                    r.fmt(r.prev).padStart(9),
                    change(r).text.padStart(9),
                    (r.total == null ? "" : r.fmt(r.total)).padStart(8),
                ].join(""),
            );
        }
    }
    out.push(
        "",
        `Retries: ${s.retry.booked} redial booked · ${s.retry.exhausted} out of retries · ${s.retry.notDialled} not dialled yet · ${s.retry.reached} reached`,
    );
    out.push("", "Key issues (AI):");
    if (insights?.issues.length) for (const i of insights.issues) out.push(`  - ${i}`);
    else out.push(insights ? "  - None flagged." : "  - AI summary unavailable today.");
    out.push("", "Recommended actions (AI):");
    if (insights?.actions.length) for (const a of insights.actions) out.push(`  - ${a}`);
    else out.push(insights ? "  - None." : "  - AI summary unavailable today.");
    if (meta.campaignUrl) out.push("", `Open the campaign: ${meta.campaignUrl}`);
    out.push("", DEFINITIONS);
    return out;
}

const DEFINITIONS =
    "Last 24h vs Prev 24h = this report vs the window the previous report covered. Pickup = connected ÷ attempted. " +
    "Response = conversations ÷ connected. Drop = hung up before speaking or the conversation dropped / ended in the intro. " +
    "Qualified = interested, a callback, or asked for a Sales Manager.";

/** The HTML email. Inline styles only; fits a 360 px phone. */
export function snapshotHtml(s: CampaignSnapshot, meta: SnapshotMeta, insights: SnapshotInsights | null): string {
    const font = "font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif";
    const cell = "padding:6px 4px;border-bottom:1px solid #e5e7eb;text-align:right;white-space:nowrap";
    const headCell =
        "padding:6px 4px;border-bottom:1px solid #e5e7eb;text-align:right;vertical-align:bottom;" +
        "background:#f3f4f6;font-weight:600;color:#374151;font-size:11px;line-height:1.25";
    const tone = { good: "#047857", bad: "#b91c1c", neutral: "#6b7280" };
    const v = VERDICT_COLOURS[s.verdict];
    const out: string[] = [];

    out.push(`<div style="${font};font-size:14px;color:#111827;line-height:1.45;max-width:640px">`);
    out.push(
        `<p style="margin:0 0 2px;font-size:12px;color:#6b7280;text-transform:uppercase;letter-spacing:.04em">Current campaign snapshot${s.final ? " · final report" : ""}</p>`,
    );
    out.push(`<h2 style="margin:0 0 4px;font-size:18px">${escapeHtml(s.campaign.name)}</h2>`);
    out.push(
        `<p style="margin:0 0 4px;color:#4b5563;font-size:13px">${escapeHtml(
            `${shortDay(s.day)} · day ${s.dayNumber} · ${s.campaign.status} · ${s.campaign.provider} · ${s.campaign.totalLeads} leads`,
        )}</p>`,
    );
    out.push(
        `<p style="margin:0 0 12px;color:#4b5563;font-size:13px"><b>Version:</b> ${escapeHtml(meta.version || "—")} &nbsp;·&nbsp; <b>Change tested:</b> ${escapeHtml(meta.changeTested || "—")}</p>`,
    );

    if (zeroAnswered(s)) {
        out.push(
            `<p style="margin:0 0 12px;padding:10px 12px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-weight:600">` +
                `ZERO ANSWERED in the last 24 h: ${s.last.attempted} dials and nobody picked up. Check the caller id and the provider route.</p>`,
        );
    }

    out.push(
        `<div style="margin:0 0 14px;padding:10px 12px;background:${v.bg};border:1px solid ${v.border};color:${v.fg}">` +
            `<div style="font-weight:700;font-size:15px">${VERDICT_LABEL[s.verdict]}</div>` +
            (insights?.headline ? `<div style="margin-top:2px">${escapeHtml(insights.headline)}</div>` : "") +
            (s.verdictReasons.length
                ? `<ul style="margin:6px 0 0;padding-left:18px;font-size:13px">${s.verdictReasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}</ul>`
                : "") +
            `</div>`,
    );

    for (const sec of rowSpecs(s)) {
        out.push(`<p style="margin:16px 0 6px;font-weight:600">${sec.section}</p>`);
        out.push(`<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;font-size:13px">`);
        out.push(
            `<tr><th style="${headCell};text-align:left">&nbsp;</th><th style="${headCell}">Last<br>24 h</th>` +
                `<th style="${headCell}">Prev<br>24 h</th><th style="${headCell}">Change</th><th style="${headCell}">Total</th></tr>`,
        );
        for (const r of sec.rows) {
            const c = change(r);
            out.push(
                `<tr><td style="${cell};text-align:left;white-space:normal">${escapeHtml(r.label)}</td>` +
                    `<td style="${cell};font-weight:600">${escapeHtml(r.fmt(r.last))}</td>` +
                    `<td style="${cell}">${escapeHtml(r.fmt(r.prev))}</td>` +
                    `<td style="${cell};color:${tone[c.tone]}">${escapeHtml(c.text)}</td>` +
                    `<td style="${cell};color:#4b5563">${r.total == null ? "" : escapeHtml(r.fmt(r.total))}</td></tr>`,
            );
        }
        out.push("</table>");
    }

    const retry: Array<[string, number]> = [
        ["Redial booked", s.retry.booked],
        ["Out of retries, not reached", s.retry.exhausted],
        ["Not dialled yet", s.retry.notDialled],
        ["Reached (dealer spoke)", s.retry.reached],
    ];
    out.push(
        `<p style="margin:16px 0 6px;font-weight:600">Retry status <span style="font-weight:400;color:#6b7280">(leads, now${
            s.campaign.maxRetries != null ? ` · up to ${s.campaign.maxRetries} redials each` : " · auto-retry off"
        })</span></p>`,
    );
    out.push(`<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:13px">`);
    for (const [label, n] of retry) {
        out.push(`<tr><td style="${cell};text-align:left;padding-left:0">${label}</td><td style="${cell};font-weight:600">${n}</td></tr>`);
    }
    out.push("</table>");

    const list = (title: string, items: string[] | undefined, empty: string) => {
        out.push(`<p style="margin:16px 0 4px;font-weight:600">${title}</p>`);
        if (!insights) out.push(`<p style="margin:0;color:#6b7280;font-size:13px">AI summary unavailable today.</p>`);
        else if (!items?.length) out.push(`<p style="margin:0;color:#6b7280;font-size:13px">${empty}</p>`);
        else out.push(`<ul style="margin:0;padding-left:18px">${items.map((i) => `<li style="margin:2px 0">${escapeHtml(i)}</li>`).join("")}</ul>`);
    };
    list("Key issues", insights?.issues, "None flagged.");
    list("Recommended actions", insights?.actions, "None.");
    if (insights) out.push(`<p style="margin:4px 0 0;color:#9ca3af;font-size:11px">Issues and actions are AI-written from the numbers above.</p>`);

    if (meta.campaignUrl) {
        out.push(
            `<p style="margin:18px 0 0"><a href="${escapeHtml(meta.campaignUrl)}" style="color:#1d4ed8">Open the campaign →</a></p>`,
        );
    }
    out.push(`<p style="margin:18px 0 0;color:#6b7280;font-size:11px">${escapeHtml(DEFINITIONS)}</p>`);
    out.push("</div>");
    return out.join("\n");
}
