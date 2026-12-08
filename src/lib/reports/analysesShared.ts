// Reports › Analyses (Sales Head redesign, 6 Oct 2026). CLIENT-SAFE: types,
// the catalogue of the three analyses, and the pure helpers both the page and
// the builders use. The builders live in analyses.ts (server only).
//
// Every analysis returns the totals it shows AND the checks that prove they
// add up. A check is evaluated on every row and is never hidden: a failing one
// shows as "Breaks" with the row that broke it.

export const ANALYSIS_IDS = [
    "lead_sources",
    "ai_score",
    "meetings",
    "cohorts",
    "turnaround",
    "ai_outcomes",
    // 8 Dec 2026 (Kartik → Rushikesh): two plain reports for the Admin and
    // CEO review of the sales team — see analysesActivity.ts.
    "daily_activity",
    "target_achievement",
] as const;
export type AnalysisId = (typeof ANALYSIS_IDS)[number];

export function isAnalysisId(v: string | null | undefined): v is AnalysisId {
    return (ANALYSIS_IDS as readonly string[]).includes(v ?? "");
}

export interface AnalysisCheck {
    label: string;
    holds: boolean;
    /** Why it broke, naming the row. Empty when it holds. */
    detail: string;
}

export interface AnalysisPeriod {
    /** Inclusive IST calendar days, yyyy-mm-dd. */
    from: string;
    to: string;
}

// ── Lead sources ────────────────────────────────────────────────────────────

export const LEAD_SOURCE_GROUPS = ["door", "origin", "campaign"] as const;
export type LeadSourceGroup = (typeof LEAD_SOURCE_GROUPS)[number];

/** The funnel columns after "Leads in", in order. Each is a subset of the one before. */
export const FUNNEL_STEPS = ["not_with_sales", "assigned", "called", "quote_sent", "won", "converted"] as const;
export type FunnelStep = (typeof FUNNEL_STEPS)[number];

export interface LeadSourceRow {
    /** The group value as stored (door / origin code, campaign id); null = not recorded. */
    key: string | null;
    label: string;
    /** Under the label: origins and campaigns behind a door, the kind of a campaign. */
    sub: string;
    leads_in: number;
    not_with_sales: number;
    assigned: number;
    called: number;
    quote_sent: number;
    won: number;
    converted: number;
    /** assigned = open + onboarding + lost + converted. */
    open: number;
    onboarding: number;
    lost: number;
    top_lost_reason: string | null;
}

export interface LeadSourcesResult {
    period: AnalysisPeriod;
    group: LeadSourceGroup;
    total: LeadSourceRow;
    rows: LeadSourceRow[];
    checks: AnalysisCheck[];
}

// ── AI score accuracy ───────────────────────────────────────────────────────

export const AI_BANDS = ["81-100", "61-80", "41-60", "21-40", "0-20"] as const;
export const AI_NOT_SCORED = "not_scored";

export interface AiScoreRow {
    band: string;
    label: string;
    converted: number;
    lost: number;
    closed: number;
}

export interface AiScoreResult {
    period: AnalysisPeriod;
    rows: AiScoreRow[];
    total: AiScoreRow;
    checks: AnalysisCheck[];
}

// ── Meetings ────────────────────────────────────────────────────────────────

/**
 * One row per field person × city. The counting rules are the Sales Head Ops
 * dashboard's (src/lib/admin/salesDashboard.ts), so the two always agree:
 *   visits   one person, one dealer, one day with a visit that happened
 *   dealers  different dealers visited
 *   fresh    the person's first visit to that dealer (ID 185 — the rep's
 *            basis, src/lib/visits/freshRepeat.ts); repeat = the rest
 *   new_to_itarang  of the visits, the dealer's first visit by anyone
 *   planned  visits planned for a day in the period and still open
 */
export interface MeetingRow {
    manager_id: string | null;
    manager: string;
    inactive: boolean;
    city: string;
    visits: number;
    dealers: number;
    fresh: number;
    repeat: number;
    /** ID 185 — of the visits, the dealer's first visit by anyone. */
    new_to_itarang: number;
    planned: number;
    ground: number;
    calling: number;
    whatsapp: number;
}

export interface MeetingsResult {
    period: AnalysisPeriod;
    rows: MeetingRow[];
    total: MeetingRow;
    checks: AnalysisCheck[];
    /** Every field person (active ASMs and sales managers, plus anyone with visits), for the filter. */
    managers: { id: string; name: string; inactive: boolean }[];
    cities: string[];
    /** True while no visit has a meeting type other than ground — the type is not captured yet. */
    mode_not_captured: boolean;
}

// ── Grid analyses (A22 cohorts, A23 turnaround, A24 AI outcomes) ─────────────

/** The analyses drawn as one plain table: columns, rows, an optional total. */
export const GRID_ANALYSES = ["cohorts", "turnaround", "ai_outcomes"] as const;
export type GridAnalysisId = (typeof GRID_ANALYSES)[number];

export function isGridAnalysis(id: string): id is GridAnalysisId {
    return (GRID_ANALYSES as readonly string[]).includes(id);
}

export interface GridColumn {
    key: string;
    label: string;
    /**
     * text = the row label; count; days (one decimal); pct (0–100, one
     * decimal); money (₹, Indian grouping, no decimals); num (up to one
     * decimal, for a pro-rata target such as 12.5); fmt (a number the server
     * already wrote as words — ₹ or a unit per row — shown right-aligned).
     */
    kind: "text" | "count" | "days" | "pct" | "money" | "num" | "fmt";
    hint?: string;
}

export type GridRow = Record<string, string | number | null>;

export interface GridResult {
    kind: "grid";
    period: AnalysisPeriod;
    columns: GridColumn[];
    rows: GridRow[];
    total: GridRow | null;
    checks: AnalysisCheck[];
}

/** One cell as the table prints it. */
export function gridCell(v: string | number | null | undefined, kind: GridColumn["kind"]): string {
    if (v == null || v === "") return "—";
    if (kind === "text" || kind === "fmt") return String(v);
    const x = Number(v);
    if (!Number.isFinite(x)) return "—";
    if (kind === "count") return fmtNum(x);
    if (kind === "pct") return `${x.toFixed(1)}%`;
    if (kind === "money") return `₹${fmtNum(Math.round(x))}`;
    if (kind === "num") return Number.isInteger(x) ? fmtNum(x) : x.toFixed(1);
    return x.toFixed(1);
}

// ── Table reports (8 Dec 2026: daily activity, target achievement) ──────────

/**
 * The analyses that are plain REPORTS: one or more tables, each with its own
 * columns, rows and total, downloadable as one Excel file (a sheet per table)
 * or CSV. Kartik's ask (8 Dec): "a simple report, not a dashboard".
 */
export const TABLE_ANALYSES = ["daily_activity", "target_achievement"] as const;
export type TableAnalysisId = (typeof TABLE_ANALYSES)[number];

export function isTableAnalysis(id: string): id is TableAnalysisId {
    return (TABLE_ANALYSES as readonly string[]).includes(id);
}

/** How the rows of the Daily activity report are grouped. */
export const ACTIVITY_GROUPS = ["date", "person"] as const;
export type ActivityGroup = (typeof ACTIVITY_GROUPS)[number];

export interface ReportTable {
    key: string;
    title: string;
    /** One line under the title saying what the rows are. */
    note?: string;
    columns: GridColumn[];
    rows: GridRow[];
    total: GridRow | null;
    /** Shown when there are no rows. */
    empty?: string;
}

export interface ReportPerson {
    id: string;
    name: string;
    role: string | null;
    inactive: boolean;
}

export interface TablesResult {
    kind: "tables";
    /** The activity days the report covers (inclusive IST days). */
    period: AnalysisPeriod;
    /** YYYY-MM — the month whose targets the report reads (the period's end month). */
    target_month: string;
    /** The target month's working days, from the office calendar. */
    working_days: { total: number; elapsed: number };
    /** The filters the server applied, echoed back. */
    filters: { team: "all" | "field" | "inside"; person: string | null; group?: ActivityGroup };
    tables: ReportTable[];
    checks: AnalysisCheck[];
    /** Everyone the Person filter can pick (the sales team, plus anyone with activity or a target). */
    people: ReportPerson[];
}

export type AnalysisResult = LeadSourcesResult | AiScoreResult | MeetingsResult | GridResult | TablesResult;

// ── Catalogue (the cards) ───────────────────────────────────────────────────

export interface AnalysisMeta {
    id: AnalysisId;
    name: string;
    tag: "NEW" | "MOVED";
    decides: string;
    basis: string;
    cadence: string;
    who: string;
    dlLabel: string;
    /**
     * The Data downloads dataset the "Download these …" button opens — or
     * "report" when the button downloads this analysis itself as Excel.
     */
    dataset: "leads" | "visits" | "report";
    periodLabel: string;
    note: string;
    links: { from: string; to: string }[];
}

export const ANALYSES: AnalysisMeta[] = [
    {
        id: "lead_sources",
        name: "Lead sources",
        tag: "NEW",
        decides: "Which lead sources to feed and which to cut, down to each campaign.",
        basis: "the date the lead came in",
        cadence: "weekly",
        who: "CEO, Admin, Sales Head",
        dlLabel: "Download these leads",
        dataset: "leads",
        periodLabel: "Leads created",
        note:
            "Counts leads by the date they came in (IST), so it will not match a dashboard that counts what happened in the month. " +
            "Leads from the last 30 days are still moving through the steps; their numbers will rise. Replaces the old \"Source performance\" report.",
        links: [
            { from: "CEO overview · sales funnel", to: "By source, same period" },
            { from: "Sales Head dashboard · funnel", to: "By source, same period" },
            { from: "Each campaign, scraper run and upload batch", to: "Group by Campaign" },
            { from: "Old \"Source performance\" report", to: "Replaced by this" },
        ],
    },
    {
        id: "ai_score",
        name: "AI score accuracy",
        tag: "MOVED",
        decides: "Whether the AI score keeps deciding who gets called first.",
        basis: "the date the lead closed",
        cadence: "monthly",
        who: "CEO, Admin, Sales Head",
        dlLabel: "Download these leads",
        dataset: "leads",
        periodLabel: "Leads closed",
        note:
            "Closed means converted (admin approved, dealer live) or lost. Won and waiting for approval is not closed yet. " +
            "Leads the AI never scored are shown on their own row, not in 0–20. If a higher band ever converts worse than a lower one, " +
            "the score stops deciding call order until it is retrained.",
        links: [
            { from: "AI intent learning", to: "Is the score right?" },
            { from: "Old \"AI Score Accuracy\" report", to: "Replaced by this" },
        ],
    },
    {
        id: "meetings",
        name: "Meetings",
        tag: "MOVED",
        decides: "Whether field time goes to new dealers or repeat visits, by manager and city.",
        basis: "the meeting date",
        cadence: "month to date",
        who: "CEO, Admin, Sales Head",
        dlLabel: "Download these visits",
        dataset: "visits",
        periodLabel: "Meeting date",
        note:
            "Counted the same way as the Ops dashboard and the Sales Daily email: a visit is one person at one dealer on one day, and only visits that " +
            "happened count. Fresh is a visit on the dealer's first-ever visit day; every later visit is a repeat. Planned are visits booked for a day " +
            "in this period that have not happened yet. Every active ASM is listed, even with no visits.",
        links: [
            { from: "Sales Head dashboard · Field tab", to: "Meetings by city" },
            { from: "Old \"Meetings (MTD)\" report", to: "Replaced by this" },
        ],
    },
    {
        id: "cohorts",
        name: "Cohorts",
        tag: "NEW",
        decides: "How fast each month's new leads turn into dealers, and whether those dealers order again.",
        basis: "the month the lead was created",
        cadence: "monthly",
        who: "CEO, Admin, Sales Head",
        dlLabel: "Download these leads",
        dataset: "leads",
        periodLabel: "Leads created",
        note:
            "One row per month the leads were created (IST). Converted in month 1 = the same calendar month, month 2 = the next, and so on. " +
            "Reordered = a converted dealer with a second invoice on a later day (credit notes are not orders); its month counts from the lead's creation month too. " +
            "Recent months are still moving: their later columns fill in over time.",
        links: [{ from: "13 Oct call (A22)", to: "Cohort by lead creation month" }],
    },
    {
        id: "turnaround",
        name: "Turnaround",
        tag: "NEW",
        decides: "Which stage of the sale is slow: getting to the dealer, quoting, billing, or the repeat order.",
        basis: "the date the lead was created",
        cadence: "monthly",
        who: "CEO, Admin, Sales Head",
        dlLabel: "Download these leads",
        dataset: "leads",
        periodLabel: "Leads created",
        note:
            "For leads created in the period: working days (Mon–Sat, holidays off) from the lead to its first visit, from that visit to the first quote, " +
            "and from the quote to the first invoice (dispatch; payment is not tracked); then calendar days from the 1st to the 2nd invoice and the 2nd to the 3rd. " +
            "A step is counted only for leads that reached it, in order. Median and the slowest 1 in 10.",
        links: [
            { from: "13 Oct call (A23)", to: "Time between stages" },
            { from: "Sales Head dashboard · Speed", to: "The longer stages, here" },
        ],
    },
    {
        id: "ai_outcomes",
        name: "AI score outcomes",
        tag: "NEW",
        decides: "Whether the AI score picks dealers who onboard and buy — judged apart from leads the team handled late.",
        basis: "the date the lead was created",
        cadence: "monthly",
        who: "CEO, Admin, Sales Head",
        dlLabel: "Download these leads",
        dataset: "leads",
        periodLabel: "Leads created",
        note:
            "Accuracy = of the leads the AI scored, the share that submitted onboarding and that got a first invoice within 30 and 60 days of coming in. " +
            "Handled late = the first call missed its time limit (owner or Hot clock) or the field visit missed its limit; those leads are shown on their own rows " +
            "so a slow follow-up is not read as a wrong score. Leads younger than 60 days are still inside the window.",
        links: [
            { from: "13 Oct call (A24)", to: "How AI score accuracy is measured" },
            { from: "AI score accuracy", to: "Converted vs lost by band" },
        ],
    },
    {
        id: "daily_activity",
        name: "Daily activity",
        tag: "NEW",
        decides: "Whether the sales team did the day's work: every activity by date, against the targets the CEO set.",
        basis: "the day the activity happened",
        cadence: "daily / weekly review",
        who: "CEO, Admin, Sales Head",
        dlLabel: "Download this report (Excel)",
        dataset: "report",
        periodLabel: "Activity days",
        note:
            "One row per day (or per day and person): visits, dealers visited, fresh and new-to-iTarang visits, calls, dealers called, quotes raised, Hot leads handed to the field, " +
            "scrap deals, conversions, lost leads and dealers onboarded — counted exactly as the Sales dashboard counts them, so the total row ties to it. " +
            "Days the office is closed are marked. The target table below reads the month's targets in force (CEO target + Sales Head stretch, posted and sent — never a CEO draft) " +
            "and spreads each over the month's working days, so a day's target is the monthly figure ÷ working days. Revenue, batteries sold and KYC appear month to date only: they are credited by invoice date, not by a day's activity.",
        links: [
            { from: "8 Dec call (Kartik)", to: "Report 1 — date-wise activity against target" },
            { from: "Old \"Daily Activity\" report", to: "Replaced by this" },
            { from: "Sales dashboard · Team performance", to: "The same people and the same counts, by day" },
        ],
    },
    {
        id: "target_achievement",
        name: "Target achievement",
        tag: "NEW",
        decides: "Who is on, ahead of or behind their target this month, metric by metric, and what they completed to get there.",
        basis: "the target month",
        cadence: "monthly",
        who: "CEO, Admin, Sales Head",
        dlLabel: "Download this report (Excel)",
        dataset: "report",
        periodLabel: "Target month",
        note:
            "Targets come from Admin › Targets: the version in force for the month (CEO target + Sales Head stretch), only once posted by the CEO and sent to the member. " +
            "A CEO draft or a removed target is never shown. Target to date spreads the monthly figure over the office calendar's working days; a per-day metric (calls per day) compares the daily average instead. " +
            "Actuals are the Sales dashboard's month-to-date numbers for the same person; where the CRM cannot count a metric yet, it says \"not measured\" rather than 0. " +
            "The Activities table lists what each person completed in the month whether or not it carries a target.",
        links: [
            { from: "8 Dec call (Kartik)", to: "Report 2 — target vs actual per person" },
            { from: "Admin › Targets", to: "Where the targets are set, posted and sent" },
            { from: "Sales dashboard · Team performance", to: "Team roll-up of the same targets" },
        ],
    },
];

// ── Pure helpers ────────────────────────────────────────────────────────────

/** Indian grouping: 12,34,567. */
export const fmtNum = (n: number): string => n.toLocaleString("en-IN");

/** A share as the spec shows it: whole number from 10% up, one decimal below. "—" when there is no base. */
export function pct(n: number, base: number): string {
    if (!base) return "—";
    const p = (n / base) * 100;
    return `${p >= 10 ? p.toFixed(0) : p.toFixed(1)}%`;
}

/** A rate always to one decimal ("4.2%"). "—" when there is no base. */
export function rate1(n: number, base: number): string {
    if (!base) return "—";
    return `${((n / base) * 100).toFixed(1)}%`;
}

/**
 * The base each funnel cell is a share of.
 *   share — every cell ÷ Leads in.
 *   step  — each cell ÷ the step before it. "Assigned" follows "Leads in", not
 *           "Not with sales yet": the two are a split of Leads in, not a step.
 */
export function stepBase(row: Pick<LeadSourceRow, FunnelStep | "leads_in">, step: FunnelStep, mode: "share" | "step"): number {
    if (mode === "share") return row.leads_in;
    switch (step) {
        case "not_with_sales":
        case "assigned":
            return row.leads_in;
        case "called":
            return row.assigned;
        case "quote_sent":
            return row.called;
        case "won":
            return row.quote_sent;
        case "converted":
            return row.won;
    }
}

/** Bar width in % of the best rate among the rows, with a 2% floor so a non-zero rate stays visible. */
export function barWidth(rate: number, best: number): number {
    if (!best || !rate) return 0;
    return Math.max(2, Math.round((rate / best) * 100));
}

/**
 * One check over many rows: holds when `ok` is true for every row; otherwise
 * names the first rows that break it (up to three) so the reader can look.
 */
export function checkRows<T>(label: string, rows: T[], ok: (r: T) => boolean, name: (r: T) => string): AnalysisCheck {
    const broken = rows.filter((r) => !ok(r));
    if (broken.length === 0) return { label, holds: true, detail: "" };
    const shown = broken.slice(0, 3).map(name).join(", ");
    const more = broken.length > 3 ? ` and ${broken.length - 3} more` : "";
    return { label, holds: false, detail: `Breaks on ${shown}${more}.` };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-09-01".."2026-09-26" → "1 – 26 Sep 2026"; across months/years it spells both ends. */
export function periodLabel(p: AnalysisPeriod): string {
    const d = (s: string) => new Date(`${s}T00:00:00Z`);
    const a = d(p.from);
    const b = d(p.to);
    const day = (x: Date) => x.getUTCDate();
    // A fixed list: ICU's en-GB "short" month is "Sept" on some runtimes.
    const mon = (x: Date) => MONTHS[x.getUTCMonth()];
    const yr = (x: Date) => x.getUTCFullYear();
    if (yr(a) !== yr(b)) return `${day(a)} ${mon(a)} ${yr(a)} – ${day(b)} ${mon(b)} ${yr(b)}`;
    if (mon(a) !== mon(b)) return `${day(a)} ${mon(a)} – ${day(b)} ${mon(b)} ${yr(b)}`;
    return `${day(a)} – ${day(b)} ${mon(b)} ${yr(b)}`;
}
