// E-410 — CRM logins for Trontek managers and management. Executives never get one.
//   POST  { memberId } → create the login; the temporary password is answered ONCE.
//   PATCH { memberId } → set a new temporary password, answered once.
//
// The role goes into app_metadata, which a signed-in user cannot edit
// (user_metadata they can). Supabase Auth is one pool shared by sandbox and
// production; the users row is written only to this server's database.
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { generateTemporaryPassword } from "@/lib/auth/generateTemporaryPassword";
import { hashPassword } from "@/lib/auth/hashPassword";
import { db } from "@/lib/db";
import { partnerMembers, users } from "@/lib/db/schema";
import { supabaseAdmin } from "@/lib/supabase/admin";
import type { TrontekRole } from "@/lib/trontek/accessRules";
import { TeamError, TRONTEK_ADMIN_ROLES, trontekOrgId } from "@/lib/trontek/team";

export const dynamic = "force-dynamic";

const schema = z.object({ memberId: z.string().uuid() });
const ROLE_OF: Record<string, TrontekRole | undefined> = {
  manager: "trontek_manager",
  management: "trontek_management",
};

async function readMember(req: Request, orgId: string) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  const [m] = parsed.success
    ? await db
        .select()
        .from(partnerMembers)
        .where(and(eq(partnerMembers.id, parsed.data.memberId), eq(partnerMembers.org_id, orgId)))
        .limit(1)
    : [];
  if (!m) throw new TeamError("That person is not in the Trontek team.", 404);
  return m;
}

export const POST = withErrorHandler(async (req: Request) => {
  const actor = await requireRole(TRONTEK_ADMIN_ROLES);
  const orgId = await trontekOrgId();
  const m = await readMember(req, orgId);
  const role = ROLE_OF[m.kind];
  if (!role) return errorResponse("Sales executives do not get a login.", 400);
  if (!m.is_active) return errorResponse("Switch this person on first.", 409);
  if (m.user_id) return errorResponse("This person already has a login.", 409);
  const email = m.email?.trim().toLowerCase();
  if (!email) return errorResponse("This person has no official email on record.", 400);

  const [taken] = await db.select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, email)).limit(1);
  if (taken) return errorResponse(`${email} already has a CRM login. Use a different email.`, 409);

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
    return errorResponse(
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
  console.log(`[trontek/logins] ${actor.id} created ${role} login ${userId}`);
  return successResponse({ email, temporaryPassword }, 201);
});

export const PATCH = withErrorHandler(async (req: Request) => {
  const actor = await requireRole(TRONTEK_ADMIN_ROLES);
  const orgId = await trontekOrgId();
  const m = await readMember(req, orgId);
  if (!m.user_id) return errorResponse("This person has no login yet.", 404);
  const [login] = await db
    .select({ email: users.email, role: users.role })
    .from(users)
    .where(eq(users.id, m.user_id))
    .limit(1);
  // Never reset a login that is no longer a Trontek one.
  if (!login || login.role !== ROLE_OF[m.kind]) return errorResponse("That login is not a Trontek login.", 409);

  const temporaryPassword = generateTemporaryPassword();
  const { error } = await supabaseAdmin.auth.admin.updateUserById(m.user_id, { password: temporaryPassword });
  if (error) return errorResponse(`Could not change the password: ${error.message}`, 500);
  await db
    .update(users)
    .set({ password_hash: await hashPassword(temporaryPassword), must_change_password: true, updated_at: new Date() })
    .where(eq(users.id, m.user_id));
  console.log(`[trontek/logins] ${actor.id} reset the password of ${m.user_id}`);
  return successResponse({ email: login.email, temporaryPassword });
});
