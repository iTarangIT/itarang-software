/** Edit, remove and restore one person in the Trontek team (the /trontek page). Server only. */
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  partnerAttributionHistory,
  partnerMemberManagers,
  partnerMembers,
  partnerOperators,
  users,
  whatsappOperators,
} from "@/lib/db/schema";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { deleteOperatorIn, OperatorError } from "@/lib/whatsapp/operator-admin";
import { deleteExecutiveUser, EXECUTIVE_LOGIN_ROLE, hasExecutiveLogin, setExecutiveUserActive, syncExecutiveUser } from "./executiveUser";
import { employeeKey } from "./masterData";
import { hasTrontekWhatsapp } from "./tables";
import { lockTeam, requireActiveManager, setManager, TeamError, type Tx } from "./team";
import { allowWhatsapp, checkWhatsappNumber, switchOff, whatsappNumbers } from "./whatsappTeam";

type Who = { orgId: string; id: string; by: string };

/** A manager or executive. Management people are set up by iTarang, so they are never found here. */
async function readPerson(tx: Tx, p: Who, active: boolean) {
  const [m] = await tx
    .select()
    .from(partnerMembers)
    .where(and(eq(partnerMembers.id, p.id), eq(partnerMembers.org_id, p.orgId), ne(partnerMembers.kind, "management")))
    .for("update");
  if (!m) throw new TeamError("That person is not in the Trontek team.", 404);
  if (m.is_active !== active) {
    throw new TeamError(active ? "This person was deleted. Restore them first." : "This person is already in the team.", 409);
  }
  return m;
}

const operatorsOf = (tx: Tx, memberId: string) =>
  tx.select({ id: partnerOperators.operator_id }).from(partnerOperators).where(eq(partnerOperators.member_id, memberId));

export async function editMember(
  p: Who & { name: string; employeeId: string; mobile: string; territory: string; email?: string; managerId?: string },
): Promise<void> {
  // Their WhatsApp access follows the mobile. Checked first, so a number that
  // can't be used changes nothing.
  const onWhatsapp = (await whatsappNumbers([p.id])).get(p.id);
  const newNumber = !!onWhatsapp && onWhatsapp !== p.mobile;
  if (newNumber) await checkWhatsappNumber(p.mobile, p.id);

  await db.transaction(async (tx) => {
    await lockTeam(tx);
    const m = await readPerson(tx, p, true);
    const [dup] = await tx
      .select({ id: partnerMembers.id })
      .from(partnerMembers)
      .where(
        and(
          eq(partnerMembers.org_id, p.orgId),
          ne(partnerMembers.id, m.id),
          sql`upper(${partnerMembers.employee_id}) = ${employeeKey(p.employeeId)}`,
        ),
      )
      .limit(1);
    if (dup) throw new TeamError("This employee ID is already used by someone else.", 409);

    const now = new Date();
    // 22 Dec 2026: an executive's email is optional; it is needed for their login.
    const email = p.email ?? m.email;
    await tx
      .update(partnerMembers)
      .set({ full_name: p.name, employee_id: p.employeeId, mobile: p.mobile, territory: p.territory || null, email, updated_at: now })
      .where(eq(partnerMembers.id, m.id));

    if (m.kind === "executive") {
      await syncExecutiveUser(tx, { executiveId: m.id, name: p.name, active: true });
      if (p.managerId) {
        const managerId = await requireActiveManager(tx, p.orgId, p.managerId);
        await setManager(tx, { executiveId: m.id, managerId, by: p.by, reason: "Changed on the Trontek team page" });
      }
      if (await hasTrontekWhatsapp()) {
        await tx
          .update(whatsappOperators)
          .set({ display_name: p.name, updated_at: now })
          .where(inArray(whatsappOperators.id, operatorsOf(tx, m.id)));
      }
      // Their sign-in (an ASM login on their own row) carries the same details.
      if (await hasExecutiveLogin(tx, m.id)) {
        await editLogin(tx, m.id, { name: p.name, mobile: p.mobile, email }, EXECUTIVE_LOGIN_ROLE);
      }
    } else if (m.user_id) {
      await editLogin(tx, m.user_id, { name: p.name, mobile: p.mobile, email });
    }
  });
  if (newNumber) await allowWhatsapp({ executiveId: p.id, mobile: p.mobile, by: p.by });
}

/** A manager's sign-in carries the same name, mobile and email. Last step: a refused email undoes the edit. */
async function editLogin(
  tx: Tx,
  userId: string,
  p: { name: string; mobile: string; email: string | null },
  role = "trontek_manager",
) {
  const [login] = await tx.select({ email: users.email, role: users.role }).from(users).where(eq(users.id, userId)).limit(1);
  // Never touch a login that is no longer a Trontek one.
  if (!login || login.role !== role) return;
  const email = p.email && p.email !== login.email.toLowerCase() ? p.email : null;
  if (email) {
    const [taken] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(sql`lower(${users.email})`, email), ne(users.id, userId)))
      .limit(1);
    if (taken) throw new TeamError(`${email} already has a CRM login. Use a different email.`, 409);
  }
  await tx
    .update(users)
    .set({ name: p.name, phone: p.mobile, ...(email ? { email } : {}), updated_at: new Date() })
    .where(eq(users.id, userId));
  if (!email) return;
  const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, { email, email_confirm: true });
  if (error) {
    const exists = /already/i.test(error.message);
    throw new TeamError(
      exists ? `${email} already has an iTarang sign-in. Use a different email.` : `Could not change the email: ${error.message}`,
      exists ? 409 : 500,
    );
  }
}

/**
 * Take someone out of the team. Their dealers, customers and past results stay,
 * so the person is switched off and kept (`deleted: false`) and can be restored.
 * An executive with nothing recorded against them is deleted for good.
 * A manager's team must go to another manager first.
 */
export async function removeMember(p: Who & { moveTeamTo?: string }): Promise<{ deleted: boolean }> {
  return db.transaction(async (tx) => {
    await lockTeam(tx);
    const m = await readPerson(tx, p, true);
    if (m.kind === "executive" && (await deleteUnused(tx, m.id))) return { deleted: true };

    if (m.kind === "manager") {
      const team = await tx
        .select({ id: partnerMembers.id, active: partnerMembers.is_active })
        .from(partnerMemberManagers)
        .innerJoin(partnerMembers, eq(partnerMembers.id, partnerMemberManagers.executive_id))
        .where(and(eq(partnerMemberManagers.manager_id, m.id), isNull(partnerMemberManagers.effective_to)));
      const count = team.filter((e) => e.active).length;
      if (count && !p.moveTeamTo) throw new TeamError(`Pick who takes over this manager's ${count} sales executive(s).`, 409);
      if (p.moveTeamTo) {
        if (p.moveTeamTo === m.id) throw new TeamError("Pick a different manager.");
        const managerId = await requireActiveManager(tx, p.orgId, p.moveTeamTo);
        for (const e of team) await setManager(tx, { executiveId: e.id, managerId, by: p.by, reason: `${m.full_name} was deleted` });
      }
    } else if (await hasTrontekWhatsapp()) {
      await switchOff(tx, m.id, p.by);
    }
    const now = new Date();
    await tx.update(partnerMembers).set({ is_active: false, updated_at: now }).where(eq(partnerMembers.id, m.id));
    if (m.kind === "executive") await setExecutiveUserActive(tx, m.id, false);
    if (m.user_id) await tx.update(users).set({ is_active: false, updated_at: now }).where(eq(users.id, m.user_id));
    console.log(`[trontek/team] ${p.by} removed ${m.kind} ${m.id}`);
    return { deleted: false };
  });
}

/** Delete an executive nothing points at. Answers false, changing nothing, when something does. */
async function deleteUnused(tx: Tx, id: string): Promise<boolean> {
  // Someone with a sign-in is switched off and kept, never deleted.
  if (await hasExecutiveLogin(tx, id)) return false;
  // The history has no foreign key, so it is looked up; the rest is refused by the database.
  const [tagged] = await tx
    .select({ id: partnerAttributionHistory.id })
    .from(partnerAttributionHistory)
    .where(or(eq(partnerAttributionHistory.from_executive_id, id), eq(partnerAttributionHistory.to_executive_id, id)))
    .limit(1);
  if (tagged) return false;
  try {
    await tx.transaction(async (sp) => {
      if (await hasTrontekWhatsapp()) {
        const numbers = await operatorsOf(sp, id);
        await sp.delete(partnerOperators).where(eq(partnerOperators.member_id, id));
        for (const n of numbers) await deleteOperatorIn(sp, n.id);
      }
      await sp.delete(partnerMemberManagers).where(eq(partnerMemberManagers.executive_id, id));
      await sp.delete(partnerMembers).where(eq(partnerMembers.id, id));
      // Their users row goes too, unless a dealer is credited to it (no foreign keys there).
      if (await creditedAnywhere(sp, id)) throw new OperatorError("credited");
      await deleteExecutiveUser(sp, id);
    });
    return true;
  } catch (err) {
    const code = (err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code;
    if (err instanceof OperatorError || code === "23503") return false;
    throw err;
  }
}

/** Is any dealer application or account credited to this executive (users.id = executive id)? */
async function creditedAnywhere(ex: Tx, id: string): Promise<boolean> {
  const rows = (await ex.execute(sql`
    SELECT 1 FROM dealer_onboarding_applications WHERE salesperson_user_id = ${id}
    UNION ALL SELECT 1 FROM account_ownership WHERE owner_user_id = ${id} OR onboarded_by_user_id = ${id}
    LIMIT 1`)) as unknown as unknown[];
  return rows.length > 0;
}

/** Put a removed person back. WhatsApp access stays off until it is switched on again. */
export async function restoreMember(p: Who): Promise<void> {
  await db.transaction(async (tx) => {
    await lockTeam(tx);
    const m = await readPerson(tx, p, false);
    if (m.kind === "executive") {
      const [link] = await tx
        .select({ name: partnerMembers.full_name, active: partnerMembers.is_active })
        .from(partnerMemberManagers)
        .innerJoin(partnerMembers, eq(partnerMembers.id, partnerMemberManagers.manager_id))
        .where(and(eq(partnerMemberManagers.executive_id, m.id), isNull(partnerMemberManagers.effective_to)))
        .limit(1);
      if (link && !link.active) throw new TeamError(`Restore their manager, ${link.name}, first.`, 409);
    }
    const now = new Date();
    await tx.update(partnerMembers).set({ is_active: true, updated_at: now }).where(eq(partnerMembers.id, m.id));
    if (m.kind === "executive") await setExecutiveUserActive(tx, m.id, true);
    if (m.user_id) await tx.update(users).set({ is_active: true, updated_at: now }).where(eq(users.id, m.user_id));
  });
}
