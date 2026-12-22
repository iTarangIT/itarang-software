/**
 * A Trontek sales executive as an iTarang "user" with no login (22 Dec 2026).
 *
 * Trontek is now a sales team inside iTarang's own flow: the Sales Head tags a
 * dealer's owner at dealer validation, and every credit report reads that owner
 * as a users.id (dealer_onboarding_applications.salesperson_user_id,
 * account_ownership.owner_user_id). So each executive has a users row.
 *
 * Its id IS the executive's partner_members.id, so either finds the other with
 * no extra column (E-410 keeps partner_members.user_id empty for executives).
 * The email is a placeholder that can never collide with a real login, and no
 * Supabase sign-in exists for it, so nobody can log in as an executive.
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { TRONTEK_EXECUTIVE_ROLE } from "@/lib/onboarding/salesperson";

export { TRONTEK_EXECUTIVE_ROLE };

type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export const executiveEmail = (executiveId: string) => `exec-${executiveId}@no-login.trontek.invalid`;

/** Create or refresh the executive's users row (name, active). Safe to call repeatedly. */
export async function syncExecutiveUser(ex: Executor, p: { executiveId: string; name: string; active: boolean }): Promise<void> {
  await ex
    .insert(users)
    .values({ id: p.executiveId, email: executiveEmail(p.executiveId), name: p.name, role: TRONTEK_EXECUTIVE_ROLE, is_active: p.active })
    .onConflictDoUpdate({
      target: users.id,
      set: { name: p.name, is_active: p.active, updated_at: new Date() },
      // Never touch a row that is not an executive's (a uuid clash is not expected, but a login must not be renamed).
      setWhere: sql`${users.role} = ${TRONTEK_EXECUTIVE_ROLE}`,
    });
}

export async function setExecutiveUserActive(ex: Executor, executiveId: string, active: boolean): Promise<void> {
  await ex
    .update(users)
    .set({ is_active: active, updated_at: new Date() })
    .where(sql`${users.id} = ${executiveId} AND ${users.role} = ${TRONTEK_EXECUTIVE_ROLE}`);
}

/** Delete it when the executive is deleted for good. Throws (23503) if something still points at it. */
export async function deleteExecutiveUser(ex: Executor, executiveId: string): Promise<void> {
  await ex.delete(users).where(sql`${users.id} = ${executiveId} AND ${users.role} = ${TRONTEK_EXECUTIVE_ROLE}`);
}

/** Is this users.id a Trontek executive? */
export async function isExecutiveUser(userId: string): Promise<boolean> {
  const [row] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId)).limit(1);
  return row?.role === TRONTEK_EXECUTIVE_ROLE;
}
