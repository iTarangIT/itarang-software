/**
 * Reports › Analyses — the two plain reports Kartik asked Rushikesh for on
 * 8 Dec 2026 ("a simple report, not a dashboard"). Server only; the pure
 * rules (columns, rows, target maths, words) are in ./activityReportRules.ts.
 *
 *   daily_activity      Report 1 — every activity the sales team performed,
 *                       date-wise (one row per day, or per day and person),
 *                       with the month's targets the CEO set spread over the
 *                       working days and the actual against them.
 *   target_achievement  Report 2 — the team's target achievement for a month:
 *                       target vs actual per person × metric (CEO target +
 *                       Sales Head stretch, the version in force), the team
 *                       roll-up, and the activities each person completed.
 *
 * SOURCES — nothing here re-counts what another module owns:
 *   visits / dealers visited / fresh / new-to-iTarang / calls   per day per
 *       person: buildSalesDashboard's daily series (per_spoc), the same rows
 *       the Sales dashboard draws. Its totals double as this report's checks.
 *   dealers called, quotes, Hot → field, scrap deals, converted, lost,
 *       dealers onboarded   per day per person: the one query below, each
 *       part copying the WHERE of the module that owns the number
 *       (salesDashboard queryTotals / queryOutcome, targets/service
 *       measuresFor, dashboard/teamPerformance onboardedAndLost) with a day
 *       column added.
 *   targets   targets/service listTargets for the month, viewer "manager" —
 *       posted and later, never a CEO draft; final = CEO + stretch
 *       (finalTargetSql); actuals month to date as Admin › Targets shows them.
 *   working days   the office calendar (holidays + office hours).
 *
 * WHO IS LISTED: the sales team (active ASM / sales manager / ISR, as the Team
 * performance card) plus anyone holding a target for the month. Activity by
 * an admin, CEO or partner is not sales-team activity and stays off these
 * reports (it is still on the Sales dashboard's whole-team figures).
 */
import { sql, type SQL } from "drizzle-orm";

import { db } from "@/lib/db";
import { buildSalesDashboard } from "@/lib/admin/salesDashboard";
import { loadOfficeCalendar } from "@/lib/calendar/holidays";
import { isWorkingDay } from "@/lib/calendar/officeCalendar";
import { salesTeam } from "@/lib/dashboard/teamPerformance";
import { inSegment, monthLabel, monthRange, type TeamSegment } from "@/lib/dashboard/teamPerformanceRules";
import { firstMoveToField, humanCall, isFirstQuote, transferCredit, wasHotAt } from "@/lib/reports/metricDefinitions";
import { listTargets, workingDayContext } from "@/lib/targets/service";
import { checkRows, type ActivityGroup, type AnalysisCheck, type AnalysisPeriod, type GridRow, type ReportPerson, type ReportTable, type TablesResult } from "./analysesShared";
import {
    ACTIVITY_KEYS,
    activityByDateTable,
    activityByPersonTable,
    addActivity,
    fmtTarget,
    roleWords,
    sumActivity,
    targetsTable,
    teamTargetsTable,
    ZERO_ACTIVITY,
    type ActivityCounts,
    type DayInfo,
    type PersonInfo,
    type TargetReportRow,
} from "./activityReportRules";

const IST = "Asia/Kolkata";
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const YM = /^\d{4}-\d{2}$/;
const rowsOf = async <T>(q: SQL) => (await db.execute(q)) as unknown as T[];
const n = (v: unknown): number => Number(v ?? 0);

/** One (person, IST day, kind, count) from the extra daily query. */
type ExtraRow = { u: string; d: string; k: keyof ActivityCounts; n: string };

export type ActivityFilters = {
    from?: string | null;
    to?: string | null;
    /** YYYY-MM — Target achievement's month (Daily activity reads the month of `to`). */
    month?: string | null;
    team?: TeamSegment | null;
    /** A user id — one person only. */
    person?: string | null;
    group?: ActivityGroup | null;
};

async function istToday(): Promise<string> {
    const [r] = await rowsOf<{ d: string }>(sql`SELECT (now() AT TIME ZONE ${IST})::date::text AS d`);
    return r.d;
}

/** Default: month to date (the 1st of this month to today, IST). */
async function activityPeriod(f: ActivityFilters): Promise<AnalysisPeriod> {
    const today = await istToday();
    const from = f.from && ISO.test(f.from) ? f.from : `${today.slice(0, 7)}-01`;
    const to = f.to && ISO.test(f.to) ? f.to : today;
    return from <= to ? { from, to } : { from: to, to: from };
}

/**
 * The daily counts the Sales dashboard does NOT carry per day. One statement,
 * every part keyed (person, IST day, kind, n). Each part's WHERE is the owning
 * module's, so the month's sum ties to that module's figure.
 */
async function extraDailyCounts(from: string, to: string): Promise<Map<string, Partial<ActivityCounts>>> {
    const rows = await rowsOf<ExtraRow>(sql`
        WITH dealers_called AS (
            -- salesDashboard queryTotals calls: dealers with ≥1 human call, by who called.
            SELECT t.performed_by AS u, (t.performed_at AT TIME ZONE ${IST})::date AS d, COUNT(DISTINCT t.dealer_lead_id) AS n
              FROM lead_touchpoints t
             WHERE ${humanCall()}
               AND t.performed_at >= (${from}::date - 1)::timestamp
               AND t.performed_at <  (${to}::date + 2)::timestamp
               AND (t.performed_at AT TIME ZONE ${IST})::date BETWEEN ${from}::date AND ${to}::date
               AND t.performed_by IS NOT NULL
             GROUP BY 1, 2
        ),
        quotes AS (
            -- salesDashboard queryOutcome quotes: the FIRST quote per lead (ID 59), by its creator.
            SELECT c.created_by AS u, (c.created_at AT TIME ZONE ${IST})::date AS d, COUNT(*) AS n
              FROM dealer_lead_commercials c
             WHERE c.event_type IN ('quote_issue', 'quote_revision')
               AND ${isFirstQuote()}
               AND (c.created_at AT TIME ZONE ${IST})::date BETWEEN ${from}::date AND ${to}::date
               AND c.created_by IS NOT NULL
             GROUP BY 1, 2
        ),
        hot AS (
            -- targets/service measuresFor hot: first move to the field, Hot at that moment,
            -- credited to the owner at the moment of transfer (ID 59 / 169 / 179).
            SELECT ${transferCredit()} AS u, (t.performed_at AT TIME ZONE ${IST})::date AS d, COUNT(DISTINCT t.dealer_lead_id) AS n
              FROM lead_touchpoints t
              JOIN dealer_leads dl ON dl.id = t.dealer_lead_id
             WHERE ${firstMoveToField()}
               AND ${wasHotAt(sql`t.dealer_lead_id`, sql`t.performed_at`, sql`dl.interest_level`)}
               AND (t.performed_at AT TIME ZONE ${IST})::date BETWEEN ${from}::date AND ${to}::date
               AND ${transferCredit()} IS NOT NULL
             GROUP BY 1, 2
        ),
        scrap AS (
            -- targets/service measuresFor scrap: buyback requests the dealer accepted, by request owner.
            SELECT br.owner_id AS u, (al.created_at AT TIME ZONE ${IST})::date AS d, COUNT(DISTINCT al.request_id) AS n
              FROM buyback_activity_log al
              JOIN buyback_requests br ON br.id = al.request_id
             WHERE al.action = 'dealer_accept'
               AND (al.created_at AT TIME ZONE ${IST})::date BETWEEN ${from}::date AND ${to}::date
               AND br.owner_id IS NOT NULL
             GROUP BY 1, 2
        ),
        conv AS (
            -- salesDashboard queryTotals conv: closed Converted, by the closing owner.
            SELECT dl.closing_owner_id AS u, (dl.closed_at AT TIME ZONE ${IST})::date AS d, COUNT(*) AS n
              FROM dealer_leads dl
             WHERE dl.lead_status = 'Converted'
               AND dl.closed_at IS NOT NULL
               AND (dl.closed_at AT TIME ZONE ${IST})::date BETWEEN ${from}::date AND ${to}::date
               AND dl.closing_owner_id IS NOT NULL
             GROUP BY 1, 2
        ),
        lost AS (
            -- dashboard/teamPerformance onboardedAndLost lost.
            SELECT COALESCE(dl.closing_owner_id, dl.current_owner_id) AS u, (dl.closed_at AT TIME ZONE ${IST})::date AS d, COUNT(*) AS n
              FROM dealer_leads dl
             WHERE dl.lead_status = 'Lost'
               AND dl.closed_at IS NOT NULL
               AND dl.deleted_at IS NULL
               AND (dl.closed_at AT TIME ZONE ${IST})::date BETWEEN ${from}::date AND ${to}::date
               AND COALESCE(dl.closing_owner_id, dl.current_owner_id) IS NOT NULL
             GROUP BY 1, 2
        ),
        onb AS (
            -- dashboard/teamPerformance onboardedAndLost onb: approved_at is naive UTC.
            SELECT COALESCE(
                       NULLIF(to_jsonb(app) ->> 'salesperson_user_id', ''),
                       dl.closing_owner_id, dl.current_owner_id,
                       NULLIF(app.sponsoring_asm_id, ''), NULLIF(app.owner_id, '')
                   ) AS u,
                   ((app.approved_at AT TIME ZONE 'UTC') AT TIME ZONE ${IST})::date AS d,
                   COUNT(*) AS n
              FROM dealer_onboarding_applications app
              LEFT JOIN dealer_leads dl ON dl.id = app.originating_dealer_lead_id
             WHERE app.approved_at IS NOT NULL
               AND ((app.approved_at AT TIME ZONE 'UTC') AT TIME ZONE ${IST})::date BETWEEN ${from}::date AND ${to}::date
             GROUP BY 1, 2
        )
        SELECT u::text AS u, d::text AS d, 'dealers_called' AS k, n::text AS n FROM dealers_called
        UNION ALL SELECT u::text, d::text, 'quotes', n::text FROM quotes
        UNION ALL SELECT u::text, d::text, 'hot_to_field', n::text FROM hot
        UNION ALL SELECT u::text, d::text, 'scrap_deals', n::text FROM scrap
        UNION ALL SELECT u::text, d::text, 'converted', n::text FROM conv
        UNION ALL SELECT u::text, d::text, 'lost', n::text FROM lost
        UNION ALL SELECT u::text, d::text, 'onboarded', n::text FROM onb WHERE u IS NOT NULL
    `);
    const out = new Map<string, Partial<ActivityCounts>>();
    for (const r of rows) {
        const key = `${r.d}|${r.u}`;
        const c = out.get(key) ?? {};
        c[r.k] = (c[r.k] ?? 0) + n(r.n);
        out.set(key, c);
    }
    return out;
}

/** The people a report lists: the sales team, plus anyone holding a target this month. */
async function reportPeople(targetRows: TargetReportRow[]): Promise<ReportPerson[]> {
    const team = await salesTeam();
    const by = new Map<string, ReportPerson>();
    for (const t of team) by.set(t.id, { id: t.id, name: t.name ?? t.id, role: t.role, inactive: false });
    for (const r of targetRows) {
        if (!by.has(r.user_id)) by.set(r.user_id, { id: r.user_id, name: r.user_name ?? r.user_id, role: r.user_role?.toLowerCase() ?? null, inactive: true });
    }
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function pickPeople(all: ReportPerson[], f: ActivityFilters): ReportPerson[] {
    const team = f.team ?? "all";
    return all.filter((p) => (f.person ? p.id === f.person : inSegment(p.role, team)));
}

async function dayInfos(from: string, to: string): Promise<DayInfo[]> {
    const { holidays, hours } = await loadOfficeCalendar();
    const out: DayInfo[] = [];
    const end = Date.parse(`${to}T00:00:00Z`);
    for (let d = Date.parse(`${from}T00:00:00Z`), i = 0; d <= end && i < 400; d += 86_400_000, i++) {
        const day = new Date(d).toISOString().slice(0, 10);
        out.push({ day, working: isWorkingDay(day, holidays, hours), holiday: holidays.has(day) });
    }
    return out;
}

/** listTargets rows as the report reads them (the TargetReportRow subset). */
async function targetReportRows(month: string): Promise<TargetReportRow[]> {
    const rows = await listTargets({ month, viewer: "manager" });
    return rows.map((r) => ({
        user_id: r.user_id,
        user_name: r.user_name,
        user_role: r.user_role,
        metric: r.metric,
        metric_label: r.metric_label,
        status: r.status,
        final_target: r.final_target,
        ceo_target: r.ceo_target,
        stretch: r.stretch,
        is_custom: r.is_custom,
        unit: r.unit,
        kind: r.kind,
        pushed_at: r.pushed_at,
        accepted_at: r.accepted_at,
        hours_since_push_unaccepted: r.hours_since_push_unaccepted,
        correction_open: r.correction_open,
        progress: {
            actual: r.progress.actual,
            mtd_target: r.progress.mtd_target,
            pct_of_mtd: r.progress.pct_of_mtd,
            monthly_target: r.progress.monthly_target,
            remaining: r.progress.remaining,
            required_per_day: r.progress.required_per_day,
        },
    }));
}

// ─────────────────────────── Report 1: Daily activity ───────────────────────

export async function dailyActivity(f: ActivityFilters): Promise<TablesResult> {
    const p = await activityPeriod(f);
    const month = p.to.slice(0, 7);
    const group: ActivityGroup = f.group === "person" ? "person" : "date";

    const [targetRows, ctx, days, extra] = await Promise.all([
        targetReportRows(month),
        workingDayContext(month),
        dayInfos(p.from, p.to),
        extraDailyCounts(p.from, p.to),
    ]);
    const everyone = await reportPeople(targetRows);
    const people = pickPeople(everyone, f);
    const ids = people.map((x) => x.id);

    // The Sales dashboard's per-person daily series (one run; per_spoc carries
    // every person's days and range totals).
    const dash = ids.length ? await buildSalesDashboard({ from: p.from, to: p.to, granularity: "day" }) : null;
    const blocks = new Map((dash?.per_spoc ?? []).map((b) => [b.spoc_id, b]));

    const byDayPerson = new Map<string, ActivityCounts>();
    for (const id of ids) {
        const b = blocks.get(id);
        for (const s of b?.series ?? []) {
            byDayPerson.set(`${s.bucket}|${id}`, {
                ...ZERO_ACTIVITY,
                visits: s.visits,
                dealers_visited: s.unique_visits,
                fresh_visits: s.fresh_visits,
                new_to_itarang: s.new_visits,
                calls: s.calls,
            });
        }
    }
    for (const [key, c] of extra) {
        const id = key.split("|")[1];
        if (!ids.includes(id)) continue;
        byDayPerson.set(key, addActivity(byDayPerson.get(key) ?? { ...ZERO_ACTIVITY }, c));
    }
    const byDay = new Map<string, ActivityCounts>();
    for (const [key, c] of byDayPerson) {
        const day = key.split("|")[0];
        byDay.set(day, addActivity(byDay.get(day) ?? { ...ZERO_ACTIVITY }, c));
    }

    const persons: PersonInfo[] = people.map((x) => ({ id: x.id, name: x.name, role: x.role }));
    const activity = group === "person" ? activityByPersonTable(days, persons, byDayPerson, roleWords) : activityByDateTable(days, byDay);

    // Targets: the month of the period's end, for the people listed.
    const idSet = new Set(ids);
    const mine = targetRows.filter((r) => idSet.has(r.user_id));
    const workingDays = { total: ctx.working_days_total, elapsed: ctx.working_days_elapsed };
    const monthWords = monthLabel(month);
    const targets: ReportTable = f.person
        ? targetsTable(mine, workingDays, monthWords)
        : teamTargetsTable(mine, idSet, workingDays);
    targets.note = `${targets.note ?? ""} Actuals run from the 1st of ${monthWords} to ${ctx.actuals_up_to ?? "the month's start"}, whatever the activity days above.`.trim();

    // Checks.
    const total = sumActivity([...byDay.values()]);
    const checks: AnalysisCheck[] = [];
    const t = activity.total ?? {};
    checks.push({
        label: "Day rows add up to the total row",
        holds: ACTIVITY_KEYS.every((k) => Number(t[k] ?? 0) === total[k]),
        detail: ACTIVITY_KEYS.every((k) => Number(t[k] ?? 0) === total[k]) ? "" : "A column's rows do not sum to its total.",
    });
    checks.push(
        checkRows(
            "Fresh + repeat = visits on every row",
            activity.rows,
            (r) => Number(r.fresh_visits ?? 0) + Number(r.repeat_visits ?? 0) === Number(r.visits ?? 0),
            (r) => String(r.person ?? r.day),
        ),
    );
    if (dash) {
        // The dashboard's RANGE totals per person (a different query from its
        // daily series) summed over the listed people, against the day rows.
        let dv = 0;
        let dc = 0;
        let dconv = 0;
        for (const id of ids) {
            const b = blocks.get(id);
            dv += b?.totals.visits ?? 0;
            dc += b?.totals.calls ?? 0;
            dconv += b?.totals.converted ?? 0;
        }
        const same = dv === total.visits && dc === total.calls && dconv === total.converted;
        checks.push({
            label: "Visits, calls and conversions tie to the Sales dashboard for the same people and days",
            holds: same,
            detail: same ? "" : `Report ${total.visits}/${total.calls}/${total.converted} vs dashboard ${dv}/${dc}/${dconv} (visits/calls/converted).`,
        });
    }
    if (!f.person) {
        const roll = targets.rows;
        const sum = new Map<string, number>();
        for (const r of mine) if (r.status === "pushed" || r.status === "accepted") sum.set(r.metric, (sum.get(r.metric) ?? 0) + r.final_target);
        checks.push(
            checkRows(
                "Team monthly target = Σ members' targets in force",
                roll,
                (r) => Math.abs(Number(r._monthly ?? 0) - (sum.get(String(r.metric_key)) ?? 0)) < 0.05,
                (r) => String(r.metric),
            ),
        );
    }

    return {
        kind: "tables",
        period: p,
        target_month: month,
        working_days: workingDays,
        filters: { team: f.team ?? "all", person: f.person ?? null, group },
        tables: [activity, targets],
        checks,
        people: everyone,
    };
}

// ───────────────────────── Report 2: Target achievement ─────────────────────

export async function targetAchievement(f: ActivityFilters): Promise<TablesResult> {
    const today = await istToday();
    const month = f.month && YM.test(f.month) ? f.month : today.slice(0, 7);
    const p = monthRange(month, today);
    // A month in the future has no days yet: show its targets, no activity.
    const hasDays = p.from <= today;

    const [targetRows, ctx] = await Promise.all([targetReportRows(month), workingDayContext(month)]);
    const everyone = await reportPeople(targetRows);
    const people = pickPeople(everyone, f);
    const ids = people.map((x) => x.id);
    const idSet = new Set(ids);
    const mine = targetRows.filter((r) => idSet.has(r.user_id));
    const workingDays = { total: ctx.working_days_total, elapsed: ctx.working_days_elapsed };
    const monthWords = monthLabel(month);

    const targets = targetsTable(mine, workingDays, monthWords);
    const team = teamTargetsTable(mine, idSet, workingDays);

    // Activities completed in the month, per person — the Sales dashboard's
    // month-to-date numbers plus the counts it does not carry per person.
    const dash = hasDays && ids.length ? await buildSalesDashboard({ from: p.from, to: p.to, granularity: "month" }) : null;
    const blocks = new Map((dash?.per_spoc ?? []).map((b) => [b.spoc_id, b]));
    const extra = hasDays ? await extraDailyCounts(p.from, p.to) : new Map<string, Partial<ActivityCounts>>();
    const extraByPerson = new Map<string, ActivityCounts>();
    for (const [key, c] of extra) {
        const id = key.split("|")[1];
        if (!idSet.has(id)) continue;
        extraByPerson.set(id, addActivity(extraByPerson.get(id) ?? { ...ZERO_ACTIVITY }, c));
    }
    const actRows: GridRow[] = [...people]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((x) => {
            const b = blocks.get(x.id);
            const e = extraByPerson.get(x.id) ?? ZERO_ACTIVITY;
            return {
                user_id: x.id,
                person: x.name + (x.inactive ? " (not on the team now)" : ""),
                role: roleWords(x.role),
                visits: b?.totals.visits ?? 0,
                dealers_visited: b?.totals.unique_visits ?? 0,
                new_to_itarang: b?.totals.new_visits ?? 0,
                calls: b?.totals.calls ?? 0,
                dealers_called: b?.totals.dealers_called ?? 0,
                quotes: b?.outcome.quotes_issued ?? 0,
                hot_to_field: e.hot_to_field,
                scrap_deals: e.scrap_deals,
                kyc_submitted: b?.outcome.kyc_submitted ?? 0,
                batteries_sold: b?.outcome.batteries_to_dealers ?? 0,
                revenue: b?.outcome.revenue ?? 0,
                converted: b?.totals.converted ?? 0,
                lost: e.lost,
                onboarded: e.onboarded,
            };
        });
    const actKeys = ["visits", "dealers_visited", "new_to_itarang", "calls", "dealers_called", "quotes", "hot_to_field", "scrap_deals", "kyc_submitted", "batteries_sold", "revenue", "converted", "lost", "onboarded"] as const;
    const actTotal: GridRow = { user_id: "", person: `Total (${people.length} people)`, role: "" };
    for (const k of actKeys) actTotal[k] = actRows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
    const activities: ReportTable = {
        key: "activities",
        title: `Activities completed — ${monthWords} (${p.from} to ${p.to})`,
        note: "What each person completed in the month, whether or not it carries a target. Revenue, batteries and KYC are credited by the invoice / file date to the account's owner, as on the Sales dashboard.",
        columns: [
            { key: "person", label: "Person", kind: "text" },
            { key: "role", label: "Role", kind: "text" },
            { key: "visits", label: "Visits", kind: "count" },
            { key: "dealers_visited", label: "Dealers visited", kind: "count", hint: "Different dealers over the month — the Dealer visits target's actual" },
            { key: "new_to_itarang", label: "New dealer visits", kind: "count", hint: "Dealers whose first visit by anyone was this month — the New dealer visits target's actual" },
            { key: "calls", label: "Calls", kind: "count" },
            { key: "dealers_called", label: "Dealers called", kind: "count" },
            { key: "quotes", label: "Quotes raised", kind: "count" },
            { key: "hot_to_field", label: "Hot → field", kind: "count" },
            { key: "scrap_deals", label: "Scrap deals", kind: "count" },
            { key: "kyc_submitted", label: "KYC submitted", kind: "count" },
            { key: "batteries_sold", label: "Batteries sold", kind: "count" },
            { key: "revenue", label: "Revenue", kind: "money" },
            { key: "converted", label: "Converted", kind: "count" },
            { key: "lost", label: "Lost", kind: "count" },
            { key: "onboarded", label: "Dealers onboarded", kind: "count" },
        ],
        rows: actRows,
        total: actTotal,
        empty: hasDays ? "Nobody on the sales team matches these filters." : `${monthWords} has not started yet.`,
    };

    // Checks.
    const checks: AnalysisCheck[] = [
        checkRows(
            "Monthly target = CEO target + stretch on every row",
            targets.rows,
            (r) => Math.abs(Number(r._ceo ?? 0) + Number(r._stretch ?? 0) - Number(r._final ?? 0)) < 0.005,
            (r) => `${r.person} · ${r.metric}`,
        ),
        checkRows("No CEO draft is listed", targets.rows, (r) => r._status !== "draft", (r) => `${r.person} · ${r.metric}`),
    ];
    const sum = new Map<string, number>();
    for (const r of mine) if (r.status === "pushed" || r.status === "accepted") sum.set(r.metric, (sum.get(r.metric) ?? 0) + r.final_target);
    checks.push(
        checkRows(
            "Team monthly target = Σ members' targets in force",
            team.rows,
            (r) => Math.abs(Number(r._monthly ?? 0) - (sum.get(String(r.metric_key)) ?? 0)) < 0.05,
            (r) => String(r.metric),
        ),
    );
    // The target's actual for dealer visits / new dealer visits is the same
    // number as the Activities table's column for that person.
    const actBy = new Map(actRows.map((r) => [String(r.user_id), r]));
    const visitTargets = mine.filter((r) => (r.metric === "dealer_visits" || r.metric === "new_dealer_visits") && r.progress.actual != null && hasDays && p.to === (ctx.actuals_up_to ?? p.to));
    if (visitTargets.length) {
        checks.push(
            checkRows(
                "A visit target's actual = the Activities table's visits for that person",
                visitTargets.map((r) => ({ ...r, _act: actBy.get(r.user_id) })),
                (r) => {
                    const a = r._act;
                    if (!a) return true;
                    return r.metric === "dealer_visits" ? Number(a.dealers_visited) === r.progress.actual : Number(a.new_to_itarang) === r.progress.actual;
                },
                (r) => `${r.user_name} · ${r.metric_label} (${fmtTarget(r.progress.actual, "count")})`,
            ),
        );
    }

    return {
        kind: "tables",
        period: p,
        target_month: month,
        working_days: workingDays,
        filters: { team: f.team ?? "all", person: f.person ?? null },
        tables: [targets, team, activities],
        checks,
        people: everyone,
    };
}

// ──────────────────────────────── Export ────────────────────────────────────

export type ReportCell = string | number | null;
export interface ReportSheet {
    name: string;
    headers: string[];
    rows: ReportCell[][];
}

/** The tables as spreadsheet sheets: the visible columns only, total row last. */
export function tablesToSheets(r: TablesResult): ReportSheet[] {
    return r.tables.map((t) => ({
        name: t.title,
        headers: t.columns.map((c) => c.label),
        rows: [...t.rows, ...(t.total ? [t.total] : [])].map((row) =>
            t.columns.map((c) => {
                const v = row[c.key];
                if (v == null || v === "") return null;
                if (c.kind === "pct") return `${Number(v).toFixed(0)}%`;
                return typeof v === "number" ? v : String(v);
            }),
        ),
    }));
}
