/** Trontek team records: read, edit, and the master-data import. Server only. */
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { partnerDealerHints, partnerMemberManagers, partnerMembers, partnerOrgs, users } from "@/lib/db/schema";
import { nextCode } from "./codes";
import { employeeKey, type KnownMembers, type MasterData } from "./masterData";
import { setExecutiveUserActive, syncExecutiveUser } from "./executiveUser";
import { hasTrontekTables } from "./tables";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A refusal whose message may be shown as is. withErrorHandler honours `.status`. */
export class TeamError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/** iTarang roles that manage the Trontek team. */
export const TRONTEK_ADMIN_ROLES = ["admin", "sales_head", "ceo"];

/** The Trontek company id, or a plain refusal while the module is not set up. */
export async function trontekOrgId(): Promise<string> {
  const [org] = (await hasTrontekTables())
    ? await db.select({ id: partnerOrgs.id }).from(partnerOrgs).where(eq(partnerOrgs.slug, "trontek")).limit(1)
    : [];
  if (!org) throw new TeamError("The Trontek module is not set up on this environment yet (migration E-410).", 409);
  return org.id;
}

export async function listTeam(orgId: string) {
  const [members, links, hints] = await Promise.all([
    db
      .select({
        id: partnerMembers.id, kind: partnerMembers.kind, employeeId: partnerMembers.employee_id,
        name: partnerMembers.full_name, designation: partnerMembers.designation, email: partnerMembers.email,
        mobile: partnerMembers.mobile, territory: partnerMembers.territory, code: partnerMembers.code,
        isActive: partnerMembers.is_active, loginEmail: users.email,
      })
      .from(partnerMembers)
      // A manager's login is linked by user_id; an executive's is an ASM login on their own id.
      .leftJoin(
        users,
        sql`${users.id} = COALESCE(${partnerMembers.user_id}, CASE WHEN ${partnerMembers.kind} = 'executive' THEN ${partnerMembers.id} END)
            AND ${users.role} <> 'trontek_executive'`,
      )
      .where(eq(partnerMembers.org_id, orgId))
      .orderBy(asc(partnerMembers.full_name)),
    db
      .select({ executiveId: partnerMemberManagers.executive_id, managerId: partnerMemberManagers.manager_id })
      .from(partnerMemberManagers)
      .where(isNull(partnerMemberManagers.effective_to)),
    db.select({ n: sql<number>`count(*)::int` }).from(partnerDealerHints).where(eq(partnerDealerHints.org_id, orgId)),
  ]);
  const managerOf = new Map(links.map((l) => [l.executiveId, l.managerId]));
  return {
    members: members.map((m) => ({ ...m, managerId: managerOf.get(m.id) ?? null })),
    dealerHints: hints[0]?.n ?? 0,
  };
}

export async function knownMembers(orgId: string): Promise<KnownMembers> {
  const rows = await db
    .select({ id: partnerMembers.employee_id, kind: partnerMembers.kind, isActive: partnerMembers.is_active })
    .from(partnerMembers)
    .where(eq(partnerMembers.org_id, orgId));
  return new Map(rows.map((r) => [employeeKey(r.id), { kind: r.kind, isActive: r.isActive }]));
}

/** One team edit at a time: two at once could hand out the same code or strand an executive. */
export const lockTeam = (tx: Tx) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('trontek-team'))`);

/** Close the current manager row and open a new one. History is kept. No-op when unchanged. */
export async function setManager(tx: Tx, p: { executiveId: string; managerId: string; by: string; reason: string }) {
  const [open] = await tx
    .select({ id: partnerMemberManagers.id, managerId: partnerMemberManagers.manager_id })
    .from(partnerMemberManagers)
    .where(and(eq(partnerMemberManagers.executive_id, p.executiveId), isNull(partnerMemberManagers.effective_to)));
  if (open?.managerId === p.managerId) return;
  if (open) await tx.update(partnerMemberManagers).set({ effective_to: sql`now()` }).where(eq(partnerMemberManagers.id, open.id));
  await tx.insert(partnerMemberManagers).values({
    executive_id: p.executiveId, manager_id: p.managerId, changed_by: p.by, reason: p.reason,
  });
}

const takenCodes = async (tx: Tx) =>
  (await tx.select({ code: partnerMembers.code }).from(partnerMembers)).flatMap((r) => (r.code ? [r.code] : []));

export async function requireActiveManager(tx: Tx, orgId: string, managerId: string | null | undefined): Promise<string> {
  const [mgr] = managerId
    ? await tx
        .select({ id: partnerMembers.id })
        .from(partnerMembers)
        .where(
          and(
            eq(partnerMembers.id, managerId),
            eq(partnerMembers.org_id, orgId),
            eq(partnerMembers.kind, "manager"),
            eq(partnerMembers.is_active, true),
          ),
        )
        .limit(1)
    : [];
  if (!mgr) throw new TeamError("Pick an active manager.");
  return mgr.id;
}

export type NewMember = {
  kind: "management" | "manager" | "executive";
  employeeId: string;
  name: string;
  designation?: string | null;
  email?: string | null;
  mobile: string | null;
  territory?: string | null;
  managerId?: string | null;
};

export async function addMember(orgId: string, by: string, m: NewMember) {
  return db.transaction(async (tx) => {
    await lockTeam(tx);
    const [dup] = await tx
      .select({ active: partnerMembers.is_active })
      .from(partnerMembers)
      .where(and(eq(partnerMembers.org_id, orgId), sql`upper(${partnerMembers.employee_id}) = ${employeeKey(m.employeeId)}`))
      .limit(1);
    if (dup) {
      throw new TeamError(
        dup.active ? "This employee ID is already in the team." : "This employee ID belongs to someone who was deleted. Restore them instead.",
        409,
      );
    }
    const managerId = m.kind === "executive" ? await requireActiveManager(tx, orgId, m.managerId) : null;

    const [row] = await tx
      .insert(partnerMembers)
      .values({
        org_id: orgId, kind: m.kind, employee_id: m.employeeId, full_name: m.name, designation: m.designation || null,
        email: m.email || null, mobile: m.mobile, territory: m.territory || null, created_by: by,
        code: managerId ? nextCode(m.name, await takenCodes(tx)) : null,
      })
      .returning({ id: partnerMembers.id, code: partnerMembers.code });
    if (managerId) {
      await setManager(tx, { executiveId: row.id, managerId, by, reason: "Added" });
      await syncExecutiveUser(tx, { executiveId: row.id, name: m.name, active: true });
    }
    return row;
  });
}

/** Undo addMember for someone just added whose login could not be created. */
export async function dropNewMember(id: string) {
  await db.delete(partnerMembers).where(and(eq(partnerMembers.id, id), isNull(partnerMembers.user_id)));
}

export async function changeMember(
  orgId: string,
  by: string,
  p: { id: string; managerId?: string; active?: boolean; reason?: string },
) {
  await db.transaction(async (tx) => {
    await lockTeam(tx);
    const [m] = await tx
      .select({ id: partnerMembers.id, kind: partnerMembers.kind, userId: partnerMembers.user_id })
      .from(partnerMembers)
      .where(and(eq(partnerMembers.id, p.id), eq(partnerMembers.org_id, orgId)))
      .limit(1);
    if (!m) throw new TeamError("That person is not in the Trontek team.", 404);

    if (p.managerId !== undefined) {
      if (m.kind !== "executive") throw new TeamError("Only an executive reports to a manager.");
      const managerId = await requireActiveManager(tx, orgId, p.managerId);
      await setManager(tx, { executiveId: m.id, managerId, by, reason: p.reason || "Changed on the Trontek screen" });
    }
    if (p.active !== undefined) {
      if (!p.active && m.kind === "manager") {
        const [team] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(partnerMemberManagers)
          .innerJoin(partnerMembers, eq(partnerMembers.id, partnerMemberManagers.executive_id))
          .where(
            and(
              eq(partnerMemberManagers.manager_id, m.id),
              isNull(partnerMemberManagers.effective_to),
              eq(partnerMembers.is_active, true),
            ),
          );
        if (team.n > 0) throw new TeamError(`Move this manager's ${team.n} executive(s) to another manager first.`, 409);
      }
      await tx.update(partnerMembers).set({ is_active: p.active, updated_at: new Date() }).where(eq(partnerMembers.id, m.id));
      // The person's login follows, so a switched-off manager cannot sign in.
      if (m.userId) await tx.update(users).set({ is_active: p.active, updated_at: new Date() }).where(eq(users.id, m.userId));
      // An executive's own row (login-less, or their ASM login) follows too.
      if (m.kind === "executive") await setExecutiveUserActive(tx, m.id, p.active);
    }
  });
}

/** Save a checked file, all or nothing. People missing from the file are left alone. */
export async function importMaster(orgId: string, by: string, data: MasterData) {
  return db.transaction(async (tx) => {
    await lockTeam(tx);
    const existing = await tx
      .select({ id: partnerMembers.id, employeeId: partnerMembers.employee_id })
      .from(partnerMembers)
      .where(eq(partnerMembers.org_id, orgId));
    const idOf = new Map(existing.map((r) => [employeeKey(r.employeeId), r.id]));
    const codes = await takenCodes(tx);
    const count = { added: 0, updated: 0, dealers: data.dealers.length };

    const save = async (
      kind: "manager" | "executive",
      employeeId: string,
      name: string,
      fields: Partial<typeof partnerMembers.$inferInsert>,
    ) => {
      const id = idOf.get(employeeKey(employeeId));
      if (id) {
        await tx.update(partnerMembers).set({ ...fields, full_name: name, updated_at: new Date() }).where(eq(partnerMembers.id, id));
        count.updated++;
        return id;
      }
      const code = kind === "executive" ? nextCode(name, codes) : null;
      if (code) codes.push(code);
      const [row] = await tx
        .insert(partnerMembers)
        .values({ ...fields, org_id: orgId, kind, employee_id: employeeId, full_name: name, code, created_by: by })
        .returning({ id: partnerMembers.id });
      idOf.set(employeeKey(employeeId), row.id);
      count.added++;
      return row.id;
    };

    for (const { employee_id, full_name, ...f } of data.managers) await save("manager", employee_id, full_name, f);
    for (const { employee_id, full_name, manager_employee_id, ...f } of data.executives) {
      const executiveId = await save("executive", employee_id, full_name, f);
      await syncExecutiveUser(tx, { executiveId, name: full_name, active: true });
      const managerId = await requireActiveManager(tx, orgId, idOf.get(employeeKey(manager_employee_id)));
      await setManager(tx, { executiveId, managerId, by, reason: "Master-data upload" });
    }
    for (const { executive_employee_id, ...d } of data.dealers) {
      const row = { ...d, executive_id: idOf.get(employeeKey(executive_employee_id)) ?? null };
      await tx
        .insert(partnerDealerHints)
        .values({ ...row, org_id: orgId, created_by: by })
        .onConflictDoUpdate({
          target: [partnerDealerHints.org_id, partnerDealerHints.mobile],
          set: { ...row, updated_at: new Date() },
        });
    }
    return count;
  });
}
