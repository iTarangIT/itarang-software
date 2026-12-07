/**
 * PJP (Pre-Journey Plan) — the database side. Server only.
 * Rules: ./pjpRules.ts. Tables: drizzle/E-401_pjp_plans.sql.
 *
 * E-401 is NOT mirrored in schema.ts, so everything here is raw SQL behind
 * hasPjp(): before the migration the PJP page says "not set up" and the
 * WhatsApp tools answer that PJP is not on yet.
 *
 * Every write goes through ONE function per change (add / drop / move /
 * purpose / day off / match), each of which checks the lock, stamps
 * edited_by / edited_at / source on the row and writes one audit_logs row
 * (entity_type pjp_plan | pjp_stop). The web routes, the WhatsApp appliers and
 * the jobs all call these, so the rules cannot drift between channels.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { generateId } from "@/lib/api-utils";
import { claimLead, type ClaimOutcome } from "@/lib/inside-sales/claimLead";
import { pendingByLead } from "@/lib/leads/transferRequests";
import { myDealerRows } from "@/lib/accounts/myDealers";
import { tabFilter } from "@/lib/asm/queryBuilder";
import {
    DROP_REASON_LABEL,
    LOCK_MESSAGE,
    PjpConflictError,
    PjpLockedError,
    isPlanDay,
    istToday,
    lockedDay,
    nextPlannableDay,
    opAllowed,
    summarizeWeek,
    weekDays,
    weekOf,
    type DayLock,
    type DropReason,
    type OffReason,
    type PjpPurpose,
    type PjpSource,
    type StopStatus,
    type WeekSummary,
} from "./pjpRules";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Q = Tx | typeof db;
export const rowsOf = <T>(r: unknown): T[] => (Array.isArray(r) ? r : ((r as { rows?: T[] })?.rows ?? [])) as T[];
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------
// Probe
// ---------------------------------------------------------------------------

let probe: { at: number; ok: boolean } | null = null;

/** Is E-401 on this database? Cached for a minute. */
export async function hasPjp(): Promise<boolean> {
    if (probe && Date.now() - probe.at < 60_000) return probe.ok;
    let ok = false;
    try {
        const r = rowsOf<{ ok: boolean }>(
            await db.execute(sql`
                SELECT to_regclass('public.pjp_plans') IS NOT NULL
                   AND EXISTS (SELECT 1 FROM information_schema.columns
                                WHERE table_schema = 'public' AND table_name = 'pjp_plan_stops' AND column_name = 'planned_date') AS ok
            `),
        );
        ok = Boolean(r[0]?.ok);
    } catch {
        ok = false;
    }
    probe = { at: Date.now(), ok };
    return ok;
}

/** Tests / scripts: forget the cached probe. */
export function resetPjpProbe(): void {
    probe = null;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Who is making the change and through which channel. id null = the system. */
export type Actor = { id: string | null; source: PjpSource };

export type DayOff = { date: string; reason: OffReason | string };

export type PlanRow = {
    id: string;
    owner_user_id: string;
    created_by: string;
    period_start: string;
    period_end: string;
    status: string;
    source: string;
    days_off: DayOff[];
    closed_at: string | null;
    summary_json: WeekSummary | null;
    created_at: string;
    updated_at: string;
    /** E-403 — not_submitted | submitted | approved | changes_requested (not_submitted before the migration). */
    review_status: string;
    submitted_at: string | null;
    reviewed_by: string | null;
    reviewed_at: string | null;
    review_note: string | null;
};

export type StopRow = {
    id: string;
    plan_id: string;
    planned_date: string;
    account_id: string | null;
    dealer_lead_id: string | null;
    dealer_name: string | null;
    purpose: PjpPurpose;
    remark: string | null;
    sequence: number;
    plan_status: StopStatus;
    visit_id: string | null;
    visit_capture_id: string | null;
    outcome_json: Record<string, unknown> | null;
    skip_reason: string | null;
    moved_to_stop_id: string | null;
    from_stop_id: string | null;
    source: string;
    created_by: string | null;
    edited_by: string | null;
    edited_at: string | null;
    completed_at: string | null;
    created_at: string;
    /** E-403 — the ASM's visit report (null before the migration / until one is recorded). Shape: pjpRules VisitReport. */
    visit_report: Record<string, unknown> | null;
};

export type WeekDay = { date: string; lock: DayLock; off: DayOff | null; stops: StopRow[] };

export type PjpWeek = {
    week_start: string;
    week_end: string;
    today: string;
    plan: PlanRow | null;
    days: WeekDay[];
    summary: WeekSummary;
};

export type DealerRef = { account_id?: string | null; dealer_lead_id?: string | null };

export type DealerHit = {
    kind: "account" | "lead" | "unowned_lead" | "other_lead";
    id: string;
    name: string;
    city: string | null;
    phone: string | null;
    last_visit: string | null;
    /** An unowned lead in the ASM's territory: adding it claims it first. */
    claimable: boolean;
    /** E-402 — an in-territory lead SOMEONE ELSE owns: the ASM can only ask for it. */
    owner?: { id: string; name: string | null; role: string | null } | null;
    /** E-402 — the ASM's open transfer request for that lead, if any. */
    request_id?: string | null;
};

export type Suggestion = {
    /** pending = not visited last week · due = a visit booked this week · next = a "next visit" date from the last visit · stale = own dealer, 30+ days */
    kind: "pending" | "due" | "next" | "stale";
    account_id: string | null;
    dealer_lead_id: string | null;
    dealer_name: string;
    purpose: PjpPurpose | null;
    /** The date it was due / planned, when known. */
    date: string | null;
    note: string;
};

export type RevisitCard = {
    last_visit_date: string | null;
    visit_outcome: string | null;
    remarks: string | null;
    next_visit_date: string | null;
    last_purpose: PjpPurpose | null;
    last_answers: Record<string, unknown> | null;
    pending_count: number;
};

export type AuditRow = {
    id: string;
    action: string;
    performed_by: string | null;
    performed_by_name: string | null;
    source: string | null;
    old_data: unknown;
    new_data: unknown;
    created_at: string;
};

export type PjpAction =
    | "pjp_plan_save"
    | "pjp_stop_add"
    | "pjp_stop_drop"
    | "pjp_stop_move"
    | "pjp_stop_purpose"
    | "pjp_stop_outcome"
    | "pjp_stop_matched"
    | "pjp_off_plan"
    | "pjp_day_off"
    | "pjp_claim_from_plan"
    | "pjp_tomorrow_confirmed"
    | "pjp_sweep"
    | "pjp_week_close"
    // E-403 — review + visit report (pjpReview.ts).
    | "pjp_plan_submit"
    | "pjp_plan_review"
    | "pjp_visit_report";

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

// E-403 review columns are read through to_jsonb so a database without the
// migration still answers (not_submitted / NULL) instead of "column does not exist".
export const PLAN_COLS = sql`
    id::text AS id, owner_user_id, created_by, period_start::text AS period_start, period_end::text AS period_end,
    status, source, COALESCE(days_off, '[]'::jsonb) AS days_off, closed_at::text AS closed_at, summary_json,
    created_at::text AS created_at, updated_at::text AS updated_at,
    COALESCE(to_jsonb(pjp_plans) ->> 'review_status', 'not_submitted') AS review_status,
    to_jsonb(pjp_plans) ->> 'submitted_at' AS submitted_at,
    to_jsonb(pjp_plans) ->> 'reviewed_by' AS reviewed_by,
    to_jsonb(pjp_plans) ->> 'reviewed_at' AS reviewed_at,
    to_jsonb(pjp_plans) ->> 'review_note' AS review_note`;

export const STOP_COLS = sql`
    s.id::text AS id, s.plan_id::text AS plan_id, s.planned_date::text AS planned_date, s.account_id, s.dealer_lead_id,
    s.dealer_name, s.purpose, s.remark, s.sequence, s.plan_status, s.visit_id::text AS visit_id,
    s.visit_capture_id::text AS visit_capture_id, s.outcome_json, s.skip_reason, s.moved_to_stop_id::text AS moved_to_stop_id,
    s.from_stop_id::text AS from_stop_id, s.source, s.created_by, s.edited_by, s.edited_at::text AS edited_at,
    s.completed_at::text AS completed_at, s.created_at::text AS created_at,
    to_jsonb(s) -> 'visit_report' AS visit_report`;

const uuidOrNull = (v: string | null | undefined) => (v && UUID_RE.test(v) ? v : null);

/** The dealer key a stop is matched / de-duplicated on. */
const dealerKey = (d: DealerRef) => (d.account_id ? `A:${d.account_id}` : `L:${d.dealer_lead_id}`);

export async function audit(
    q: Q,
    a: {
        entityType: "pjp_plan" | "pjp_stop";
        entityId: string;
        action: PjpAction;
        actor: Actor;
        old?: unknown;
        new?: unknown;
        changes?: Record<string, unknown>;
    },
): Promise<void> {
    const id = await generateId("AUDIT");
    const changes = { ...(a.changes ?? {}), source: a.actor.source };
    await q.execute(sql`
        INSERT INTO audit_logs (id, entity_type, entity_id, action, performed_by, old_data, new_data, changes)
        VALUES (${id}, ${a.entityType}, ${a.entityId}, ${a.action}, ${uuidOrNull(a.actor.id)}::uuid,
                ${a.old === undefined ? null : JSON.stringify(a.old)}::jsonb,
                ${a.new === undefined ? null : JSON.stringify(a.new)}::jsonb,
                ${JSON.stringify(changes)}::jsonb)
    `);
}

/** Lock check that throws the way the routes and appliers expect. */
function assertOp(op: Parameters<typeof opAllowed>[0], dateIst: string, now: Date): DayLock {
    const lock = lockedDay(dateIst, istToday(now));
    const ok = opAllowed(op, lock);
    if (!ok.ok) throw new PjpLockedError(ok.reason);
    return lock;
}

async function dealerName(q: Q, d: DealerRef): Promise<string | null> {
    if (d.account_id) {
        const r = rowsOf<{ name: string | null }>(
            await q.execute(sql`SELECT business_entity_name AS name FROM accounts WHERE id = ${d.account_id}`),
        );
        return r[0]?.name ?? null;
    }
    if (d.dealer_lead_id) {
        const r = rowsOf<{ name: string | null }>(
            await q.execute(sql`SELECT COALESCE(NULLIF(shop_name, ''), dealer_name) AS name FROM dealer_leads WHERE id = ${d.dealer_lead_id}`),
        );
        return r[0]?.name ?? null;
    }
    return null;
}

export type ResolvedDealer = { kind: "account" | "lead" | "unowned_lead"; account_id: string | null; dealer_lead_id: string | null; name: string; city: string | null };

/**
 * Who may go on this owner's plan: any dealer account (an ASM visits any
 * dealer), a lead he owns or is the field ASM of, or an UNOWNED lead inside his
 * territory (the Unclaimed tab's rule) — which `addStop` claims first. Anyone
 * else's lead resolves to null, exactly like a lead that does not exist.
 */
export async function resolveDealer(q: Q, ownerId: string, d: DealerRef): Promise<ResolvedDealer | null> {
    if (d.account_id) {
        const r = rowsOf<{ id: string; name: string | null }>(
            await q.execute(sql`SELECT id, business_entity_name AS name FROM accounts WHERE id = ${d.account_id}`),
        );
        return r[0] ? { kind: "account", account_id: r[0].id, dealer_lead_id: null, name: r[0].name ?? "Dealer", city: null } : null;
    }
    if (d.dealer_lead_id) {
        const r = rowsOf<{ id: string; name: string | null; city: string | null; mine: boolean; claimable: boolean }>(
            await q.execute(sql`
                SELECT dl.id, COALESCE(NULLIF(dl.shop_name, ''), dl.dealer_name) AS name, dl.city,
                       (dl.current_owner_id = ${ownerId} OR dl.asm_id = ${ownerId}) AS mine,
                       (${tabFilter("unclaimed", ownerId)}) AS claimable
                  FROM dealer_leads dl
                 WHERE dl.id = ${d.dealer_lead_id}
            `),
        );
        const row = r[0];
        if (!row) return null;
        const name = row.name ?? "Lead";
        if (row.mine) return { kind: "lead", account_id: null, dealer_lead_id: row.id, name, city: row.city };
        if (row.claimable) return { kind: "unowned_lead", account_id: null, dealer_lead_id: row.id, name, city: row.city };
        return null;
    }
    return null;
}

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

export async function getPlan(ownerId: string, weekStart: string, q: Q = db): Promise<PlanRow | null> {
    const r = rowsOf<PlanRow>(
        await q.execute(sql`
            SELECT ${PLAN_COLS} FROM pjp_plans
             WHERE owner_user_id = ${ownerId} AND period_start = ${weekStart}::date AND status IN ('draft', 'active', 'completed')
             ORDER BY (status = 'active') DESC, created_at DESC LIMIT 1
        `),
    );
    return r[0] ?? null;
}

/** The ASM's plan for a week — created active on first use (the upsert key is the partial unique index). */
export async function getOrCreatePlan(tx: Q, ownerId: string, weekStart: string, actor: Actor): Promise<PlanRow> {
    const { start, end } = weekOf(weekStart);
    const existing = rowsOf<PlanRow>(
        await tx.execute(sql`
            SELECT ${PLAN_COLS} FROM pjp_plans
             WHERE owner_user_id = ${ownerId} AND period_start = ${start}::date AND status IN ('draft', 'active') LIMIT 1
        `),
    );
    if (existing[0]) return existing[0];
    await tx.execute(sql`
        INSERT INTO pjp_plans (owner_user_id, created_by, plan_type, period_start, period_end, status, source)
        VALUES (${ownerId}, ${actor.id ?? ownerId}, 'weekly', ${start}::date, ${end}::date, 'active', ${actor.source})
        ON CONFLICT DO NOTHING
    `);
    const r = rowsOf<PlanRow>(
        await tx.execute(sql`
            SELECT ${PLAN_COLS} FROM pjp_plans
             WHERE owner_user_id = ${ownerId} AND period_start = ${start}::date AND status IN ('draft', 'active') LIMIT 1
        `),
    );
    const plan = r[0]!;
    await audit(tx, { entityType: "pjp_plan", entityId: plan.id, action: "pjp_plan_save", actor, new: { week_start: start, week_end: end } });
    return plan;
}

export async function stopsOfPlan(q: Q, planId: string): Promise<StopRow[]> {
    return rowsOf<StopRow>(
        await q.execute(sql`
            SELECT ${STOP_COLS} FROM pjp_plan_stops s
             WHERE s.plan_id = ${planId}::uuid
             ORDER BY s.planned_date, s.sequence, s.created_at
        `),
    );
}

/** The week view: plan, days with their lock state, stops grouped by day, counts. */
export async function listWeek(ownerId: string, weekStart: string, now: Date = new Date()): Promise<PjpWeek> {
    const { start, end } = weekOf(weekStart);
    const today = istToday(now);
    const plan = await getPlan(ownerId, start);
    const stops = plan ? await stopsOfPlan(db, plan.id) : [];
    const offs = new Map((plan?.days_off ?? []).map((o) => [o.date, o]));
    const days: WeekDay[] = weekDays(start).map((date) => ({
        date,
        lock: lockedDay(date, today),
        off: offs.get(date) ?? null,
        stops: stops.filter((s) => s.planned_date === date),
    }));
    return { week_start: start, week_end: end, today, plan, days, summary: summarizeWeek(stops) };
}

/** One day's stops (today's list, tomorrow's confirm). */
export async function listDay(ownerId: string, dateIst: string): Promise<StopRow[]> {
    return rowsOf<StopRow>(
        await db.execute(sql`
            SELECT ${STOP_COLS} FROM pjp_plan_stops s
              JOIN pjp_plans p ON p.id = s.plan_id
             WHERE p.owner_user_id = ${ownerId} AND s.planned_date = ${dateIst}::date
               AND p.status IN ('draft', 'active', 'completed')
             ORDER BY s.sequence, s.created_at
        `),
    );
}

export async function isDayOff(ownerId: string, dateIst: string): Promise<boolean> {
    const plan = await getPlan(ownerId, weekOf(dateIst).start);
    return Boolean(plan?.days_off.some((o) => o.date === dateIst));
}

// ---------------------------------------------------------------------------
// Stops
// ---------------------------------------------------------------------------

/** A stop with its owner, or null when it is not this ASM's. */
export async function loadOwnStop(stopId: string, ownerId: string, q: Q = db, forUpdate = false): Promise<(StopRow & { owner_user_id: string }) | null> {
    if (!UUID_RE.test(stopId)) return null;
    const r = rowsOf<StopRow & { owner_user_id: string }>(
        await q.execute(sql`
            SELECT ${STOP_COLS}, p.owner_user_id FROM pjp_plan_stops s
              JOIN pjp_plans p ON p.id = s.plan_id
             WHERE s.id = ${stopId}::uuid AND p.owner_user_id = ${ownerId}
             ${forUpdate ? sql`FOR UPDATE OF s` : sql``}
        `),
    );
    return r[0] ?? null;
}

/** Whose plan a stop belongs to — the team view's read-only stop history (5 Dec). */
export async function stopOwner(stopId: string): Promise<string | null> {
    if (!UUID_RE.test(stopId)) return null;
    const r = rowsOf<{ owner: string }>(
        await db.execute(sql`SELECT p.owner_user_id AS owner FROM pjp_plan_stops s JOIN pjp_plans p ON p.id = s.plan_id WHERE s.id = ${stopId}::uuid`),
    );
    return r[0]?.owner ?? null;
}

export async function loadStop(q: Q, stopId: string): Promise<StopRow | null> {
    const r = rowsOf<StopRow>(await q.execute(sql`SELECT ${STOP_COLS} FROM pjp_plan_stops s WHERE s.id = ${stopId}::uuid`));
    return r[0] ?? null;
}

/** Is this dealer already on that day (an open or done stop)? */
export async function duplicateOn(q: Q, planId: string, dateIst: string, d: DealerRef): Promise<StopRow | null> {
    const r = rowsOf<StopRow>(
        await q.execute(sql`
            SELECT ${STOP_COLS} FROM pjp_plan_stops s
             WHERE s.plan_id = ${planId}::uuid AND s.planned_date = ${dateIst}::date
               AND s.plan_status NOT IN ('not_visited', 'rescheduled')
               AND ((${d.account_id ?? null}::text IS NOT NULL AND s.account_id = ${d.account_id ?? null})
                 OR (${d.dealer_lead_id ?? null}::text IS NOT NULL AND s.dealer_lead_id = ${d.dealer_lead_id ?? null}))
             LIMIT 1
        `),
    );
    return r[0] ?? null;
}

export type AddStopInput = {
    ownerId: string;
    planned_date: string;
    account_id?: string | null;
    dealer_lead_id?: string | null;
    /** An unowned lead in the ASM's territory: claim it in the same transaction, then plan it. */
    claim_lead_id?: string | null;
    dealer_name?: string | null;
    purpose: PjpPurpose;
    remark?: string | null;
    from_stop_id?: string | null;
    /** Add even when the dealer is already on that day. */
    force?: boolean;
    /** System use (match hook): skip the lock and write this status. */
    status?: StopStatus;
    visit_id?: string | null;
    visit_capture_id?: string | null;
};

/**
 * Plan one dealer on one day. Refuses a locked day, `other` without a remark,
 * and (unless forced) the same dealer twice on a day. With `claim_lead_id`
 * the lead is claimed first (claimLead's own `current_owner_id IS NULL` guard
 * decides a race) and both go in one audit trail.
 */
export async function addStop(tx: Tx, input: AddStopInput, actor: Actor, now: Date = new Date()): Promise<StopRow> {
    const status: StopStatus = input.status ?? "planned";
    if (status !== "off_plan") assertOp("add", input.planned_date, now);
    if (!isPlanDay(input.planned_date)) throw new PjpConflictError("Sunday plan mein nahi aata.");
    if (input.purpose === "other" && !input.remark?.trim()) throw new PjpConflictError("Purpose 'Other' ke saath remark likhna zaroori hai.");

    let leadId = input.dealer_lead_id ?? null;
    let claimed: ClaimOutcome | null = null;
    if (input.claim_lead_id) {
        if (!actor.id) throw new PjpConflictError("Claim ke liye user chahiye.");
        await tx.execute(sql`SELECT id FROM dealer_leads WHERE id = ${input.claim_lead_id} FOR UPDATE`);
        // Only an unowned lead INSIDE the owner's territory may be claimed from the plan (the user's rule, 4 Dec).
        const rd = await resolveDealer(tx, input.ownerId, { dealer_lead_id: input.claim_lead_id });
        if (!rd) throw new PjpConflictError("Lead nahi mili.");
        if (rd.kind === "unowned_lead") {
            claimed = await claimLead(input.claim_lead_id, actor.id, { tx, actorRole: "asm" });
            if (!claimed.ok) {
                const why = claimed.reason === "already_owned" ? "yeh lead ab kisi aur ke paas hai" : claimed.reason === "terminal" ? "yeh lead band ho chuki hai" : "lead nahi mili";
                throw new PjpConflictError(`Claim nahi hua: ${why}.`);
            }
        } else if (rd.kind !== "lead") {
            throw new PjpConflictError("Yeh lead aapke territory ki unowned lead nahi hai.");
        }
        leadId = input.claim_lead_id;
    } else if (leadId && status !== "off_plan") {
        // His own lead, or an unowned territory lead he must claim first (claim_lead_id). Anyone else's: as if it did not exist.
        const rd = await resolveDealer(tx, input.ownerId, { dealer_lead_id: leadId });
        if (!rd) throw new PjpConflictError("Yeh lead nahi mili ya aapki nahi hai.");
        if (rd.kind === "unowned_lead") throw new PjpConflictError("Yeh lead abhi kisi ki nahi hai – claim karke add karo.");
    }
    const ref: DealerRef = { account_id: input.account_id ?? null, dealer_lead_id: leadId };
    if (!ref.account_id && !ref.dealer_lead_id) throw new PjpConflictError("Dealer chahiye (account ya lead).");

    const plan = await getOrCreatePlan(tx, input.ownerId, weekOf(input.planned_date).start, actor);
    if (input.planned_date < plan.period_start || input.planned_date > plan.period_end) throw new PjpConflictError("Din is hafte ka nahi hai.");
    if (plan.days_off.some((o) => o.date === input.planned_date)) throw new PjpConflictError("Us din Off marked hai – pehle Off hatao.");
    if (!input.force && status !== "off_plan") {
        const dup = await duplicateOn(tx, plan.id, input.planned_date, ref);
        if (dup) throw new PjpConflictError(`${dup.dealer_name ?? "Yeh dealer"} us din already plan mein hai.`);
    }
    const name = input.dealer_name?.trim() || (await dealerName(tx, ref)) || "Dealer";
    const seq = rowsOf<{ n: number }>(
        await tx.execute(sql`SELECT COALESCE(MAX(sequence), 0) + 1 AS n FROM pjp_plan_stops WHERE plan_id = ${plan.id}::uuid AND planned_date = ${input.planned_date}::date`),
    )[0]!.n;
    const r = rowsOf<{ id: string }>(
        await tx.execute(sql`
            INSERT INTO pjp_plan_stops
                (plan_id, planned_date, account_id, dealer_lead_id, dealer_name, purpose, remark, sequence, plan_status,
                 visit_id, visit_capture_id, from_stop_id, source, created_by, edited_by, edited_at, completed_at)
            VALUES (${plan.id}::uuid, ${input.planned_date}::date, ${ref.account_id}, ${ref.dealer_lead_id}, ${name},
                    ${input.purpose}, ${input.remark?.trim() || null}, ${seq}, ${status},
                    ${uuidOrNull(input.visit_id)}::uuid, ${uuidOrNull(input.visit_capture_id)}::uuid, ${uuidOrNull(input.from_stop_id)}::uuid,
                    ${actor.source}, ${actor.id}, ${actor.id}, now(),
                    ${status === "off_plan" || status === "verified" || status === "partial" ? sql`now()` : sql`NULL`})
            RETURNING id::text AS id
        `),
    );
    const stop = (await loadStop(tx, r[0]!.id))!;
    await audit(tx, {
        entityType: "pjp_stop",
        entityId: stop.id,
        action: status === "off_plan" ? "pjp_off_plan" : "pjp_stop_add",
        actor,
        new: { planned_date: stop.planned_date, dealer: name, dealer_key: dealerKey(ref), purpose: stop.purpose, remark: stop.remark, status, from_stop_id: stop.from_stop_id },
    });
    if (claimed?.ok) {
        await audit(tx, { entityType: "pjp_stop", entityId: stop.id, action: "pjp_claim_from_plan", actor, new: { dealer_lead_id: leadId, dealer: name } });
    }
    return stop;
}

/**
 * Cancel a stop. TODAY: the row stays, the reason is mandatory and decides the
 * status (not_visited / partial / rescheduled + a copy on the next plannable
 * day). OPEN day: the row is deleted; the audit row keeps it. PAST: refused.
 */
export async function dropStop(
    tx: Tx,
    stopId: string,
    ownerId: string,
    a: { reason: DropReason; remark?: string | null },
    actor: Actor,
    now: Date = new Date(),
): Promise<{ stop: StopRow; copy: StopRow | null; deleted: boolean }> {
    const cur = await loadOwnStop(stopId, ownerId, tx, true);
    if (!cur) throw new PjpConflictError("Stop nahi mila.");
    if (cur.plan_status !== "planned") throw new PjpConflictError(`Yeh stop ${cur.plan_status.replace("_", " ")} hai – cancel nahi hota.`);
    const lock = assertOp("drop", cur.planned_date, now);
    if (a.reason === "other" && !a.remark?.trim()) throw new PjpConflictError("Reason 'Aur kuch' ke saath likho kya hua.");
    const reasonText = a.remark?.trim() ? `${DROP_REASON_LABEL[a.reason]} – ${a.remark.trim()}` : DROP_REASON_LABEL[a.reason];

    if (lock === "open") {
        await tx.execute(sql`DELETE FROM pjp_plan_stops WHERE id = ${cur.id}::uuid`);
        await audit(tx, { entityType: "pjp_stop", entityId: cur.id, action: "pjp_stop_drop", actor, old: cur, new: { deleted: true, reason: a.reason, reason_text: reasonText } });
        return { stop: { ...cur, plan_status: "not_visited", skip_reason: reasonText }, copy: null, deleted: true };
    }

    let status: StopStatus = "not_visited";
    let copy: StopRow | null = null;
    if (a.reason === "visit_kiya_tha") status = "partial";
    if (a.reason === "kal_jaunga") {
        const plan = await getPlan(ownerId, weekOf(cur.planned_date).start, tx);
        const next = nextPlannableDay(cur.planned_date, (plan?.days_off ?? []).map((o) => o.date));
        if (next) {
            status = "rescheduled";
            copy = await addStop(
                tx,
                { ownerId, planned_date: next, account_id: cur.account_id, dealer_lead_id: cur.dealer_lead_id, dealer_name: cur.dealer_name, purpose: cur.purpose, remark: cur.remark, from_stop_id: cur.id, force: true },
                actor,
                now,
            );
        }
    }
    await tx.execute(sql`
        UPDATE pjp_plan_stops
           SET plan_status = ${status}, skip_reason = ${reasonText}, moved_to_stop_id = ${copy?.id ?? null}::uuid,
               completed_at = now(), edited_by = ${actor.id}, edited_at = now(), source = ${actor.source}
         WHERE id = ${cur.id}::uuid
    `);
    const stop = (await loadStop(tx, cur.id))!;
    await audit(tx, {
        entityType: "pjp_stop",
        entityId: stop.id,
        action: "pjp_stop_drop",
        actor,
        old: { plan_status: cur.plan_status },
        new: { plan_status: status, reason: a.reason, reason_text: reasonText, moved_to_stop_id: copy?.id ?? null, moved_to_date: copy?.planned_date ?? null },
    });
    return { stop, copy, deleted: false };
}

/** Move a stop to another OPEN day of the same week (both days must be open). */
export async function moveStop(tx: Tx, stopId: string, ownerId: string, toDate: string, actor: Actor, now: Date = new Date()): Promise<StopRow> {
    const cur = await loadOwnStop(stopId, ownerId, tx, true);
    if (!cur) throw new PjpConflictError("Stop nahi mila.");
    if (cur.plan_status !== "planned") throw new PjpConflictError("Sirf planned stop move hota hai.");
    assertOp("move_from", cur.planned_date, now);
    assertOp("move_to", toDate, now);
    if (toDate === cur.planned_date) return cur;
    if (!isPlanDay(toDate)) throw new PjpConflictError("Sunday plan mein nahi aata.");
    const copy = await addStop(
        tx,
        { ownerId, planned_date: toDate, account_id: cur.account_id, dealer_lead_id: cur.dealer_lead_id, dealer_name: cur.dealer_name, purpose: cur.purpose, remark: cur.remark, from_stop_id: cur.id },
        actor,
        now,
    );
    // The origin row goes (an open day keeps no history rows); the copy carries from_stop_id.
    await tx.execute(sql`DELETE FROM pjp_plan_stops WHERE id = ${cur.id}::uuid`);
    await audit(tx, { entityType: "pjp_stop", entityId: copy.id, action: "pjp_stop_move", actor, old: { planned_date: cur.planned_date, stop_id: cur.id }, new: { planned_date: toDate } });
    return copy;
}

export async function setPurpose(tx: Tx, stopId: string, ownerId: string, purpose: PjpPurpose, remark: string | null | undefined, actor: Actor, now: Date = new Date()): Promise<StopRow> {
    const cur = await loadOwnStop(stopId, ownerId, tx, true);
    if (!cur) throw new PjpConflictError("Stop nahi mila.");
    if (cur.plan_status !== "planned") throw new PjpConflictError("Sirf planned stop ka purpose badalta hai.");
    assertOp("purpose", cur.planned_date, now);
    const rem = remark === undefined ? cur.remark : remark?.trim() || null;
    if (purpose === "other" && !rem) throw new PjpConflictError("Purpose 'Other' ke saath remark likhna zaroori hai.");
    await tx.execute(sql`
        UPDATE pjp_plan_stops SET purpose = ${purpose}, remark = ${rem}, edited_by = ${actor.id}, edited_at = now(), source = ${actor.source}
         WHERE id = ${cur.id}::uuid
    `);
    const stop = (await loadStop(tx, cur.id))!;
    await audit(tx, { entityType: "pjp_stop", entityId: stop.id, action: "pjp_stop_purpose", actor, old: { purpose: cur.purpose, remark: cur.remark }, new: { purpose, remark: rem } });
    return stop;
}

/** Add / change the remark on any stop (allowed on today too — it changes no plan). */
export async function setRemark(tx: Tx, stopId: string, ownerId: string, remark: string, actor: Actor): Promise<StopRow> {
    const cur = await loadOwnStop(stopId, ownerId, tx, true);
    if (!cur) throw new PjpConflictError("Stop nahi mila.");
    await tx.execute(sql`UPDATE pjp_plan_stops SET remark = ${remark.trim() || null}, edited_by = ${actor.id}, edited_at = now(), source = ${actor.source} WHERE id = ${cur.id}::uuid`);
    const stop = (await loadStop(tx, cur.id))!;
    await audit(tx, { entityType: "pjp_stop", entityId: stop.id, action: "pjp_stop_purpose", actor, old: { remark: cur.remark }, new: { remark: stop.remark } });
    return stop;
}

/** Mark an OPEN day Off (reason) or working again (null). A day with planned stops must be emptied first. */
export async function setDayOff(tx: Tx, ownerId: string, dateIst: string, reason: OffReason | null, actor: Actor, now: Date = new Date()): Promise<PlanRow> {
    assertOp("day_off", dateIst, now);
    const plan = await getOrCreatePlan(tx, ownerId, weekOf(dateIst).start, actor);
    if (reason) {
        const open = rowsOf<{ n: number }>(
            await tx.execute(sql`SELECT count(*)::int AS n FROM pjp_plan_stops WHERE plan_id = ${plan.id}::uuid AND planned_date = ${dateIst}::date AND plan_status = 'planned'`),
        )[0]!.n;
        if (open > 0) throw new PjpConflictError(`Us din ${open} stop planned hai – pehle unhe hatao ya move karo.`);
    }
    const before = plan.days_off;
    const after = before.filter((o) => o.date !== dateIst).concat(reason ? [{ date: dateIst, reason }] : []).sort((a, b) => a.date.localeCompare(b.date));
    await tx.execute(sql`UPDATE pjp_plans SET days_off = ${JSON.stringify(after)}::jsonb, updated_at = now() WHERE id = ${plan.id}::uuid`);
    await audit(tx, { entityType: "pjp_plan", entityId: plan.id, action: "pjp_day_off", actor, old: { date: dateIst, reason: before.find((o) => o.date === dateIst)?.reason ?? null }, new: { date: dateIst, reason } });
    return { ...plan, days_off: after };
}

export type SaveWeekInput = {
    week_start: string;
    stops: Array<{ planned_date: string; account_id?: string | null; dealer_lead_id?: string | null; claim_lead_id?: string | null; dealer_name?: string | null; purpose: PjpPurpose; remark?: string | null }>;
    days_off?: Array<{ date: string; reason: OffReason }>;
};

/**
 * The Monday plan in one go: Off days first, then every stop. Adds to an
 * existing week (never deletes). A stop on a locked day or a duplicate is
 * skipped and reported, the rest is saved.
 */
export type SaveWeekResult = { plan: PlanRow; added: StopRow[]; skipped: Array<{ planned_date: string; dealer: string; reason: string }> };

export async function saveWeek(ownerId: string, input: SaveWeekInput, actor: Actor, now: Date = new Date()): Promise<SaveWeekResult> {
    return db.transaction((tx) => saveWeekIn(tx, ownerId, input, actor, now));
}

/** saveWeek inside a transaction the caller owns (the Assistant executor's). */
export async function saveWeekIn(tx: Tx, ownerId: string, input: SaveWeekInput, actor: Actor, now: Date = new Date()): Promise<SaveWeekResult> {
    {
        let plan = await getOrCreatePlan(tx, ownerId, input.week_start, actor);
        const skipped: Array<{ planned_date: string; dealer: string; reason: string }> = [];
        for (const off of input.days_off ?? []) {
            try {
                plan = await setDayOff(tx, ownerId, off.date, off.reason, actor, now);
            } catch (e) {
                skipped.push({ planned_date: off.date, dealer: "(day off)", reason: e instanceof Error ? e.message : String(e) });
            }
        }
        const added: StopRow[] = [];
        for (const s of input.stops) {
            try {
                added.push(await addStop(tx, { ownerId, ...s }, actor, now));
            } catch (e) {
                if (e instanceof PjpLockedError || e instanceof PjpConflictError) {
                    skipped.push({ planned_date: s.planned_date, dealer: s.dealer_name ?? s.account_id ?? s.dealer_lead_id ?? s.claim_lead_id ?? "?", reason: e.message });
                } else throw e;
            }
        }
        return { plan, added, skipped };
    }
}

// ---------------------------------------------------------------------------
// Dealers, suggestions, revisit card
// ---------------------------------------------------------------------------

const like = (q: string) => `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;

type OtherRow = { id: string; name: string | null; city: string | null; phone: string | null; owner_id: string; owner_name: string | null; owner_role: string | null };

/**
 * What the ASM can put on the plan: his dealer accounts, his own leads (owned
 * or field-linked), and UNOWNED leads inside his territory (the Unclaimed
 * tab's rule — adding one claims it). Up to `limit` per group. E-402 adds a
 * fourth group he can only ASK for: in-territory leads someone else owns.
 */
export async function findDealers(user: { id: string; role: string }, query: string, limit = 5): Promise<{ accounts: DealerHit[]; leads: DealerHit[]; unowned: DealerHit[]; others: DealerHit[] }> {
    const q = query.trim();
    if (q.length < 2) return { accounts: [], leads: [], unowned: [], others: [] };
    const ql = q.toLowerCase();
    const pattern = like(q);
    const [mine, leads, unowned, others] = await Promise.all([
        myDealerRows(user).then((r) =>
            r.rows
                .filter((a) => a.account_id && (a.scope === "own" || user.role !== "asm") && a.dealer.toLowerCase().includes(ql))
                .slice(0, limit)
                .map<DealerHit>((a) => ({ kind: "account", id: a.account_id!, name: a.dealer, city: a.city, phone: null, last_visit: a.last_visit_date, claimable: false })),
        ),
        db.execute<{ id: string; name: string | null; city: string | null; phone: string | null; last_visit: string | null }>(sql`
            SELECT dl.id, COALESCE(NULLIF(dl.shop_name, ''), dl.dealer_name) AS name, dl.city, dl.phone,
                   (SELECT MAX(v.actual_visit_date)::text FROM lead_visits v WHERE v.dealer_lead_id = dl.id AND v.visit_status = 'visited') AS last_visit
              FROM dealer_leads dl
             WHERE (dl.current_owner_id = ${user.id} OR dl.asm_id = ${user.id})
               AND dl.lead_status IS DISTINCT FROM 'Converted' AND dl.lead_status IS DISTINCT FROM 'Lost' AND dl.is_active IS NOT FALSE
               AND (dl.shop_name ILIKE ${pattern} OR dl.dealer_name ILIKE ${pattern} OR dl.phone LIKE ${pattern})
             ORDER BY COALESCE(dl.last_touchpoint_at, dl.created_at) DESC NULLS LAST
             LIMIT ${limit}
        `),
        user.role === "asm"
            ? db.execute<{ id: string; name: string | null; city: string | null; phone: string | null }>(sql`
                SELECT dl.id, COALESCE(NULLIF(dl.shop_name, ''), dl.dealer_name) AS name, dl.city, dl.phone
                  FROM dealer_leads dl
                 WHERE ${tabFilter("unclaimed", user.id)}
                   AND (dl.shop_name ILIKE ${pattern} OR dl.dealer_name ILIKE ${pattern} OR dl.phone LIKE ${pattern})
                 ORDER BY dl.created_at DESC
                 LIMIT ${limit}
            `)
            : Promise.resolve([] as Array<{ id: string; name: string | null; city: string | null; phone: string | null }>),
        // E-402: owned by someone else and not field-linked to me — ask, don't claim.
        // No territory filter (5 Dec): a request takes nothing without the owner's
        // or management's say-so, and many leads carry no city/state at all (the
        // first real test, an ISR's lead with both NULL, never showed up). Leads in
        // the ASM's territory simply sort first.
        user.role === "asm"
            ? db.execute<OtherRow>(sql`
                SELECT dl.id, COALESCE(NULLIF(dl.shop_name, ''), dl.dealer_name) AS name, dl.city, dl.phone,
                       dl.current_owner_id::text AS owner_id, u.name AS owner_name, u.role AS owner_role
                  FROM dealer_leads dl
                  LEFT JOIN users u ON u.id::text = dl.current_owner_id::text
                 WHERE dl.current_owner_id IS NOT NULL AND dl.current_owner_id::text <> ${user.id}
                   AND (dl.asm_id IS NULL OR dl.asm_id::text <> ${user.id})
                   AND dl.lead_status IS DISTINCT FROM 'Converted' AND dl.lead_status IS DISTINCT FROM 'Lost' AND dl.is_active IS NOT FALSE
                   AND (dl.shop_name ILIKE ${pattern} OR dl.dealer_name ILIKE ${pattern} OR dl.phone LIKE ${pattern})
                 ORDER BY EXISTS (
                            SELECT 1 FROM asm_territories t
                            WHERE t.asm_id = ${user.id} AND t.state = dl.state AND (t.city IS NULL OR t.city = dl.city)
                              AND (t.active_from IS NULL OR t.active_from <= CURRENT_DATE) AND (t.active_to IS NULL OR t.active_to >= CURRENT_DATE)
                          ) DESC,
                          COALESCE(dl.last_touchpoint_at, dl.created_at) DESC NULLS LAST
                 LIMIT ${limit}
            `)
            : Promise.resolve([] as OtherRow[]),
    ]);
    const otherRows = rowsOf<OtherRow>(others);
    const pending = await pendingByLead(user.id, otherRows.map((o) => o.id)).catch(() => new Map<string, string>());
    return {
        others: otherRows.map((l) => ({
            kind: "other_lead" as const, id: l.id, name: l.name ?? "Lead", city: l.city, phone: l.phone, last_visit: null, claimable: false,
            owner: { id: l.owner_id, name: l.owner_name, role: l.owner_role }, request_id: pending.get(l.id) ?? null,
        })),
        accounts: mine,
        leads: rowsOf<{ id: string; name: string | null; city: string | null; phone: string | null; last_visit: string | null }>(leads).map((l) => ({
            kind: "lead", id: l.id, name: l.name ?? "Lead", city: l.city, phone: l.phone, last_visit: l.last_visit, claimable: false,
        })),
        unowned: rowsOf<{ id: string; name: string | null; city: string | null; phone: string | null }>(unowned).map((l) => ({
            kind: "unowned_lead", id: l.id, name: l.name ?? "Lead", city: l.city, phone: l.phone, last_visit: null, claimable: true,
        })),
    };
}

/** What to put on next week's plan: last week's leftovers, visits already booked, dealers not seen in 30 days. */
export async function suggestions(user: { id: string; role: string }, weekStart: string): Promise<Suggestion[]> {
    const { start, end } = weekOf(weekStart);
    const prev = weekOf(new Date(Date.parse(`${start}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)).start;
    const [pending, due, next, dealers, planned] = await Promise.all([
        db.execute<{ account_id: string | null; dealer_lead_id: string | null; dealer_name: string | null; purpose: PjpPurpose; planned_date: string; skip_reason: string | null }>(sql`
            SELECT s.account_id, s.dealer_lead_id, s.dealer_name, s.purpose, s.planned_date::text AS planned_date, s.skip_reason
              FROM pjp_plan_stops s JOIN pjp_plans p ON p.id = s.plan_id
             WHERE p.owner_user_id = ${user.id} AND p.period_start = ${prev}::date
               AND s.plan_status = 'not_visited'
             ORDER BY s.planned_date
             LIMIT 10
        `),
        db.execute<{ dealer_lead_id: string | null; account_id: string | null; name: string | null; scheduled_date: string }>(sql`
            SELECT v.dealer_lead_id, to_jsonb(v) ->> 'account_id' AS account_id,
                   COALESCE(a.business_entity_name, NULLIF(dl.shop_name, ''), dl.dealer_name) AS name,
                   v.scheduled_date::text AS scheduled_date
              FROM lead_visits v
              LEFT JOIN dealer_leads dl ON dl.id = v.dealer_lead_id
              LEFT JOIN accounts a ON a.id = (to_jsonb(v) ->> 'account_id')
             WHERE v.asm_id = ${user.id} AND v.visit_status IN ('scheduled', 'pending_scheduling')
               AND v.scheduled_date BETWEEN ${start}::date AND ${end}::date
             ORDER BY v.scheduled_date
             LIMIT 10
        `),
        // 5 Dec — the "next visit" date the ASM wrote on the last done visit falls in this week.
        db.execute<{ dealer_lead_id: string | null; account_id: string | null; name: string | null; next_visit_date: string }>(sql`
            SELECT DISTINCT ON (COALESCE(to_jsonb(v) ->> 'account_id', v.dealer_lead_id))
                   v.dealer_lead_id, to_jsonb(v) ->> 'account_id' AS account_id,
                   COALESCE(a.business_entity_name, NULLIF(dl.shop_name, ''), dl.dealer_name) AS name,
                   v.next_visit_date::text AS next_visit_date
              FROM lead_visits v
              LEFT JOIN dealer_leads dl ON dl.id = v.dealer_lead_id
              LEFT JOIN accounts a ON a.id = (to_jsonb(v) ->> 'account_id')
             WHERE v.asm_id = ${user.id} AND v.visit_status = 'visited'
               AND v.next_visit_date BETWEEN ${start}::date AND ${end}::date
             ORDER BY COALESCE(to_jsonb(v) ->> 'account_id', v.dealer_lead_id), v.actual_visit_date DESC NULLS LAST
             LIMIT 10
        `),
        myDealerRows(user).then((r) => r.rows.filter((a) => a.account_id && a.scope === "own" && a.not_visited_30).slice(0, 10)),
        // Already on this week's plan (any live stop): not a suggestion any more.
        db.execute<{ account_id: string | null; dealer_lead_id: string | null }>(sql`
            SELECT s.account_id, s.dealer_lead_id FROM pjp_plan_stops s JOIN pjp_plans p ON p.id = s.plan_id
             WHERE p.owner_user_id = ${user.id} AND p.period_start = ${start}::date AND s.plan_status <> 'not_visited'
        `),
    ]);
    const onPlan = new Set(rowsOf<{ account_id: string | null; dealer_lead_id: string | null }>(planned).map((s) => s.account_id ?? `L:${s.dealer_lead_id}`));
    const out: Suggestion[] = [];
    for (const s of rowsOf<{ account_id: string | null; dealer_lead_id: string | null; dealer_name: string | null; purpose: PjpPurpose; planned_date: string; skip_reason: string | null }>(pending)) {
        out.push({ kind: "pending", account_id: s.account_id, dealer_lead_id: s.dealer_lead_id, dealer_name: s.dealer_name ?? "Dealer", purpose: s.purpose, date: s.planned_date, note: `pichhle hafte reh gaya${s.skip_reason ? ` (${s.skip_reason})` : ""}` });
    }
    for (const v of rowsOf<{ dealer_lead_id: string | null; account_id: string | null; name: string | null; scheduled_date: string }>(due)) {
        out.push({ kind: "due", account_id: v.account_id, dealer_lead_id: v.account_id ? null : v.dealer_lead_id, dealer_name: v.name ?? "Dealer", purpose: null, date: v.scheduled_date, note: `visit booked ${v.scheduled_date}` });
    }
    for (const v of rowsOf<{ dealer_lead_id: string | null; account_id: string | null; name: string | null; next_visit_date: string }>(next)) {
        out.push({ kind: "next", account_id: v.account_id, dealer_lead_id: v.account_id ? null : v.dealer_lead_id, dealer_name: v.name ?? "Dealer", purpose: null, date: v.next_visit_date, note: `next visit due ${v.next_visit_date}` });
    }
    for (const a of dealers) {
        out.push({ kind: "stale", account_id: a.account_id, dealer_lead_id: null, dealer_name: a.dealer, purpose: null, date: a.last_visit_date, note: a.last_visit_date ? `last visit ${a.last_visit_date}` : "kabhi visit nahi hua" });
    }
    // One row per dealer, and none that is already planned this week.
    const seen = new Set<string>();
    return out.filter((s) => {
        const key = s.account_id ?? `L:${s.dealer_lead_id}`;
        if (onPlan.has(key) || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

/** The revisit card: the last visit to this dealer and what was pending. */
export async function lastVisitCard(d: DealerRef): Promise<RevisitCard | null> {
    if (!d.account_id && !d.dealer_lead_id) return null;
    const v = rowsOf<{ actual_visit_date: string | null; visit_outcome: string | null; visit_remarks: string | null; next_visit_date: string | null }>(
        await db.execute(sql`
            SELECT v.actual_visit_date::text AS actual_visit_date, v.visit_outcome, v.visit_remarks, v.next_visit_date::text AS next_visit_date
              FROM lead_visits v
             WHERE v.visit_status = 'visited'
               AND ((${d.account_id ?? null}::text IS NOT NULL AND (to_jsonb(v) ->> 'account_id') = ${d.account_id ?? null})
                 OR (${d.dealer_lead_id ?? null}::text IS NOT NULL AND v.dealer_lead_id = ${d.dealer_lead_id ?? null}))
             ORDER BY v.actual_visit_date DESC NULLS LAST, v.created_at DESC
             LIMIT 1
        `),
    );
    const s = rowsOf<{ purpose: PjpPurpose; outcome_json: Record<string, unknown> | null }>(
        await db.execute(sql`
            SELECT s.purpose, s.outcome_json FROM pjp_plan_stops s
             WHERE s.plan_status IN ('verified', 'partial')
               AND ((${d.account_id ?? null}::text IS NOT NULL AND s.account_id = ${d.account_id ?? null})
                 OR (${d.dealer_lead_id ?? null}::text IS NOT NULL AND s.dealer_lead_id = ${d.dealer_lead_id ?? null}))
             ORDER BY s.planned_date DESC LIMIT 1
        `),
    );
    const pend = rowsOf<{ n: number }>(
        await db.execute(sql`
            SELECT count(*)::int AS n FROM pjp_plan_stops s
             WHERE s.plan_status = 'not_visited'
               AND ((${d.account_id ?? null}::text IS NOT NULL AND s.account_id = ${d.account_id ?? null})
                 OR (${d.dealer_lead_id ?? null}::text IS NOT NULL AND s.dealer_lead_id = ${d.dealer_lead_id ?? null}))
        `),
    );
    if (!v[0] && !s[0]) return null;
    return {
        last_visit_date: v[0]?.actual_visit_date ?? null,
        visit_outcome: v[0]?.visit_outcome ?? null,
        remarks: v[0]?.visit_remarks ?? null,
        next_visit_date: v[0]?.next_visit_date ?? null,
        last_purpose: s[0]?.purpose ?? null,
        last_answers: s[0]?.outcome_json ?? null,
        pending_count: pend[0]?.n ?? 0,
    };
}

// ---------------------------------------------------------------------------
// Planned vs actual
// ---------------------------------------------------------------------------

export type BindVisitInput = {
    userId: string;
    visitId: string;
    captureId: string | null;
    leadId: string | null;
    accountId: string | null;
    dayIst: string;
    /** The stop the Check-in button was tapped on, when known. */
    preferStopId?: string | null;
};

/** The other id of the same dealer: an account's originating lead, or a lead's account. */
async function dealerAliases(q: Q, leadId: string | null, accountId: string | null): Promise<{ leadIds: string[]; accountIds: string[] }> {
    const leadIds = leadId ? [leadId] : [];
    const accountIds = accountId ? [accountId] : [];
    try {
        if (accountId) {
            const r = rowsOf<{ lead_id: string | null }>(await q.execute(sql`SELECT source_dealer_lead_id AS lead_id FROM account_ownership WHERE account_id = ${accountId}`));
            if (r[0]?.lead_id) leadIds.push(r[0].lead_id);
        }
        if (leadId) {
            const r = rowsOf<{ account_id: string | null }>(await q.execute(sql`SELECT account_id FROM account_ownership WHERE source_dealer_lead_id = ${leadId} LIMIT 1`));
            if (r[0]?.account_id) accountIds.push(r[0].account_id);
        }
    } catch {
        // No ownership table on this database: match on the direct ids only.
    }
    return { leadIds, accountIds };
}

/**
 * The match hook: bind a (verified) visit to the planned stop for that dealer
 * on that day — verified when it has a capture, partial otherwise. No stop
 * planned → an off_plan stop is written when the ASM has a plan that week.
 * Idempotent on visit_id. Plain UPDATE / INSERT only, so a caller can wrap it
 * in try/catch without leaving the transaction aborted on a logic miss.
 */
export async function bindVisit(tx: Q, v: BindVisitInput, source: PjpSource = "auto"): Promise<"bound" | "off_plan" | "none"> {
    if (!UUID_RE.test(v.visitId)) return "none";
    const already = rowsOf<{ id: string }>(await tx.execute(sql`SELECT id::text AS id FROM pjp_plan_stops WHERE visit_id = ${v.visitId}::uuid LIMIT 1`));
    if (already[0]) return "bound";
    const actor: Actor = { id: v.userId, source };
    const { leadIds, accountIds } = await dealerAliases(tx, v.leadId, v.accountId);
    const status: StopStatus = v.captureId ? "verified" : "partial";

    let target: StopRow | null = null;
    if (v.preferStopId && UUID_RE.test(v.preferStopId)) {
        const p = await loadOwnStop(v.preferStopId, v.userId, tx, true);
        if (p && p.plan_status === "planned" && p.planned_date === v.dayIst) target = p;
    }
    if (!target && (accountIds.length || leadIds.length)) {
        // IN lists, not `= ANY(${array})`: drizzle expands a JS array to a row
        // constructor, which errors at the DB and aborts the visit's transaction.
        const inList = (ids: string[]) => sql.join(ids.map((x) => sql`${x}`), sql`, `);
        const byAccount = accountIds.length ? sql`s.account_id IN (${inList(accountIds)})` : sql`false`;
        const byLead = leadIds.length ? sql`s.dealer_lead_id IN (${inList(leadIds)})` : sql`false`;
        const r = rowsOf<StopRow>(
            await tx.execute(sql`
                SELECT ${STOP_COLS} FROM pjp_plan_stops s JOIN pjp_plans p ON p.id = s.plan_id
                 WHERE p.owner_user_id = ${v.userId} AND s.planned_date = ${v.dayIst}::date AND s.plan_status = 'planned'
                   AND (${byAccount} OR ${byLead})
                 ORDER BY s.sequence LIMIT 1
                 FOR UPDATE OF s
            `),
        );
        target = r[0] ?? null;
    }
    if (target) {
        await tx.execute(sql`
            UPDATE pjp_plan_stops
               SET plan_status = ${status}, visit_id = ${v.visitId}::uuid, visit_capture_id = ${uuidOrNull(v.captureId)}::uuid,
                   completed_at = now(), edited_by = ${v.userId}, edited_at = now()
             WHERE id = ${target.id}::uuid
        `);
        await audit(tx, { entityType: "pjp_stop", entityId: target.id, action: "pjp_stop_matched", actor, old: { plan_status: "planned" }, new: { plan_status: status, visit_id: v.visitId, capture_id: v.captureId } });
        return "bound";
    }
    const plan = await getPlan(v.userId, weekOf(v.dayIst).start, tx);
    if (!plan) return "none";
    await addStop(
        tx as Tx,
        { ownerId: v.userId, planned_date: v.dayIst, account_id: v.accountId, dealer_lead_id: v.accountId ? null : v.leadId, purpose: "other", remark: "off-plan visit", status: "off_plan", visit_id: v.visitId, visit_capture_id: v.captureId, force: true },
        actor,
    );
    return "off_plan";
}

/** The purpose questions' answers after a visit; a next date books the follow-up stop. */
export async function recordOutcome(
    tx: Tx,
    stopId: string,
    ownerId: string,
    a: { answers: Record<string, unknown>; next_visit_date?: string | null },
    actor: Actor,
    now: Date = new Date(),
): Promise<{ stop: StopRow; followUp: StopRow | null }> {
    const cur = await loadOwnStop(stopId, ownerId, tx, true);
    if (!cur) throw new PjpConflictError("Stop nahi mila.");
    if (cur.plan_status !== "verified" && cur.plan_status !== "partial" && cur.plan_status !== "off_plan") throw new PjpConflictError("Pehle check-in karo, phir outcome.");
    await tx.execute(sql`
        UPDATE pjp_plan_stops SET outcome_json = ${JSON.stringify(a.answers)}::jsonb, edited_by = ${actor.id}, edited_at = now(), source = ${actor.source}
         WHERE id = ${cur.id}::uuid
    `);
    let followUp: StopRow | null = null;
    if (a.next_visit_date && lockedDay(a.next_visit_date, istToday(now)) === "open" && isPlanDay(a.next_visit_date)) {
        try {
            followUp = await addStop(
                tx,
                { ownerId, planned_date: a.next_visit_date, account_id: cur.account_id, dealer_lead_id: cur.dealer_lead_id, dealer_name: cur.dealer_name, purpose: cur.purpose, remark: cur.remark ?? `follow-up from ${cur.planned_date}`, from_stop_id: cur.id },
                { id: actor.id, source: "auto" },
                now,
            );
        } catch (e) {
            if (!(e instanceof PjpConflictError)) throw e;
        }
    }
    const stop = (await loadStop(tx, cur.id))!;
    await audit(tx, { entityType: "pjp_stop", entityId: stop.id, action: "pjp_stop_outcome", actor, old: { outcome_json: cur.outcome_json }, new: { outcome_json: a.answers, next_visit_date: a.next_visit_date ?? null, follow_up_stop_id: followUp?.id ?? null } });
    return { stop, followUp };
}

/** The 19:00 "Confirm" tap: an audit row, nothing else changes. */
export async function confirmTomorrow(ownerId: string, dateIst: string, actor: Actor): Promise<void> {
    const plan = await getPlan(ownerId, weekOf(dateIst).start);
    if (!plan) return;
    await audit(db, { entityType: "pjp_plan", entityId: plan.id, action: "pjp_tomorrow_confirmed", actor, new: { date: dateIst } });
}

/**
 * Nightly, for the day that just ended: bind verified visits no stop points
 * at yet (the hook's safety net), then every stop still `planned` becomes
 * not_visited.
 */
export async function sweepNotVisited(dateIst: string): Promise<{ bound: number; off_plan: number; swept: number }> {
    const visits = rowsOf<{ visit_id: string; asm_id: string; dealer_lead_id: string | null; account_id: string | null; capture_id: string | null }>(
        await db.execute(sql`
            SELECT v.visit_id::text AS visit_id, v.asm_id, v.dealer_lead_id, to_jsonb(v) ->> 'account_id' AS account_id, to_jsonb(v) ->> 'capture_id' AS capture_id
              FROM lead_visits v
              JOIN users u ON u.id::text = v.asm_id AND u.role = 'asm'
             WHERE v.visit_status = 'visited' AND v.actual_visit_date = ${dateIst}::date
               AND (to_jsonb(v) ->> 'verified') = 'true'
               AND NOT EXISTS (SELECT 1 FROM pjp_plan_stops s WHERE s.visit_id = v.visit_id)
        `),
    );
    let bound = 0;
    let off_plan = 0;
    for (const v of visits) {
        try {
            const r = await db.transaction((tx) =>
                bindVisit(tx, { userId: v.asm_id, visitId: v.visit_id, captureId: v.capture_id, leadId: v.dealer_lead_id, accountId: v.account_id, dayIst: dateIst }),
            );
            if (r === "bound") bound++;
            if (r === "off_plan") off_plan++;
        } catch (e) {
            console.warn("[pjp] sweep bind failed", v.visit_id, e instanceof Error ? e.message : e);
        }
    }
    const stale = rowsOf<StopRow>(
        await db.execute(sql`
            SELECT ${STOP_COLS} FROM pjp_plan_stops s WHERE s.planned_date = ${dateIst}::date AND s.plan_status = 'planned'
        `),
    );
    const actor: Actor = { id: null, source: "auto" };
    for (const s of stale) {
        await db.transaction(async (tx) => {
            await tx.execute(sql`
                UPDATE pjp_plan_stops SET plan_status = 'not_visited', skip_reason = COALESCE(skip_reason, 'no reply'), completed_at = now(), edited_at = now(), source = 'auto'
                 WHERE id = ${s.id}::uuid AND plan_status = 'planned'
            `);
            await audit(tx, { entityType: "pjp_stop", entityId: s.id, action: "pjp_sweep", actor, old: { plan_status: "planned" }, new: { plan_status: "not_visited" } });
        });
    }
    return { bound, off_plan, swept: stale.length };
}

/** Saturday night: the week's active plans become completed, with their counts. */
export async function closeWeek(weekStart: string): Promise<number> {
    const plans = rowsOf<PlanRow>(
        await db.execute(sql`SELECT ${PLAN_COLS} FROM pjp_plans WHERE period_start = ${weekStart}::date AND status = 'active'`),
    );
    for (const p of plans) {
        const summary = summarizeWeek(await stopsOfPlan(db, p.id));
        await db.transaction(async (tx) => {
            await tx.execute(sql`UPDATE pjp_plans SET status = 'completed', closed_at = now(), summary_json = ${JSON.stringify(summary)}::jsonb, updated_at = now() WHERE id = ${p.id}::uuid AND status = 'active'`);
            await audit(tx, { entityType: "pjp_plan", entityId: p.id, action: "pjp_week_close", actor: { id: null, source: "auto" }, new: summary });
        });
    }
    return plans.length;
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

export async function history(entityType: "pjp_plan" | "pjp_stop", entityId: string, limit = 50): Promise<AuditRow[]> {
    return rowsOf<AuditRow>(
        await db.execute(sql`
            SELECT a.id, a.action, a.performed_by::text AS performed_by, u.name AS performed_by_name,
                   a.changes ->> 'source' AS source, a.old_data, a.new_data, a.created_at::text AS created_at
              FROM audit_logs a LEFT JOIN users u ON u.id = a.performed_by
             WHERE a.entity_type = ${entityType} AND a.entity_id = ${entityId}
             ORDER BY a.created_at DESC
             LIMIT ${limit}
        `),
    );
}

/** The plan's and its stops' history together (the web History drawer for a week). */
export async function weekHistory(planId: string, limit = 100): Promise<Array<AuditRow & { entity_type: string; entity_id: string; dealer_name: string | null }>> {
    return rowsOf<AuditRow & { entity_type: string; entity_id: string; dealer_name: string | null }>(
        await db.execute(sql`
            SELECT a.id, a.entity_type, a.entity_id, a.action, a.performed_by::text AS performed_by, u.name AS performed_by_name,
                   a.changes ->> 'source' AS source, a.old_data, a.new_data, a.created_at::text AS created_at,
                   COALESCE(s.dealer_name, a.new_data ->> 'dealer', a.old_data ->> 'dealer_name') AS dealer_name
              FROM audit_logs a
              LEFT JOIN users u ON u.id = a.performed_by
              LEFT JOIN pjp_plan_stops s ON a.entity_type = 'pjp_stop' AND s.id::text = a.entity_id
             WHERE (a.entity_type = 'pjp_plan' AND a.entity_id = ${planId})
                OR (a.entity_type = 'pjp_stop' AND a.entity_id IN (SELECT id::text FROM pjp_plan_stops WHERE plan_id = ${planId}::uuid)
                    OR (a.entity_type = 'pjp_stop' AND (a.old_data ->> 'plan_id') = ${planId}))
             ORDER BY a.created_at DESC
             LIMIT ${limit}
        `),
    );
}

export async function lastChange(stopId: string): Promise<AuditRow | null> {
    const r = await history("pjp_stop", stopId, 1);
    return r[0] ?? null;
}

// ---------------------------------------------------------------------------
// For the scheduled pushes
// ---------------------------------------------------------------------------

export type PushCandidate = { user_id: string; name: string; wa_phone: string };

/** Active ASMs with an active WhatsApp Assistant binding (the only number a push button can come back from). */
export async function pushCandidates(): Promise<PushCandidate[]> {
    return rowsOf<PushCandidate>(
        await db.execute(sql`
            SELECT u.id::text AS user_id, u.name, b.wa_phone
              FROM users u
              JOIN assistant_wa_bindings b ON b.user_id = u.id AND b.status = 'active' AND b.wa_phone IS NOT NULL
             WHERE u.role = 'asm' AND u.is_active IS NOT FALSE
             ORDER BY u.name
        `),
    );
}

/** Owners with an open plan for a week. */
export async function ownersWithPlan(weekStart: string): Promise<Set<string>> {
    const r = rowsOf<{ owner_user_id: string }>(
        await db.execute(sql`SELECT owner_user_id FROM pjp_plans WHERE period_start = ${weekStart}::date AND status IN ('draft', 'active')`),
    );
    return new Set(r.map((x) => x.owner_user_id));
}

/** Every ASM's stops on a date, with the day's Off flag. */
export async function plannedFor(dateIst: string): Promise<Map<string, { stops: StopRow[]; off: DayOff | null }>> {
    const plans = rowsOf<PlanRow>(
        await db.execute(sql`
            SELECT ${PLAN_COLS} FROM pjp_plans WHERE period_start = ${weekOf(dateIst).start}::date AND status IN ('draft', 'active')
        `),
    );
    const out = new Map<string, { stops: StopRow[]; off: DayOff | null }>();
    if (plans.length === 0) return out;
    const stops = rowsOf<StopRow & { owner_user_id: string }>(
        await db.execute(sql`
            SELECT ${STOP_COLS}, p.owner_user_id FROM pjp_plan_stops s JOIN pjp_plans p ON p.id = s.plan_id
             WHERE s.planned_date = ${dateIst}::date AND p.period_start = ${weekOf(dateIst).start}::date AND p.status IN ('draft', 'active')
             ORDER BY s.sequence, s.created_at
        `),
    );
    for (const p of plans) out.set(p.owner_user_id, { stops: [], off: p.days_off.find((o) => o.date === dateIst) ?? null });
    for (const s of stops) out.get(s.owner_user_id)?.stops.push(s);
    return out;
}

export { LOCK_MESSAGE };
