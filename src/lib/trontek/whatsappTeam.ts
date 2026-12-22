/**
 * E-411: a Trontek executive on WhatsApp. Their number is an E-214 operator (the
 * same menu iTarang's salespersons use) linked to their Trontek record. They have
 * no CRM login; the number is their sign-in.
 *
 * 22 Dec 2026: the number's whatsapp_operators.user_id is the executive's login-less
 * users row (executiveUser.ts), so it gets iTarang's salesperson menu unchanged:
 * their own dealers are the accounts the Sales Head made them owner of.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { partnerMembers, partnerOperators, partnerOrgs, whatsappOperators } from "@/lib/db/schema";
import { resolveWhatsAppDealer } from "@/lib/whatsapp/dealer-identity";
import { resolveSalesperson } from "@/lib/whatsapp/salesperson-identity";
import { hasTrontekWhatsapp } from "./tables";
import { TeamError } from "./team";

export type TrontekOperator = { executiveId: string; code: string; active: boolean };

/** The Trontek executive behind an operator number; null = an iTarang operator. */
export async function trontekOperator(operatorId: string): Promise<TrontekOperator | null> {
  if (!(await hasTrontekWhatsapp())) return null;
  const [row] = await db
    .select({
      executiveId: partnerMembers.id,
      code: partnerMembers.code,
      memberActive: partnerMembers.is_active,
      orgActive: partnerOrgs.is_active,
    })
    .from(partnerOperators)
    .innerJoin(partnerMembers, eq(partnerMembers.id, partnerOperators.member_id))
    .innerJoin(partnerOrgs, eq(partnerOrgs.id, partnerMembers.org_id))
    .where(eq(partnerOperators.operator_id, operatorId))
    .limit(1);
  if (!row) return null;
  return { executiveId: row.executiveId, code: row.code ?? "", active: row.memberActive && row.orgActive && !!row.code };
}

/** Executive id -> their switched-on WhatsApp number. */
export async function whatsappNumbers(executiveIds: string[]): Promise<Map<string, string>> {
  if (!executiveIds.length || !(await hasTrontekWhatsapp())) return new Map();
  const rows = await db
    .select({ id: partnerOperators.member_id, phone: whatsappOperators.wa_phone })
    .from(partnerOperators)
    .innerJoin(whatsappOperators, eq(whatsappOperators.id, partnerOperators.operator_id))
    .where(and(inArray(partnerOperators.member_id, executiveIds), eq(whatsappOperators.is_active, true)));
  return new Map(rows.map((r) => [r.id, r.phone.slice(-10)]));
}

/** Refuses a number that already means someone else on WhatsApp. Returns the stored form. */
export async function checkWhatsappNumber(mobile: string, executiveId: string | null): Promise<string> {
  if (!(await hasTrontekWhatsapp())) {
    throw new TeamError("WhatsApp access is not set up on this environment yet (migration E-411).", 409);
  }
  const waPhone = `91${mobile}`;
  const [taken] = await db
    .select({ memberId: partnerOperators.member_id })
    .from(whatsappOperators)
    .leftJoin(partnerOperators, eq(partnerOperators.operator_id, whatsappOperators.id))
    .where(eq(whatsappOperators.wa_phone, waPhone))
    .limit(1);
  if (taken && (!executiveId || taken.memberId !== executiveId)) {
    throw new TeamError("This WhatsApp number is already used by another salesperson.", 409);
  }
  // These numbers already open a dealer's own menu, which this would replace.
  if ((await resolveWhatsAppDealer(waPhone)) || (await resolveSalesperson(waPhone))) {
    throw new TeamError("This WhatsApp number already belongs to a dealer. Use the salesperson's own number.", 409);
  }
  return waPhone;
}

/** Switch WhatsApp access on for this number. An earlier number of theirs stops working. */
export async function allowWhatsapp(p: { executiveId: string; mobile: string; by: string }): Promise<void> {
  const waPhone = await checkWhatsappNumber(p.mobile, p.executiveId);
  await db.transaction(async (tx) => {
    const [m] = await tx
      .select({ name: partnerMembers.full_name, kind: partnerMembers.kind, active: partnerMembers.is_active })
      .from(partnerMembers)
      .where(eq(partnerMembers.id, p.executiveId))
      .for("update");
    if (!m || m.kind !== "executive" || !m.active) throw new TeamError("Pick an active sales executive.", 404);
    await switchOff(tx, p.executiveId, p.by);
    const now = new Date();
    const [mine] = await tx
      .update(whatsappOperators)
      .set({ is_active: true, deactivated_at: null, deactivated_by: null, display_name: m.name, user_id: p.executiveId, updated_at: now })
      .where(
        and(
          eq(whatsappOperators.wa_phone, waPhone),
          inArray(
            whatsappOperators.id,
            tx.select({ id: partnerOperators.operator_id }).from(partnerOperators).where(eq(partnerOperators.member_id, p.executiveId)),
          ),
        ),
      )
      .returning({ id: whatsappOperators.id });
    if (!mine) {
      const [added] = await tx
        .insert(whatsappOperators)
        // user_id: the executive's login-less users row (executiveUser.ts), so the number works
        // like an iTarang salesperson's: their own dealers are the ones they own.
        .values({ wa_phone: waPhone, display_name: m.name, user_id: p.executiveId, created_by: p.by, notes: "Trontek" })
        .onConflictDoNothing()
        .returning({ id: whatsappOperators.id });
      if (!added) throw new TeamError("This WhatsApp number is already used by another salesperson.", 409);
      await tx.insert(partnerOperators).values({ operator_id: added.id, member_id: p.executiveId, added_by: p.by });
    }
    await tx.update(partnerMembers).set({ mobile: p.mobile, updated_at: now }).where(eq(partnerMembers.id, p.executiveId));
  });
}

type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function switchOff(ex: Executor, executiveId: string, by: string): Promise<void> {
  await ex
    .update(whatsappOperators)
    .set({ is_active: false, deactivated_at: new Date(), deactivated_by: by, updated_at: new Date() })
    .where(
      and(
        eq(whatsappOperators.is_active, true),
        inArray(
          whatsappOperators.id,
          ex.select({ id: partnerOperators.operator_id }).from(partnerOperators).where(eq(partnerOperators.member_id, executiveId)),
        ),
      ),
    );
}

/** Switch WhatsApp access off. The number then gets the ordinary greeting. */
export async function stopWhatsapp(executiveId: string, by: string): Promise<void> {
  if (await hasTrontekWhatsapp()) await switchOff(db, executiveId, by);
}

