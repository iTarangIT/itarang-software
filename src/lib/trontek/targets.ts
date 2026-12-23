/**
 * Targets for Trontek sales executives: who may touch whose. Server only.
 * The workflow itself is src/lib/targets/service.ts; see targetRules.ts.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { partnerMemberManagers, partnerMembers, partnerOrgs, users } from "@/lib/db/schema";
import { EXECUTIVE_LOGIN_ROLE } from "./executiveUser";
import { trontekScopeFor } from "./scope";
import { hasTrontekTables } from "./tables";
import { allCovered, targetSeat, type TargetSeat } from "./targetRules";
import { TeamError } from "./team";

export type TargetPerson = { user_id: string; name: string | null; role: string | null };

export type TrontekTargetAccess = {
  /** The service's actor: the caller's own id, in their seat. */
  actor: { id: string; role: TargetSeat };
  /** Executives in the caller's scope, switched off or not (their past targets still show). */
  executiveIds: Set<string>;
  /** Of those, the active ones with a login: only they can see and accept a target. */
  people: TargetPerson[];
  /** Active executives with no login yet, by name. */
  withoutLogin: string[];
};

/** Always from the signed-in user, never from the request. */
export async function trontekTargetAccess(user: { id: string; role: string | null }): Promise<TrontekTargetAccess> {
  const seat = targetSeat(user.role);
  const scope = seat ? await trontekScopeFor(user) : null;
  if (!seat || !scope || !(await hasTrontekTables())) {
    throw new TeamError("Your login is not linked to a Trontek team yet. Please ask iTarang to check it.", 403);
  }
  const rows =
    scope.kind === "team" && !scope.executiveIds.length
      ? []
      : await db
          .select({
            id: partnerMembers.id, name: partnerMembers.full_name, memberActive: partnerMembers.is_active,
            role: users.role, userActive: users.is_active,
          })
          .from(partnerMembers)
          .innerJoin(partnerOrgs, and(eq(partnerOrgs.id, partnerMembers.org_id), eq(partnerOrgs.slug, "trontek")))
          // An executive's users row has the same id as their Trontek record.
          .leftJoin(users, sql`${users.id}::text = ${partnerMembers.id}::text`)
          .where(
            and(
              eq(partnerMembers.kind, "executive"),
              scope.kind === "team" ? inArray(partnerMembers.id, scope.executiveIds) : undefined,
            ),
          )
          .orderBy(partnerMembers.full_name);
  const active = rows.filter((r) => r.memberActive);
  const canSignIn = (r: (typeof rows)[number]) => r.role === EXECUTIVE_LOGIN_ROLE && r.userActive === true;
  return {
    actor: { id: user.id, role: seat },
    executiveIds: new Set(rows.map((r) => r.id)),
    people: active.filter(canSignIn).map((r) => ({ user_id: r.id, name: r.name, role: r.role })),
    withoutLogin: active.filter((r) => !canSignIn(r)).map((r) => r.name),
  };
}

const NOT_YOURS = "That target is not in your team.";

/** Refuses the whole call when any target belongs to someone outside the caller's scope. Answers the owners. */
export async function requireTargetsInScope(access: TrontekTargetAccess, ids: string[]): Promise<string[]> {
  const list = [...new Set(ids)];
  if (!list.length) return [];
  const owners = await targetOwners(list);
  if (!allCovered(owners, list, access.executiveIds)) throw new TeamError(NOT_YOURS, 404);
  return [...new Set(owners.values())];
}

async function targetOwners(list: string[]): Promise<Map<string, string>> {
  const rows = (await db.execute(sql`
    SELECT id::text AS id, user_id FROM sales_targets
     WHERE id IN (${sql.join(list.map((i) => sql`${i}::uuid`), sql`, `)})`)) as unknown as Array<{ id: string; user_id: string }>;
  return new Map(rows.map((r) => [r.id, r.user_id]));
}

/** Only the executive's own manager can send a target on, so one must exist before management sends it. */
export async function requireManagers(access: TrontekTargetAccess, executiveIds: string[]): Promise<void> {
  const contacts = await trontekTargetContacts(executiveIds);
  const without = executiveIds.filter((id) => !contacts.get(id)?.managerUserId);
  if (!without.length) return;
  const names = access.people.filter((p) => without.includes(p.user_id)).map((p) => p.name ?? "a sales executive");
  throw new TeamError(
    `No sales manager with an active login for ${names.join(", ") || "this sales executive"}, so nobody could send the targets on. Set their manager on My team first.`,
    409,
  );
}

/** What management last sent for each target, before any change by the manager. */
export async function managementNumbers(ids: string[]): Promise<Record<string, number>> {
  if (!ids.length) return {};
  const rows = (await db.execute(sql`
    SELECT DISTINCT ON (target_id) target_id::text AS id, ceo_target::float8 AS n
      FROM sales_target_versions
     WHERE event = 'posted' AND ceo_target IS NOT NULL
       AND target_id IN (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})
     ORDER BY target_id, changed_at DESC`)) as unknown as Array<{ id: string; n: number }>;
  return Object.fromEntries(rows.map((r) => [r.id, Number(r.n)]));
}

/** Every Trontek executive's user id: their targets are kept out of iTarang's own register. */
export async function trontekExecutiveIds(): Promise<Set<string>> {
  if (!(await hasTrontekTables())) return new Set();
  const rows = await db.select({ id: partnerMembers.id }).from(partnerMembers).where(eq(partnerMembers.kind, "executive"));
  return new Set(rows.map((r) => r.id));
}

/** Do any of these targets, or this person, belong to Trontek? */
export async function touchesTrontek(ids: string[], userId: string | null): Promise<boolean> {
  const executives = await trontekExecutiveIds();
  if (!executives.size) return false;
  if (userId !== null && executives.has(userId)) return true;
  if (!ids.length) return false;
  return [...(await targetOwners(ids)).values()].some((o) => executives.has(o));
}

/** Adding a target: only an active executive in scope who can sign in to accept it. */
export function requirePersonInScope(access: TrontekTargetAccess, userId: string): void {
  if (access.people.some((p) => p.user_id === userId)) return;
  throw new TeamError(
    access.executiveIds.has(userId)
      ? "This sales executive has no active login, so they could not see the target. Create their login on My team first."
      : "That person is not in your team.",
    access.executiveIds.has(userId) ? 409 : 404,
  );
}

/**
 * The login of each Trontek executive's current manager, by executive id. People who
 * are not Trontek executives are not in the answer; managerUserId is null when the
 * executive has no manager with an active login.
 */
export async function trontekTargetContacts(userIds: string[]): Promise<Map<string, { managerUserId: string | null }>> {
  const ids = [...new Set(userIds)];
  if (!ids.length || !(await hasTrontekTables())) return new Map();
  const rows = (await db.execute(sql`
    SELECT e.id::text AS id,
           (SELECT u.id::text
              FROM ${partnerMemberManagers} mm
              JOIN ${partnerMembers} m ON m.id = mm.manager_id AND m.is_active
              JOIN ${users} u ON u.id::text = m.user_id::text AND u.is_active
             WHERE mm.executive_id = e.id AND mm.effective_to IS NULL
             LIMIT 1) AS manager_user_id
      FROM ${partnerMembers} e
     WHERE e.kind = 'executive' AND e.id::text IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`)) as unknown as Array<{
    id: string;
    manager_user_id: string | null;
  }>;
  return new Map(rows.map((r) => [r.id, { managerUserId: r.manager_user_id }]));
}
