/**
 * E-403 (7 Dec 2026) — PJP review and the manager's view. Server only.
 *
 *   submitWeek / reviewPlan   the weekly approval loop (ASM submits, the ASM's
 *                             manager or Sales Head / Business Head / CEO / Admin
 *                             approves or sends back). Non-blocking: a plan is
 *                             live from the moment it is saved (3 Dec decision);
 *                             the review state is information, not a gate.
 *   saveVisitReport           the voice-note / typed report on a stop.
 *   enrichStops               new vs repeat, the previous visit (date + its
 *                             comments), the bound visit's remarks, and what
 *                             happened on the lead that day (date-wise, Kartik).
 *   weekView / teamWeek       one ASM's week with all of that + the daily target,
 *                             and every ASM in a manager's scope for a week.
 *
 * Rules (pure, tested): ./pjpRules.ts. Tables: drizzle/E-401 + E-403.
 */
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { loadOfficeCalendar } from "@/lib/calendar/holidays";
import { workingDaysInRange } from "@/lib/calendar/officeCalendar";
import { finalTargetSql } from "@/lib/targets/sql";
import type { TeamScope } from "@/lib/team/teamFilters";
import {
    PJP_REVIEWER_ROLES,
    PjpConflictError,
    canSubmitWeek,
    dailyTargetFrom,
    dayFlag,
    deriveOutcome,
    istToday,
    newRepeatCounts,
    visitKind,
    weekOf,
    weekTargets,
    addDays,
    type ActivityItem,
    type ActivityKind,
    type DayFlag,
    type Outcome,
    type ReviewStatus,
    type TargetSummary,
    type VisitKind,
    type VisitReport,
} from "./pjpRules";
import { readVisitReport } from "./visitReport";
import {
    PLAN_COLS,
    UUID_RE,
    audit,
    getPlan,
    getOrCreatePlan,
    listWeek,
    loadOwnStop,
    loadStop,
    rowsOf,
    stopsOfPlan,
    type Actor,
    type PjpWeek,
    type PlanRow,
    type StopRow,
    type Tx,
    type WeekDay,
} from "./pjpStore";

// ---------------------------------------------------------------------------
// Probe
// ---------------------------------------------------------------------------

let probe: { at: number; ok: boolean } | null = null;

/** Is E-403 on this database? Cached for a minute. */
export async function hasPjpReview(): Promise<boolean> {
    if (probe && Date.now() - probe.at < 60_000) return probe.ok;
    let ok = false;
    try {
        const r = rowsOf<{ ok: boolean }>(
            await db.execute(sql`
                SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'pjp_plans' AND column_name = 'review_status')
                   AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'pjp_plan_stops' AND column_name = 'visit_report') AS ok
            `),
        );
        ok = Boolean(r[0]?.ok);
    } catch {
        ok = false;
    }
    probe = { at: Date.now(), ok };
    return ok;
}

export function resetPjpReviewProbe(): void {
    probe = null;
}

const inList = (col: SQL, ids: readonly string[]) => (ids.length ? sql`${col} IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})` : sql`FALSE`);

// ---------------------------------------------------------------------------
// Who reviews whom
// ---------------------------------------------------------------------------

/** The user's current manager(s): open user_reporting_lines rows, or users.reports_to. Empty when neither exists. */
export async function managersOf(userId: string): Promise<Array<{ id: string; name: string | null }>> {
    try {
        const r = rowsOf<{ id: string; name: string | null }>(
            await db.execute(sql`
                SELECT u.id::text AS id, u.name
                  FROM user_reporting_lines l JOIN users u ON u.id::text = l.manager_id::text
                 WHERE l.user_id::text = ${userId} AND l.effective_to IS NULL
                   AND l.effective_from <= (now() AT TIME ZONE 'Asia/Kolkata')::date
            `),
        );
        if (r.length) return r;
    } catch {
        /* no history table on this database */
    }
    try {
        return rowsOf<{ id: string; name: string | null }>(
            await db.execute(sql`
                SELECT m.id::text AS id, m.name FROM users u JOIN users m ON m.id::text = to_jsonb(u) ->> 'reports_to'
                 WHERE u.id::text = ${userId}
            `),
        );
    } catch {
        return [];
    }
}

/** May this person approve / send back `ownerId`'s plan? Their manager, or a reviewer role. */
export async function canReview(user: { id: string; role: string | null | undefined }, ownerId: string): Promise<boolean> {
    if (user.id === ownerId) return false;
    if ((PJP_REVIEWER_ROLES as readonly string[]).includes((user.role ?? "").toLowerCase())) return true;
    const m = await managersOf(ownerId);
    return m.some((x) => x.id === user.id);
}

// ---------------------------------------------------------------------------
// Submit / review
// ---------------------------------------------------------------------------

export type SubmitResult = { plan: PlanRow; stops: number; days: number };

/** The ASM submits the week for review (7). Needs stops; a sent-back plan may be resubmitted. */
export async function submitWeek(ownerId: string, weekStart: string, actor: Actor, now: Date = new Date()): Promise<SubmitResult> {
    return db.transaction(async (tx) => {
        const { start, end } = weekOf(weekStart);
        const plan = await getOrCreatePlan(tx, ownerId, start, actor);
        const stops = (await stopsOfPlan(tx, plan.id)).filter((s) => s.plan_status !== "rescheduled");
        const ok = canSubmitWeek(plan, stops.length, end, istToday(now));
        if (!ok.ok) throw new PjpConflictError(ok.reason);
        await tx.execute(sql`
            UPDATE pjp_plans SET review_status = 'submitted', submitted_at = now(), reviewed_by = NULL, reviewed_at = NULL, review_note = NULL, updated_at = now()
             WHERE id = ${plan.id}::uuid
        `);
        const days = new Set(stops.map((s) => s.planned_date)).size;
        await audit(tx, {
            entityType: "pjp_plan",
            entityId: plan.id,
            action: "pjp_plan_submit",
            actor,
            old: { review_status: plan.review_status },
            new: { review_status: "submitted", stops: stops.length, days, week_start: start, resubmit: plan.review_status === "changes_requested" },
        });
        const fresh = (await getPlan(ownerId, start, tx))!;
        return { plan: fresh, stops: stops.length, days };
    });
}

export type ReviewDecision = Extract<ReviewStatus, "approved" | "changes_requested">;

/** The manager's decision. A note is mandatory when sending back. */
export async function reviewPlan(planId: string, decision: ReviewDecision, note: string | null, reviewer: { id: string; name?: string | null }): Promise<PlanRow> {
    if (!UUID_RE.test(planId)) throw new PjpConflictError("Plan nahi mila.");
    if (decision === "changes_requested" && !note?.trim()) throw new PjpConflictError("Send back needs a note — what should change?");
    return db.transaction(async (tx) => {
        const cur = rowsOf<PlanRow>(await tx.execute(sql`SELECT ${PLAN_COLS} FROM pjp_plans WHERE id = ${planId}::uuid FOR UPDATE`))[0];
        if (!cur) throw new PjpConflictError("Plan nahi mila.");
        if (cur.status === "completed") throw new PjpConflictError("This week is closed.");
        if (cur.review_status === "not_submitted") throw new PjpConflictError("This plan has not been submitted yet.");
        await tx.execute(sql`
            UPDATE pjp_plans SET review_status = ${decision}, reviewed_by = ${reviewer.id}, reviewed_at = now(), review_note = ${note?.trim() || null}, updated_at = now()
             WHERE id = ${planId}::uuid
        `);
        await audit(tx, {
            entityType: "pjp_plan",
            entityId: planId,
            action: "pjp_plan_review",
            actor: { id: reviewer.id, source: "crm" },
            old: { review_status: cur.review_status },
            new: { review_status: decision, note: note?.trim() || null, owner_user_id: cur.owner_user_id, week_start: cur.period_start },
        });
        return rowsOf<PlanRow>(await tx.execute(sql`SELECT ${PLAN_COLS} FROM pjp_plans WHERE id = ${planId}::uuid`))[0]!;
    });
}

/** Plans waiting for this reviewer (their reports' + every submitted one for a reviewer role). */
export async function pendingReviews(user: { id: string; role: string | null | undefined }, scope: TeamScope): Promise<Array<PlanRow & { owner_name: string | null }>> {
    const scoped = scope.all ? sql`TRUE` : inList(sql`p.owner_user_id`, scope.ownerIds.filter((i) => i !== user.id));
    return rowsOf<PlanRow & { owner_name: string | null }>(
        await db.execute(sql`
            SELECT p.id::text AS id, p.owner_user_id, p.created_by, p.period_start::text AS period_start, p.period_end::text AS period_end,
                   p.status, p.source, COALESCE(p.days_off, '[]'::jsonb) AS days_off, p.closed_at::text AS closed_at, p.summary_json,
                   p.created_at::text AS created_at, p.updated_at::text AS updated_at,
                   to_jsonb(p) ->> 'review_status' AS review_status, to_jsonb(p) ->> 'submitted_at' AS submitted_at,
                   to_jsonb(p) ->> 'reviewed_by' AS reviewed_by, to_jsonb(p) ->> 'reviewed_at' AS reviewed_at, to_jsonb(p) ->> 'review_note' AS review_note,
                   COALESCE(NULLIF(u.name, ''), u.email) AS owner_name
              FROM pjp_plans p LEFT JOIN users u ON u.id::text = p.owner_user_id
             WHERE to_jsonb(p) ->> 'review_status' = 'submitted' AND p.status <> 'completed' AND ${scoped}
             ORDER BY p.period_start DESC, 15
        `),
    );
}

// ---------------------------------------------------------------------------
// Visit report
// ---------------------------------------------------------------------------

/** Store the report on a visited stop (D). Mirrors its summary into the bound visit's remarks when those are empty. */
export async function saveVisitReport(tx: Tx, stopId: string, ownerId: string, report: VisitReport, actor: Actor): Promise<StopRow> {
    const cur = await loadOwnStop(stopId, ownerId, tx, true);
    if (!cur) throw new PjpConflictError("Stop nahi mila.");
    if (!["verified", "partial", "off_plan"].includes(cur.plan_status)) throw new PjpConflictError("Pehle check-in karo, phir visit report.");
    await tx.execute(sql`
        UPDATE pjp_plan_stops SET visit_report = ${JSON.stringify(report)}::jsonb, edited_by = ${actor.id}, edited_at = now(), source = ${actor.source}
         WHERE id = ${cur.id}::uuid
    `);
    if (cur.visit_id && report.summary) {
        try {
            await tx.execute(sql`
                UPDATE lead_visits SET visit_remarks = ${report.summary}, updated_at = now()
                 WHERE visit_id = ${cur.visit_id}::uuid AND (visit_remarks IS NULL OR btrim(visit_remarks) = '')
            `);
        } catch {
            /* the remarks mirror is best effort */
        }
    }
    const stop = (await loadStop(tx, cur.id))!;
    await audit(tx, {
        entityType: "pjp_stop",
        entityId: stop.id,
        action: "pjp_visit_report",
        actor,
        old: { visit_report: cur.visit_report ? { summary: (cur.visit_report as { summary?: string }).summary ?? null } : null },
        new: { achieved: report.achieved, summary: report.summary, completed: report.completed.length, pending: report.pending.length, source: report.source, extracted_by: report.extracted_by },
    });
    return stop;
}

// ---------------------------------------------------------------------------
// Enrichment: new / repeat, previous visit, visit comments, the day's activity
// ---------------------------------------------------------------------------

export type PrevVisit = { date: string; remarks: string | null; outcome: string | null; by: string | null };

export type StopInsight = {
    visit_kind: VisitKind;
    prev_visit: PrevVisit | null;
    /** The bound visit's own comments (lead_visits.visit_remarks). */
    visit_remarks: string | null;
    visit_report: VisitReport | null;
    activities: ActivityItem[];
    outcome: Outcome;
};

export type EnrichedStop = StopRow & StopInsight;

type Keyed = { stop: StopRow; leadIds: string[]; accountIds: string[] };

const istDate = (col: SQL) => sql`((${col}) AT TIME ZONE 'Asia/Kolkata')::date::text`;

function touchKind(type: string | null): ActivityKind {
    const t = (type ?? "").toLowerCase();
    if (t.includes("whatsapp")) return "whatsapp";
    if (t.includes("call")) return "call";
    if (t.includes("meet") || t.includes("visit")) return "meeting";
    return "touchpoint";
}

async function aliases(stops: StopRow[]): Promise<Keyed[]> {
    const leadIds = [...new Set(stops.map((s) => s.dealer_lead_id).filter((x): x is string => Boolean(x)))];
    const accountIds = [...new Set(stops.map((s) => s.account_id).filter((x): x is string => Boolean(x)))];
    const byAccount = new Map<string, string[]>();
    const byLead = new Map<string, string[]>();
    if (leadIds.length || accountIds.length) {
        try {
            const r = rowsOf<{ account_id: string | null; lead_id: string | null }>(
                await db.execute(sql`
                    SELECT account_id, source_dealer_lead_id AS lead_id FROM account_ownership
                     WHERE ${inList(sql`account_id`, accountIds)} OR ${inList(sql`source_dealer_lead_id`, leadIds)}
                `),
            );
            for (const x of r) {
                if (x.account_id && x.lead_id) {
                    byAccount.set(x.account_id, [...(byAccount.get(x.account_id) ?? []), x.lead_id]);
                    byLead.set(x.lead_id, [...(byLead.get(x.lead_id) ?? []), x.account_id]);
                }
            }
        } catch {
            /* no ownership table: direct ids only */
        }
    }
    return stops.map((stop) => ({
        stop,
        leadIds: [...new Set([...(stop.dealer_lead_id ? [stop.dealer_lead_id] : []), ...(stop.account_id ? byAccount.get(stop.account_id) ?? [] : [])])],
        accountIds: [...new Set([...(stop.account_id ? [stop.account_id] : []), ...(stop.dealer_lead_id ? byLead.get(stop.dealer_lead_id) ?? [] : [])])],
    }));
}

/**
 * Everything the manager wants without opening the lead, for a list of stops
 * (one week, one ASM — or one day across ASMs). Four batched queries, each
 * one defensive: a table that is not on this database just contributes nothing.
 */
export async function enrichStops(stops: StopRow[], todayIst: string = istToday()): Promise<Map<string, StopInsight>> {
    const out = new Map<string, StopInsight>();
    if (stops.length === 0) return out;
    const keyed = await aliases(stops);
    const allLeads = [...new Set(keyed.flatMap((k) => k.leadIds))];
    const allAccounts = [...new Set(keyed.flatMap((k) => k.accountIds))];
    const dates = stops.map((s) => s.planned_date).sort();
    const from = dates[0]!;
    const to = dates[dates.length - 1]!;
    const boundIds = stops.map((s) => s.visit_id).filter((x): x is string => Boolean(x) && UUID_RE.test(x!));

    type VisitRow = { visit_id: string; dealer_lead_id: string | null; account_id: string | null; d: string; remarks: string | null; outcome: string | null; by: string | null };
    const [visits, bound, touches, quotes, statuses, onboardings, accountQuotes] = await Promise.all([
        // Visited visits to these dealers up to the last planned day: the previous visit + the "new" flag.
        allLeads.length || allAccounts.length
            ? db
                  .execute(
                      sql`
                SELECT v.visit_id::text AS visit_id, v.dealer_lead_id, to_jsonb(v) ->> 'account_id' AS account_id,
                       v.actual_visit_date::text AS d, v.visit_remarks AS remarks, v.visit_outcome AS outcome, u.name AS by
                  FROM lead_visits v LEFT JOIN users u ON u.id::text = v.asm_id
                 WHERE v.visit_status = 'visited' AND v.actual_visit_date IS NOT NULL AND v.actual_visit_date <= ${to}::date
                   AND (${inList(sql`v.dealer_lead_id`, allLeads)} OR ${inList(sql`to_jsonb(v) ->> 'account_id'`, allAccounts)})
                 ORDER BY v.actual_visit_date DESC, v.created_at DESC
                 LIMIT 400
            `,
                  )
                  .then((r) => rowsOf<VisitRow>(r))
                  .catch(() => [] as VisitRow[])
            : Promise.resolve([] as VisitRow[]),
        boundIds.length
            ? db
                  .execute(sql`SELECT visit_id::text AS visit_id, visit_remarks AS remarks FROM lead_visits WHERE ${inList(sql`visit_id::text`, boundIds)}`)
                  .then((r) => rowsOf<{ visit_id: string; remarks: string | null }>(r))
                  .catch(() => [] as Array<{ visit_id: string; remarks: string | null }>)
            : Promise.resolve([] as Array<{ visit_id: string; remarks: string | null }>),
        allLeads.length && from <= todayIst
            ? db
                  .execute(
                      sql`
                SELECT t.dealer_lead_id AS lead_id, ${istDate(sql`t.performed_at`)} AS d, t.performed_at::text AS at, t.touchpoint_type AS type,
                       COALESCE(NULLIF(t.remarks, ''), t.disposition) AS detail, COALESCE(u.name, t.external_agent_name) AS by
                  FROM lead_touchpoints t LEFT JOIN users u ON u.id::text = t.performed_by
                 WHERE ${inList(sql`t.dealer_lead_id`, allLeads)}
                   AND t.performed_at >= (${from}::date - 1)::timestamp AND t.performed_at < (${to}::date + 2)::timestamp
                 ORDER BY t.performed_at
                 LIMIT 300
            `,
                  )
                  .then((r) => rowsOf<{ lead_id: string; d: string; at: string; type: string | null; detail: string | null; by: string | null }>(r))
                  .catch(() => [])
            : Promise.resolve([]),
        allLeads.length && from <= todayIst
            ? db
                  .execute(
                      sql`
                SELECT c.dealer_lead_id AS lead_id, ${istDate(sql`c.created_at`)} AS d, c.created_at::text AS at,
                       c.event_type AS type, c.version_no AS version, u.name AS by
                  FROM dealer_lead_commercials c LEFT JOIN users u ON u.id::text = c.created_by
                 WHERE ${inList(sql`c.dealer_lead_id`, allLeads)}
                   AND c.created_at >= (${from}::date - 1)::timestamp AND c.created_at < (${to}::date + 2)::timestamp
                 ORDER BY c.created_at
                 LIMIT 100
            `,
                  )
                  .then((r) => rowsOf<{ lead_id: string; d: string; at: string; type: string | null; version: number | null; by: string | null }>(r))
                  .catch(() => [])
            : Promise.resolve([]),
        allLeads.length && from <= todayIst
            ? db
                  .execute(
                      sql`
                SELECT h.dealer_lead_id AS lead_id, ${istDate(sql`h.changed_at`)} AS d, h.changed_at::text AS at,
                       h.from_status, h.to_status, h.reason_notes AS detail, u.name AS by
                  FROM dealer_lead_status_history h LEFT JOIN users u ON u.id::text = h.changed_by
                 WHERE ${inList(sql`h.dealer_lead_id`, allLeads)}
                   AND h.changed_at >= (${from}::date - 1)::timestamp AND h.changed_at < (${to}::date + 2)::timestamp
                 ORDER BY h.changed_at
                 LIMIT 100
            `,
                  )
                  .then((r) => rowsOf<{ lead_id: string; d: string; at: string; from_status: string | null; to_status: string; detail: string | null; by: string | null }>(r))
                  .catch(() => [])
            : Promise.resolve([]),
        allLeads.length && from <= todayIst
            ? db
                  .execute(
                      sql`
                SELECT dl.id AS lead_id, ${istDate(sql`COALESCE(a.submitted_at, a.created_at)`)} AS d, COALESCE(a.submitted_at, a.created_at)::text AS at,
                       a.onboarding_status AS status, (a.submitted_at IS NOT NULL) AS submitted
                  FROM dealer_leads dl JOIN dealer_onboarding_applications a ON a.id = dl.dealer_onboarding_application_id
                 WHERE ${inList(sql`dl.id`, allLeads)}
                   AND COALESCE(a.submitted_at, a.created_at) >= (${from}::date - 1)::timestamp AND COALESCE(a.submitted_at, a.created_at) < (${to}::date + 2)::timestamp
            `,
                  )
                  .then((r) => rowsOf<{ lead_id: string; d: string; at: string; status: string | null; submitted: boolean }>(r))
                  .catch(() => [])
            : Promise.resolve([]),
        allAccounts.length && from <= todayIst
            ? db
                  .execute(
                      sql`
                SELECT q.account_id, ${istDate(sql`q.created_at`)} AS d, q.created_at::text AS at, q.approval_status AS status, u.name AS by
                  FROM account_quotations q LEFT JOIN users u ON u.id::text = to_jsonb(q) ->> 'created_by'
                 WHERE ${inList(sql`q.account_id`, allAccounts)}
                   AND q.created_at >= (${from}::date - 1)::timestamp AND q.created_at < (${to}::date + 2)::timestamp
                 ORDER BY q.created_at
                 LIMIT 100
            `,
                  )
                  .then((r) => rowsOf<{ account_id: string; d: string; at: string; status: string | null; by: string | null }>(r))
                  .catch(() => [])
            : Promise.resolve([]),
    ]);

    const boundRemarks = new Map(bound.map((b) => [b.visit_id, b.remarks]));
    for (const k of keyed) {
        const s = k.stop;
        const mine = (v: { dealer_lead_id: string | null; account_id: string | null }) =>
            (v.dealer_lead_id != null && k.leadIds.includes(v.dealer_lead_id)) || (v.account_id != null && k.accountIds.includes(v.account_id));
        // Previous = the latest visited visit strictly before the planned day (the bound visit itself is on that day).
        const prev = visits.find((v) => mine(v) && v.d < s.planned_date);
        const activities: ActivityItem[] = [];
        if (s.planned_date <= todayIst) {
            for (const v of visits) if (mine(v) && v.d === s.planned_date) activities.push({ kind: "visit", at: v.d, label: "Visit logged", detail: v.remarks ?? v.outcome, by: v.by });
            for (const t of touches) if (k.leadIds.includes(t.lead_id) && t.d === s.planned_date) activities.push({ kind: touchKind(t.type), at: t.at, label: t.type ? t.type.replace(/_/g, " ") : "Activity", detail: t.detail, by: t.by });
            for (const q of quotes) if (k.leadIds.includes(q.lead_id) && q.d === s.planned_date) activities.push({ kind: "quotation", at: q.at, label: `Quotation ${q.type === "quote_revision" ? "revised" : "issued"}${q.version ? ` (v${q.version})` : ""}`, detail: null, by: q.by });
            for (const h of statuses) if (k.leadIds.includes(h.lead_id) && h.d === s.planned_date) activities.push({ kind: "status", at: h.at, label: `Status ${h.from_status ?? "–"} → ${h.to_status}`, detail: h.detail, by: h.by });
            for (const o of onboardings) if (k.leadIds.includes(o.lead_id) && o.d === s.planned_date) activities.push({ kind: "onboarding", at: o.at, label: o.submitted ? "Onboarding submitted" : "Onboarding initiated", detail: o.status, by: null });
            for (const q of accountQuotes) if (k.accountIds.includes(q.account_id) && q.d === s.planned_date) activities.push({ kind: "quotation", at: q.at, label: "Quotation issued (account)", detail: q.status, by: q.by });
            activities.sort((a, b) => a.at.localeCompare(b.at));
        }
        const report = readVisitReport(s.visit_report);
        out.set(s.id, {
            visit_kind: visitKind(prev?.d ?? null),
            prev_visit: prev ? { date: prev.d, remarks: prev.remarks, outcome: prev.outcome, by: prev.by } : null,
            visit_remarks: s.visit_id ? (boundRemarks.get(s.visit_id) ?? null) : null,
            visit_report: report,
            activities,
            outcome: deriveOutcome({ ...s, visit_report: report }, activities),
        });
    }
    return out;
}

// ---------------------------------------------------------------------------
// Daily target
// ---------------------------------------------------------------------------

const targetCache = new Map<string, { at: number; v: number }>();

/**
 * Visits per working day for the ASM in the week's month: the dealer_visits
 * target pushed to them (CEO + stretch) over the month's working days, else the
 * default. Cached for a minute per person + month.
 */
export async function dailyVisitTarget(userId: string, weekStart: string): Promise<number> {
    const month = `${weekStart.slice(0, 7)}-01`;
    const key = `${userId}:${month}`;
    const hit = targetCache.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.v;
    let v = dailyTargetFrom(null, null);
    try {
        const r = rowsOf<{ target: number | null }>(
            await db.execute(sql`
                SELECT ${finalTargetSql(sql`t`)}::float8 AS target FROM sales_targets t
                 WHERE t.user_id = ${userId} AND t.month = ${month}::date AND t.metric = 'dealer_visits'
                   AND t.status IN ('pushed', 'accepted', 'rejected')
                 LIMIT 1
            `),
        );
        const monthly = r[0]?.target ?? null;
        if (monthly) {
            const { holidays, hours } = await loadOfficeCalendar();
            const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
            v = dailyTargetFrom(monthly, workingDaysInRange(month, end, holidays, hours));
        }
    } catch {
        /* no targets table / calendar: the default */
    }
    targetCache.set(key, { at: Date.now(), v });
    return v;
}

// ---------------------------------------------------------------------------
// One ASM's week, enriched · a manager's team for a week
// ---------------------------------------------------------------------------

export type EnrichedDay = Omit<WeekDay, "stops"> & { stops: EnrichedStop[]; flag: DayFlag };

export type EnrichedWeek = Omit<PjpWeek, "days"> & {
    days: EnrichedDay[];
    targets: TargetSummary;
    new_repeat: ReturnType<typeof newRepeatCounts>;
    review_enabled: boolean;
};

export async function weekView(ownerId: string, weekStart: string, now: Date = new Date()): Promise<EnrichedWeek> {
    const w = await listWeek(ownerId, weekStart, now);
    const all = w.days.flatMap((d) => d.stops);
    const [insight, target, reviewOn] = await Promise.all([enrichStops(all, w.today), dailyVisitTarget(ownerId, w.week_start), hasPjpReview()]);
    const days: EnrichedDay[] = w.days.map((d) => ({
        ...d,
        flag: dayFlag(d, target),
        stops: d.stops.map((s) => ({ ...s, ...(insight.get(s.id) ?? emptyInsight(s)) })),
    }));
    const enriched = days.flatMap((d) => d.stops);
    return { ...w, days, targets: weekTargets(w.days, target), new_repeat: newRepeatCounts(enriched), review_enabled: reviewOn };
}

function emptyInsight(s: StopRow): StopInsight {
    const report = readVisitReport(s.visit_report);
    return { visit_kind: "new", prev_visit: null, visit_remarks: null, visit_report: report, activities: [], outcome: deriveOutcome({ ...s, visit_report: report }, []) };
}

export type TeamWeekRow = {
    owner: { id: string; name: string };
    plan: PlanRow | null;
    week: EnrichedWeek | null;
    /** Stops already planned in the next three weeks (directional planning, 11). */
    upcoming: Array<{ week_start: string; stops: number; days: number }>;
    can_review: boolean;
};

/** Every ASM in the viewer's scope, with their week (or none). The viewer's own row is left out for managers. */
export async function teamWeek(user: { id: string; role: string | null | undefined }, scope: TeamScope, weekStart: string, now: Date = new Date()): Promise<TeamWeekRow[]> {
    const { start } = weekOf(weekStart);
    const scoped = scope.all ? sql`TRUE` : inList(sql`u.id::text`, scope.ownerIds);
    const asms = rowsOf<{ id: string; name: string }>(
        await db.execute(sql`
            SELECT u.id::text AS id, COALESCE(NULLIF(u.name, ''), u.email) AS name FROM users u
             WHERE u.role = 'asm' AND u.is_active IS NOT FALSE AND ${scoped}
             ORDER BY 2
        `),
    );
    const people = user.role === "asm" ? asms.filter((a) => a.id === user.id) : asms;
    const reviewerRole = (PJP_REVIEWER_ROLES as readonly string[]).includes((user.role ?? "").toLowerCase());
    const next3 = [1, 2, 3].map((i) => addDays(start, 7 * i));
    const upcomingRows = people.length
        ? rowsOf<{ owner: string; week_start: string; stops: number; days: number }>(
              await db.execute(sql`
                SELECT p.owner_user_id AS owner, p.period_start::text AS week_start, count(s.id)::int AS stops, count(DISTINCT s.planned_date)::int AS days
                  FROM pjp_plans p LEFT JOIN pjp_plan_stops s ON s.plan_id = p.id AND s.plan_status <> 'rescheduled'
                 WHERE ${inList(sql`p.owner_user_id`, people.map((p) => p.id))} AND p.period_start IN (${sql.join(next3.map((d) => sql`${d}::date`), sql`, `)})
                   AND p.status IN ('draft', 'active')
                 GROUP BY 1, 2
            `),
          )
        : [];
    const rows: TeamWeekRow[] = [];
    for (const p of people) {
        const plan = await getPlan(p.id, start);
        const week = plan ? await weekView(p.id, start, now) : null;
        const can_review = p.id !== user.id && (reviewerRole || (await managersOf(p.id)).some((m) => m.id === user.id));
        rows.push({
            owner: p,
            plan,
            week,
            upcoming: next3.map((ws) => {
                const r = upcomingRows.find((x) => x.owner === p.id && x.week_start === ws);
                return { week_start: ws, stops: r?.stops ?? 0, days: r?.days ?? 0 };
            }),
            can_review,
        });
    }
    return rows;
}

/** The owner's name for a plan (notifications). */
export async function planOwnerName(ownerId: string): Promise<string | null> {
    const r = rowsOf<{ name: string | null }>(await db.execute(sql`SELECT COALESCE(NULLIF(name, ''), email) AS name FROM users WHERE id::text = ${ownerId}`));
    return r[0]?.name ?? null;
}
