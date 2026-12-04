/**
 * PJP tracking (5 Dec) — every change to a plan or a stop, searchable by date
 * range, ASM, dealer name, change type and channel, on the web and as a CSV.
 *
 * The rows are the same audit_logs rows the week's History drawer shows
 * (entity_type pjp_plan / pjp_stop); here they are read across weeks and, for
 * a manager, across ASMs. Scope comes from the Team pages' teamScopeFor: an
 * ASM sees their own plan (and their reports', if any), a Sales Manager their
 * team, Sales Head / Partner / CEO / Admin everyone. Filters + CSV: pjpTrackingRules.ts.
 */
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import type { TeamScope } from "@/lib/team/teamFilters";
import { TRACKING_PAGE_LIMIT, type TrackingFilters, type TrackingRow } from "./pjpTrackingRules";

export * from "./pjpTrackingRules";

const rowsOf = <T,>(r: unknown): T[] => (Array.isArray(r) ? r : ((r as { rows?: T[] })?.rows ?? [])) as T[];

export type TrackingPerson = { id: string; name: string };

const UUID_RE = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

const inList = (col: SQL, ids: readonly string[]) => (ids.length ? sql`${col} IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})` : sql`FALSE`);

/** A jsonb text that is an ISO day, as a date; anything else → NULL (never a cast error). */
const jsonDay = (expr: SQL) => sql`(CASE WHEN ${expr} ~ '^\\d{4}-\\d{2}-\\d{2}$' THEN (${expr})::date END)`;

/** The ASMs with a plan, inside the viewer's scope — the member picker. */
export async function trackingPeople(scope: TeamScope): Promise<TrackingPerson[]> {
    const scoped = scope.all ? sql`TRUE` : inList(sql`p.owner_user_id`, scope.ownerIds);
    return rowsOf<TrackingPerson>(
        await db.execute(sql`
            SELECT DISTINCT u.id::text AS id, COALESCE(NULLIF(u.name, ''), u.email) AS name
              FROM pjp_plans p JOIN users u ON u.id::text = p.owner_user_id
             WHERE ${scoped}
             ORDER BY 2
        `),
    );
}

/**
 * The matching changes, newest first. `truncated` says the limit cut the list.
 * Deleted stops (an open-day cancel removes the row) still show: the plan and
 * day come from the audit row's own snapshot.
 */
export async function listPjpHistory(scope: TeamScope, f: TrackingFilters, limit = TRACKING_PAGE_LIMIT): Promise<{ rows: TrackingRow[]; truncated: boolean }> {
    const planId = sql`COALESCE(s.plan_id,
                                CASE WHEN a.entity_type = 'pjp_plan' AND a.entity_id ~ ${UUID_RE} THEN a.entity_id::uuid END,
                                CASE WHEN (a.old_data ->> 'plan_id') ~ ${UUID_RE} THEN (a.old_data ->> 'plan_id')::uuid END)`;
    const plannedDay = sql`COALESCE(s.planned_date,
                                    ${jsonDay(sql`a.new_data ->> 'planned_date'`)},
                                    ${jsonDay(sql`a.old_data ->> 'planned_date'`)},
                                    ${jsonDay(sql`a.new_data ->> 'date'`)},
                                    (a.created_at AT TIME ZONE 'Asia/Kolkata')::date)`;
    const dealerName = sql`COALESCE(s.dealer_name, a.new_data ->> 'dealer', a.old_data ->> 'dealer_name')`;
    const conds: SQL[] = [sql`a.entity_type IN ('pjp_plan', 'pjp_stop')`];
    if (!scope.all) conds.push(inList(sql`p.owner_user_id`, scope.ownerIds));
    if (f.member) conds.push(sql`p.owner_user_id = ${f.member}`);
    if (f.dateBy === "changed") conds.push(sql`(a.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN ${f.from}::date AND ${f.to}::date`);
    else conds.push(sql`${plannedDay} BETWEEN ${f.from}::date AND ${f.to}::date`);
    if (f.q) conds.push(sql`${dealerName} ILIKE ${"%" + f.q.replace(/[%_\\]/g, (c) => `\\${c}`) + "%"}`);
    if (f.action) conds.push(sql`a.action = ${f.action}`);
    if (f.source) conds.push(sql`(a.changes ->> 'source') = ${f.source}`);
    const rows = rowsOf<TrackingRow>(
        await db.execute(sql`
            SELECT a.id, a.entity_type, a.entity_id, a.action, a.performed_by::text AS performed_by, u.name AS performed_by_name,
                   a.changes ->> 'source' AS source, a.old_data, a.new_data, a.created_at::text AS created_at,
                   ${plannedDay}::text AS planned_date, ${dealerName} AS dealer_name,
                   p.owner_user_id AS owner_id, COALESCE(NULLIF(ou.name, ''), ou.email) AS owner_name,
                   s.purpose, s.plan_status, s.account_id, s.dealer_lead_id
              FROM audit_logs a
              LEFT JOIN users u ON u.id = a.performed_by
              LEFT JOIN pjp_plan_stops s ON a.entity_type = 'pjp_stop' AND s.id::text = a.entity_id
              LEFT JOIN pjp_plans p ON p.id = ${planId}
              LEFT JOIN users ou ON ou.id::text = p.owner_user_id
             WHERE ${sql.join(conds, sql` AND `)}
             ORDER BY a.created_at DESC
             LIMIT ${limit + 1}
        `),
    );
    return { rows: rows.slice(0, limit), truncated: rows.length > limit };
}

