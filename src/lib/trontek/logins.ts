/**
 * CRM logins for Trontek managers and management (E-410).
 *
 * 22 Dec 2026: a sales executive may get one too: an ASM login (the ASM
 * dashboard and screens), made on the executive's existing users row and with
 * the SAME id, so every dealer and file already credited to them stays theirs.
 * Their Trontek record (partner_members) still marks them as Trontek.
 * A temporary password is answered ONCE and must be changed at first sign-in.
 *
 * The role goes into app_metadata, which a signed-in user cannot edit
 * (user_metadata they can). Supabase Auth is one pool shared by sandbox and
 * production; the users row is written only to this server's database.
 */
import { and, eq, isNull, ne, sql } from "drizzle-orm";

import { generateTemporaryPassword } from "@/lib/auth/generateTemporaryPassword";
import { hashPassword } from "@/lib/auth/hashPassword";
import { db } from "@/lib/db";
import { partnerMembers, users } from "@/lib/db/schema";
import { supabaseAdmin } from "@/lib/supabase/admin";
import type { TrontekRole } from "./accessRules";
import { EXECUTIVE_LOGIN_ROLE, hasExecutiveLogin, syncExecutiveUser, TRONTEK_EXECUTIVE_ROLE } from "./executiveUser";
import { TeamError } from "./team";

const ROLE_OF: Record<string, TrontekRole | undefined> = {
  manager: "trontek_manager",
  management: "trontek_management",
};

export type NewLogin = { email: string; temporaryPassword: string };
/**
 * `managersOnly`: only a sales manager (adding a manager). `kinds`: who may be
 * handled. `teamExecutiveIds`: a Trontek manager, only these executives.
 */
type Target = {
  orgId: string;
  memberId: string;
  by: string;
  managersOnly?: boolean;
  kinds?: Array<"manager" | "executive" | "management">;
  teamExecutiveIds?: string[];
};

async function readMember(p: Target) {
  const [m] = await db
    .select()
    .from(partnerMembers)
    .where(and(eq(partnerMembers.id, p.memberId), eq(partnerMembers.org_id, p.orgId)))
    .limit(1);
  if (!m || (p.managersOnly && m.kind !== "manager")) {
    throw new TeamError(p.managersOnly ? "That person is not a Trontek sales manager." : "That person is not in the Trontek team.", 404);
  }
  if (p.kinds && !p.kinds.includes(m.kind as "manager")) throw new TeamError("That person is not a Trontek sales manager or executive.", 404);
  if (p.teamExecutiveIds && (m.kind !== "executive" || !p.teamExecutiveIds.includes(m.id))) {
    throw new TeamError("That person is not in your team.", 404);
  }
  return m;
}

export async function createTrontekLogin(p: Target): Promise<NewLogin> {
  const m = await readMember(p);
  if (m.kind === "executive") return createExecutiveLogin(m, p.by);
  const role = ROLE_OF[m.kind];
  if (!role) throw new TeamError("This person cannot get a login.");
  if (!m.is_active) throw new TeamError("Switch this person on first.", 409);
  if (m.user_id) throw new TeamError("This person already has a login.", 409);
  const email = m.email?.trim().toLowerCase();
  if (!email) throw new TeamError("This person has no official email on record.");

  const [taken] = await db.select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, email)).limit(1);
  if (taken) throw new TeamError(`${email} already has a CRM login. Use a different email.`, 409);

  const temporaryPassword = generateTemporaryPassword();
  const password_hash = await hashPassword(temporaryPassword);
  const { data: created, error } = await supabaseAdmin.auth.admin.createUser({
    email,
    password: temporaryPassword,
    email_confirm: true,
    app_metadata: { role },
  });
  if (error || !created?.user) {
    const exists = /already/i.test(error?.message ?? "");
    throw new TeamError(
      exists
        ? `${email} already has an iTarang sign-in. Use a different email.`
        : `Could not create the login: ${error?.message ?? "unknown error"}`,
      exists ? 409 : 500,
    );
  }

  const userId = created.user.id;
  try {
    await db.transaction(async (tx) => {
      await tx.insert(users).values({
        id: userId, email, name: m.full_name, role, phone: m.mobile, password_hash, must_change_password: true, is_active: true,
      });
      const linked = await tx
        .update(partnerMembers)
        .set({ user_id: userId, updated_at: new Date() })
        .where(and(eq(partnerMembers.id, m.id), isNull(partnerMembers.user_id), eq(partnerMembers.is_active, true)))
        .returning({ id: partnerMembers.id });
      if (!linked.length) throw new TeamError("This person was changed by someone else just now. Refresh and try again.", 409);
    });
  } catch (err) {
    // Do not leave a sign-in behind with no users row.
    await supabaseAdmin.auth.admin.deleteUser(userId).catch(() => undefined);
    throw err;
  }
  console.log(`[trontek/logins] ${p.by} created ${role} login ${userId}`);
  return { email, temporaryPassword };
}

type Member = typeof partnerMembers.$inferSelect;

/** An executive's ASM login, on their existing users row (same id). */
async function createExecutiveLogin(m: Member, by: string): Promise<NewLogin> {
  if (!m.is_active) throw new TeamError("Switch this person on first.", 409);
  if (await hasExecutiveLogin(db, m.id)) throw new TeamError("This person already has a login.", 409);
  const email = m.email?.trim().toLowerCase();
  if (!email) throw new TeamError("Add this person's email first (Edit). It becomes their login ID.");
  const [taken] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(sql`lower(${users.email})`, email), ne(users.id, m.id)))
    .limit(1);
  if (taken) throw new TeamError(`${email} already has a CRM login. Use a different email.`, 409);

  // Their users row first (login-less until now), so the sign-in's id is free to match it.
  await syncExecutiveUser(db, { executiveId: m.id, name: m.full_name, active: true });
  const temporaryPassword = generateTemporaryPassword();
  const password_hash = await hashPassword(temporaryPassword);
  const { data: created, error } = await supabaseAdmin.auth.admin.createUser({
    id: m.id,
    email,
    password: temporaryPassword,
    email_confirm: true,
    app_metadata: { role: EXECUTIVE_LOGIN_ROLE },
  });
  if (error || !created?.user) {
    const exists = /already/i.test(error?.message ?? "");
    throw new TeamError(
      exists ? `${email} already has an iTarang sign-in. Use a different email.` : `Could not create the login: ${error?.message ?? "unknown error"}`,
      exists ? 409 : 500,
    );
  }
  try {
    const done = await db
      .update(users)
      .set({
        email, role: EXECUTIVE_LOGIN_ROLE, name: m.full_name, phone: m.mobile, password_hash,
        must_change_password: true, is_active: true, updated_at: new Date(),
      })
      .where(and(eq(users.id, m.id), eq(users.role, TRONTEK_EXECUTIVE_ROLE)))
      .returning({ id: users.id });
    if (!done.length) throw new TeamError("This person was changed by someone else just now. Refresh and try again.", 409);
  } catch (err) {
    // Do not leave a sign-in behind with no login row.
    await supabaseAdmin.auth.admin.deleteUser(m.id).catch(() => undefined);
    throw err;
  }
  console.log(`[trontek/logins] ${by} created an executive (ASM) login for ${m.id}`);
  return { email, temporaryPassword };
}

export async function resetTrontekLogin(p: Target): Promise<NewLogin> {
  const m = await readMember(p);
  if (m.kind === "executive") return resetExecutiveLogin(m, p.by);
  if (!m.user_id) throw new TeamError("This person has no login yet.", 404);
  const [login] = await db
    .select({ email: users.email, role: users.role })
    .from(users)
    .where(eq(users.id, m.user_id))
    .limit(1);
  // Never reset a login that is no longer a Trontek one.
  if (!login || login.role !== ROLE_OF[m.kind]) throw new TeamError("That login is not a Trontek login.", 409);

  const temporaryPassword = generateTemporaryPassword();
  const { error } = await supabaseAdmin.auth.admin.updateUserById(m.user_id, { password: temporaryPassword });
  if (error) throw new TeamError(`Could not change the password: ${error.message}`, 500);
  await db
    .update(users)
    .set({ password_hash: await hashPassword(temporaryPassword), must_change_password: true, updated_at: new Date() })
    .where(eq(users.id, m.user_id));
  console.log(`[trontek/logins] ${p.by} reset the password of ${m.user_id}`);
  return { email: login.email, temporaryPassword };
}

async function resetExecutiveLogin(m: Member, by: string): Promise<NewLogin> {
  const [login] = await db
    .select({ email: users.email })
    .from(users)
    .where(and(eq(users.id, m.id), eq(users.role, EXECUTIVE_LOGIN_ROLE)))
    .limit(1);
  if (!login) throw new TeamError("This person has no login yet.", 404);
  const temporaryPassword = generateTemporaryPassword();
  const { error } = await supabaseAdmin.auth.admin.updateUserById(m.id, { password: temporaryPassword });
  if (error) throw new TeamError(`Could not change the password: ${error.message}`, 500);
  await db
    .update(users)
    .set({ password_hash: await hashPassword(temporaryPassword), must_change_password: true, updated_at: new Date() })
    .where(eq(users.id, m.id));
  console.log(`[trontek/logins] ${by} reset the password of executive ${m.id}`);
  return { email: login.email, temporaryPassword };
}
