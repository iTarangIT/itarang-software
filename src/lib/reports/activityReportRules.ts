/**
 * Reports › Analyses — Daily activity and Target achievement (8 Dec 2026,
 * Kartik → Rushikesh): the PURE half. No I/O, unit-tested, importable from
 * client components. The data half is ./analysesActivity.ts (server only).
 *
 * The two reports are plain tables (TablesResult). What this module owns:
 *   - the activity columns and how a (day, person) count becomes a row
 *   - the day-wise target: a monthly target in force spread over the month's
 *     working days (the same pro-rata rule as targets/rules.ts progress()),
 *     so a day's target is monthly ÷ working days and a day the office is
 *     closed carries none
 *   - the target table rows (per person × metric, and the team roll-up) from
 *     the rows targets/service listTargets returns — never from a CEO draft
 *   - the words for a target's status and for "not measured"
 */

import type { GridColumn, GridRow, ReportTable } from "./analysesShared";
import { rollupTeamTargets, type TargetLike } from "@/lib/dashboard/teamPerformanceRules";

// ── Activity counts ─────────────────────────────────────────────────────────

/** What one person did on one IST day. Visit columns use the Sales dashboard's rules (ID 185). */
export interface ActivityCounts {
    visits: number;
    /** Distinct dealers visited that day. */
    dealers_visited: number;
    /** The person's first-ever visit to the dealer. */
    fresh_visits: number;
    /** Of the visits, dealers whose first visit by anyone was that day. */
    new_to_itarang: number;
    calls: number;
    dealers_called: number;
    /** Leads whose FIRST quote was raised that day, by its creator. */
    quotes: number;
    /** Hot leads first handed from inside sales to the field, credited to the owner at the moment. */
    hot_to_field: number;
    /** Buyback (scrap) requests the dealer accepted, credited to the request owner. */
    scrap_deals: number;
    converted: number;
    lost: number;
    /** Dealer onboarding applications approved, credited to the salesperson. */
    onboarded: number;
}

export const ACTIVITY_KEYS = [
    "visits",
    "dealers_visited",
    "fresh_visits",
    "new_to_itarang",
    "calls",
    "dealers_called",
    "quotes",
    "hot_to_field",
    "scrap_deals",
    "converted",
    "lost",
    "onboarded",
] as const satisfies readonly (keyof ActivityCounts)[];

export const ZERO_ACTIVITY: ActivityCounts = {
    visits: 0,
    dealers_visited: 0,
    fresh_visits: 0,
    new_to_itarang: 0,
    calls: 0,
    dealers_called: 0,
    quotes: 0,
    hot_to_field: 0,
    scrap_deals: 0,
    converted: 0,
    lost: 0,
    onboarded: 0,
};

export function addActivity(a: ActivityCounts, b: Partial<ActivityCounts>): ActivityCounts {
    const out = { ...a };
    for (const k of ACTIVITY_KEYS) out[k] += Number(b[k] ?? 0);
    return out;
}

export function sumActivity(list: ActivityCounts[]): ActivityCounts {
    return list.reduce((acc, c) => addActivity(acc, c), { ...ZERO_ACTIVITY });
}

/** Repeat visits = visits − fresh (ID 185: fresh + repeat = visits). */
export function repeatOf(c: Pick<ActivityCounts, "visits" | "fresh_visits">): number {
    return Math.max(c.visits - c.fresh_visits, 0);
}

export function hasAnyActivity(c: ActivityCounts): boolean {
    return ACTIVITY_KEYS.some((k) => c[k] > 0);
}

/** The activity columns, in report order, after the label columns. */
export const ACTIVITY_COLUMNS: GridColumn[] = [
    { key: "visits", label: "Visits", kind: "count", hint: "One person at one dealer on one day, marked visited" },
    { key: "dealers_visited", label: "Dealers visited", kind: "count", hint: "Different dealers visited that day" },
    { key: "fresh_visits", label: "Fresh", kind: "count", hint: "The person's first-ever visit to that dealer" },
    { key: "repeat_visits", label: "Repeat", kind: "count", hint: "A later visit by the same person to the same dealer (visits − fresh)" },
    { key: "new_to_itarang", label: "New to iTarang", kind: "count", hint: "Of the visits, the dealer's first visit by anyone" },
    { key: "calls", label: "Calls", kind: "count", hint: "Human calls logged (NeoDove re-dispositions counted once)" },
    { key: "dealers_called", label: "Dealers called", kind: "count", hint: "Different dealers with at least one call" },
    { key: "quotes", label: "Quotes raised", kind: "count", hint: "Leads whose first quote was created that day" },
    { key: "hot_to_field", label: "Hot → field", kind: "count", hint: "Hot leads first handed from inside sales to the field" },
    { key: "scrap_deals", label: "Scrap deals", kind: "count", hint: "Buyback requests the dealer accepted" },
    { key: "converted", label: "Converted", kind: "count", hint: "Leads closed Converted (dealer live)" },
    { key: "lost", label: "Lost", kind: "count", hint: "Leads closed Lost" },
    { key: "onboarded", label: "Dealers onboarded", kind: "count", hint: "Onboarding applications approved, credited to the salesperson" },
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "2026-12-08" → "08 Dec 2026". */
export function dayLabel(iso: string): string {
    const d = new Date(`${iso}T00:00:00Z`);
    return `${String(d.getUTCDate()).padStart(2, "0")} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "Mon", or "Sun · off" / "Tue · holiday" when the office is closed. */
export function weekdayLabel(iso: string, working: boolean, holiday: boolean): string {
    const w = WEEKDAYS[new Date(`${iso}T00:00:00Z`).getUTCDay()];
    if (working) return w;
    return `${w} · ${holiday ? "holiday" : "off"}`;
}

/** Every IST day from `from` to `to` inclusive (both YYYY-MM-DD). */
export function eachDay(from: string, to: string): string[] {
    const out: string[] = [];
    const end = Date.parse(`${to}T00:00:00Z`);
    for (let d = Date.parse(`${from}T00:00:00Z`), i = 0; d <= end && i < 400; d += 86_400_000, i++) {
        out.push(new Date(d).toISOString().slice(0, 10));
    }
    return out;
}

export interface DayInfo {
    day: string;
    working: boolean;
    holiday: boolean;
}

export interface PersonInfo {
    id: string;
    name: string;
    role: string | null;
}

/** One activity row: the label cells, the counts, repeat derived. */
export function activityRow(c: ActivityCounts, label: GridRow): GridRow {
    const row: GridRow = { ...label };
    for (const k of ACTIVITY_KEYS) row[k] = c[k];
    row.repeat_visits = repeatOf(c);
    return row;
}

/**
 * The "Activity by date" table: one row per day of the period (zeros kept —
 * a quiet working day is the finding), a total row last.
 */
export function activityByDateTable(days: DayInfo[], byDay: ReadonlyMap<string, ActivityCounts>): ReportTable {
    const rows = days.map((d) =>
        activityRow(byDay.get(d.day) ?? ZERO_ACTIVITY, { day: dayLabel(d.day), weekday: weekdayLabel(d.day, d.working, d.holiday) }),
    );
    const total = activityRow(sumActivity(days.map((d) => byDay.get(d.day) ?? ZERO_ACTIVITY)), {
        day: `Total (${days.length} day${days.length === 1 ? "" : "s"}, ${days.filter((d) => d.working).length} working)`,
        weekday: "",
    });
    return {
        key: "by_date",
        title: "Activity by date",
        note: "The whole team (as filtered) per day. Counted as the Sales dashboard counts, so the total ties to it.",
        columns: [{ key: "day", label: "Date", kind: "text" }, { key: "weekday", label: "Day", kind: "text" }, ...ACTIVITY_COLUMNS],
        rows,
        total,
        empty: "No days in this period.",
    };
}

/**
 * The "Activity by date and person" table: for every day, one row per person
 * — every person on a working day (so zeros show), and on a closed day only
 * those who did something. Total row last.
 */
export function activityByPersonTable(
    days: DayInfo[],
    people: PersonInfo[],
    byDayPerson: ReadonlyMap<string, ActivityCounts>,
    roleLabel: (role: string | null) => string,
): ReportTable {
    const rows: GridRow[] = [];
    const all: ActivityCounts[] = [];
    const sorted = [...people].sort((a, b) => a.name.localeCompare(b.name));
    for (const d of days) {
        for (const p of sorted) {
            const c = byDayPerson.get(`${d.day}|${p.id}`) ?? ZERO_ACTIVITY;
            if (!d.working && !hasAnyActivity(c)) continue;
            all.push(c);
            rows.push(
                activityRow(c, {
                    day: dayLabel(d.day),
                    weekday: weekdayLabel(d.day, d.working, d.holiday),
                    person: p.name,
                    role: roleLabel(p.role),
                }),
            );
        }
    }
    const total = activityRow(sumActivity(all), { day: `Total (${people.length} people)`, weekday: "", person: "", role: "" });
    return {
        key: "by_person",
        title: "Activity by date and person",
        note: "Every person on every working day (a zero row is a finding); on a day the office is closed only people who did something.",
        columns: [
            { key: "day", label: "Date", kind: "text" },
            { key: "weekday", label: "Day", kind: "text" },
            { key: "person", label: "Person", kind: "text" },
            { key: "role", label: "Role", kind: "text" },
            ...ACTIVITY_COLUMNS,
        ],
        rows,
        total,
        empty: "Nobody on the sales team matches these filters.",
    };
}

// ── Targets ─────────────────────────────────────────────────────────────────

export const ROLE_WORDS: Record<string, string> = {
    asm: "ASM",
    sales_manager: "Sales manager",
    inside_sales_rep: "Inside sales (ISR)",
    sales_head: "Sales Head",
};

export function roleWords(role: string | null | undefined): string {
    const r = (role ?? "").toLowerCase();
    return ROLE_WORDS[r] ?? (r ? r.replace(/_/g, " ") : "");
}

/** The target fields these reports read (a subset of targets/service TargetRow). */
export interface TargetReportRow extends TargetLike {
    user_name: string | null;
    user_role: string | null;
    ceo_target: number;
    stretch: number;
    is_custom: boolean;
    unit: string | null;
    progress: TargetLike["progress"] & { remaining: number | null; required_per_day: number | null };
}

/** A target IN FORCE: sent to the member (pushed or accepted) — what the scorecard and the daily email read. */
export function isInForce(status: string): boolean {
    return status === "pushed" || status === "accepted";
}

/** Short words for a target's status on the report. */
export function targetStatusWords(t: Pick<TargetLike, "status" | "correction_open">): string {
    if (t.correction_open) return "Correction asked";
    switch (t.status) {
        case "accepted":
            return "Accepted";
        case "pushed":
            return "Sent, not accepted yet";
        case "pending_approval":
            return "Posted, not sent to member";
        case "rejected":
            return "Old-flow reject — send again";
        case "draft":
            return "CEO draft";
        default:
            return t.status;
    }
}

/** ₹12,34,567 for money; 12,345 or 12.5 otherwise; a custom unit after the number. */
export function fmtTarget(v: number | null | undefined, kind: "count" | "money" | "per_day", unit?: string | null): string {
    if (v == null || !Number.isFinite(Number(v))) return "—";
    const x = Number(v);
    if (kind === "money") return `₹${Math.round(x).toLocaleString("en-IN")}`;
    const s = Number.isInteger(x) ? x.toLocaleString("en-IN") : (Math.round(x * 10) / 10).toLocaleString("en-IN", { maximumFractionDigits: 1 });
    const u = (unit ?? "").trim();
    return kind === "per_day" ? `${s} / day` : u && !/^(₹|rs\.?|inr|rupees?)$/i.test(u) ? `${s} ${u}` : s;
}

/**
 * A monthly target's share of ONE working day: monthly ÷ the month's working
 * days (targets/rules.ts progress() pro-rata). A per-day metric is a rate
 * already, so its daily share is the number itself. 0 when the month has no
 * working day.
 */
export function perWorkingDay(monthly: number, kind: "count" | "money" | "per_day", workingDaysTotal: number): number {
    if (kind === "per_day") return monthly;
    if (workingDaysTotal <= 0) return 0;
    return Math.round((monthly / workingDaysTotal) * 100) / 100;
}

/** RAG in words for the sheet. */
export function ragWords(pct: number | null): string {
    if (pct == null) return "";
    if (pct >= 100) return "On target";
    if (pct >= 80) return "Close (80–99%)";
    return "Behind (<80%)";
}

const TARGET_COLUMNS: GridColumn[] = [
    { key: "person", label: "Person", kind: "text" },
    { key: "role", label: "Role", kind: "text" },
    { key: "metric", label: "Metric", kind: "text" },
    { key: "status", label: "Status", kind: "text", hint: "Only targets the CEO posted are listed; a CEO draft is never shown" },
    { key: "ceo_target", label: "CEO target", kind: "fmt", hint: "The CEO's number in force for the month" },
    { key: "stretch", label: "Stretch", kind: "fmt", hint: "The Sales Head's add-only stretch" },
    { key: "monthly_target", label: "Monthly target", kind: "fmt", hint: "CEO target + stretch" },
    { key: "per_day", label: "Per working day", kind: "fmt", hint: "Monthly target ÷ the month's working days" },
    { key: "mtd_target", label: "Target to date", kind: "fmt", hint: "Monthly target × working days elapsed ÷ working days in the month" },
    { key: "actual", label: "Actual to date", kind: "fmt", hint: "The Sales dashboard's month-to-date number for this person" },
    { key: "pct", label: "% of target to date", kind: "pct" },
    { key: "rag", label: "Standing", kind: "text" },
    { key: "remaining", label: "Left for the month", kind: "fmt" },
    { key: "required_per_day", label: "Needed per working day left", kind: "fmt" },
    { key: "accepted_on", label: "Accepted on", kind: "text" },
];

const istDate = (iso: string | null) =>
    iso ? new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : "";

/** One report row per target row (per person × metric). */
export function targetRow(t: TargetReportRow, workingDaysTotal: number): GridRow {
    const p = t.progress;
    const actualWords = p.actual == null ? "not measured" : fmtTarget(p.actual, t.kind, t.unit);
    return {
        user_id: t.user_id,
        person: t.user_name ?? t.user_id,
        role: roleWords(t.user_role),
        metric: t.metric_label,
        metric_key: t.metric,
        status: targetStatusWords(t),
        in_force: isInForce(t.status) ? 1 : 0,
        ceo_target: fmtTarget(t.ceo_target, t.kind, t.unit),
        stretch: t.stretch > 0 ? fmtTarget(t.stretch, t.kind, t.unit) : "—",
        monthly_target: fmtTarget(p.monthly_target, t.kind, t.unit),
        per_day: fmtTarget(perWorkingDay(p.monthly_target, t.kind, workingDaysTotal), t.kind === "per_day" ? "count" : t.kind, t.unit),
        mtd_target: fmtTarget(p.mtd_target, t.kind, t.unit),
        actual: actualWords,
        pct: p.pct_of_mtd,
        rag: p.actual == null ? "Not measured" : ragWords(p.pct_of_mtd),
        remaining: p.remaining == null ? "—" : fmtTarget(p.remaining, t.kind === "per_day" ? "count" : t.kind, t.unit),
        required_per_day: p.required_per_day == null ? "—" : fmtTarget(p.required_per_day, t.kind === "per_day" ? "count" : t.kind, t.unit),
        accepted_on: istDate(t.accepted_at),
        // Raw numbers for the checks (not columns).
        _ceo: t.ceo_target,
        _stretch: t.stretch,
        _final: t.final_target,
        _status: t.status,
    };
}

/**
 * "Targets against actuals": one row per person × metric, people A–Z, the
 * person's metrics in the order the targets page lists them.
 */
export function targetsTable(rows: TargetReportRow[], workingDays: { total: number; elapsed: number }, monthWords: string): ReportTable {
    const sorted = [...rows].sort((a, b) => (a.user_name ?? "").localeCompare(b.user_name ?? "") || a.metric_label.localeCompare(b.metric_label));
    return {
        key: "targets",
        title: `Targets against actuals — ${monthWords}`,
        note: `Target to date uses ${workingDays.elapsed} of ${workingDays.total} working days. Sent targets (accepted or not) count on the scorecard; a posted-but-not-sent target is listed so it is not forgotten, but is not in force yet.`,
        columns: TARGET_COLUMNS,
        rows: sorted.map((t) => targetRow(t, workingDays.total)),
        total: null,
        empty: `No target posted for ${monthWords}. Targets are set per month on Admin › Targets: the CEO adds the person, sets the number and posts it; the Sales Head sends it to the member.`,
    };
}

/**
 * "Team against target": each metric's targets in force added up over the
 * listed people against the same people's actuals (teamPerformanceRules
 * rollupTeamTargets — the Team performance card's rule).
 */
export function teamTargetsTable(rows: TargetReportRow[], userIds: ReadonlySet<string>, workingDays: { total: number; elapsed: number }): ReportTable {
    const roll = rollupTeamTargets(rows, userIds);
    const kindOf = new Map(rows.map((r) => [r.metric, r.kind]));
    const unitOf = new Map(rows.map((r) => [r.metric, r.unit]));
    const tableRows: GridRow[] = roll.map((r) => {
        const kind = kindOf.get(r.metric) ?? r.kind;
        const unit = unitOf.get(r.metric) ?? null;
        const remaining = r.actual == null || kind === "per_day" ? null : Math.max(r.monthly_target - r.actual, 0);
        return {
            metric: r.label,
            metric_key: r.metric,
            people: r.people,
            monthly_target: fmtTarget(r.monthly_target, kind, unit),
            per_day: fmtTarget(perWorkingDay(r.monthly_target, kind, workingDays.total), kind === "per_day" ? "count" : kind, unit),
            mtd_target: fmtTarget(r.mtd_target, kind, unit),
            actual: r.actual == null ? "not measured" : fmtTarget(r.actual, kind, unit),
            pct: r.pct,
            rag: r.actual == null ? "Not measured" : ragWords(r.pct),
            remaining: remaining == null ? "—" : fmtTarget(remaining, kind === "per_day" ? "count" : kind, unit),
            _monthly: r.monthly_target,
            _mtd: r.mtd_target,
            _actual: r.actual,
        };
    });
    return {
        key: "team_targets",
        title: "Team against target (month to date)",
        note: "Targets in force (sent to the member) added up over the people listed, against the same people's actuals. A person without a target for a metric adds to neither side.",
        columns: [
            { key: "metric", label: "Metric", kind: "text" },
            { key: "people", label: "People with target", kind: "count" },
            { key: "monthly_target", label: "Monthly target", kind: "fmt" },
            { key: "per_day", label: "Per working day", kind: "fmt" },
            { key: "mtd_target", label: "Target to date", kind: "fmt" },
            { key: "actual", label: "Actual to date", kind: "fmt" },
            { key: "pct", label: "% of target to date", kind: "pct" },
            { key: "rag", label: "Standing", kind: "text" },
            { key: "remaining", label: "Left for the month", kind: "fmt" },
        ],
        rows: tableRows,
        total: null,
        empty: "No target in force this month for the people listed.",
    };
}

/** Sheet-safe name: Excel allows 31 characters and none of []:*?/\ */
export function sheetName(title: string): string {
    return title.replace(/[[\]:*?/\\]/g, "-").slice(0, 31);
}
