/**
 * E-411: a Trontek executive on WhatsApp. Their number is an E-214 operator (the
 * same menu iTarang's salespersons use) linked to their Trontek record. They have
 * no CRM login; the number is their sign-in.
 */
import { and, asc, eq, inArray, isNull, ne, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  dealerExtraNumbers,
  dealerOnboardingApplications,
  dealers,
  partnerApplications,
  partnerMembers,
  partnerOperators,
  partnerOrgs,
  users,
  whatsappOnboardingSessions,
  whatsappOperators,
} from "@/lib/db/schema";
import { closedDealerCodes, type PushTargetDealer } from "@/lib/leads/dealerByMobile";
import { resolveWhatsAppDealer } from "@/lib/whatsapp/dealer-identity";
import { resolveSalesperson } from "@/lib/whatsapp/salesperson-identity";
import { TRONTEK_DIRECT } from "./direct";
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
      .set({ is_active: true, deactivated_at: null, deactivated_by: null, display_name: m.name, updated_at: now })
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
        .values({ wa_phone: waPhone, display_name: m.name, created_by: p.by, notes: "Trontek" })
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

/** This executive's own approved dealers: the ones their customer KYC list shows. */
export async function executiveDealers(executiveId: string): Promise<PushTargetDealer[]> {
  return approvedDealers(eq(partnerApplications.executive_id, executiveId));
}

/**
 * Any approved dealer of the executive's company, by code or mobile ("Other
 * dealer"). Never an iTarang one. The file stays credited to that dealer's own
 * executive, so it goes to their manager.
 */
export async function companyDealers(executiveId: string, by: { code: string } | { mobile: string }): Promise<PushTargetDealer[]> {
  const digits = (column: SQLWrapper) => sql`right(regexp_replace(COALESCE(${column}, ''), '\\D', '', 'g'), 10)`;
  let match: SQL | undefined;
  if ("code" in by) match = eq(dealers.dealer_id, by.code);
  else {
    const ten = by.mobile.replace(/\D/g, "").slice(-10);
    if (ten.length !== 10) return [];
    // E-279 extra numbers; tolerate a database without the table.
    const extra = await db
      .select({ code: dealerExtraNumbers.dealer_code })
      .from(dealerExtraNumbers)
      .where(and(eq(dealerExtraNumbers.is_active, true), sql`${digits(dealerExtraNumbers.wa_phone)} = ${ten}`))
      .catch(() => [] as { code: string }[]);
    match = or(
      sql`${digits(dealers.owner_phone)} = ${ten}`,
      inArray(
        dealers.dealer_id,
        db
          .select({ code: users.dealer_id })
          .from(users)
          .where(and(eq(users.role, "dealer"), eq(users.is_active, true), sql`${digits(users.phone)} = ${ten}`)),
      ),
      extra.length ? inArray(dealers.dealer_id, extra.map((e) => e.code)) : undefined,
    );
  }
  return approvedDealers(
    and(
      match,
      ne(dealers.dealer_id, TRONTEK_DIRECT),
      inArray(
        partnerApplications.org_id,
        db.select({ id: partnerMembers.org_id }).from(partnerMembers).where(eq(partnerMembers.id, executiveId)),
      ),
    ),
  );
}

async function approvedDealers(where: SQL | undefined): Promise<PushTargetDealer[]> {
  const rows = await db
    .select({ dealerId: dealers.dealer_id, name: dealers.company_name, financeEnabled: dealers.finance_enabled })
    .from(partnerApplications)
    .innerJoin(dealers, eq(dealers.dealer_id, partnerApplications.account_id))
    .where(and(where, eq(dealers.onboarding_status, "active")))
    .orderBy(asc(dealers.company_name));
  const closed = await closedDealerCodes(rows.map((r) => r.dealerId ?? ""));
  return rows.flatMap((r) =>
    r.dealerId && !closed.has(r.dealerId)
      ? [{ dealerId: r.dealerId, name: r.name, financeEnabled: Boolean(r.financeEnabled) }]
      : [],
  );
}

/**
 * Is this dealer's WhatsApp number already in use with iTarang (an active dealer,
 * or an application sent in)? Their chat must then stay on the iTarang side.
 */
export async function numberIsWithItarang(waPhone: string, trontekDealerCode?: string): Promise<boolean> {
  const dealer = await resolveWhatsAppDealer(waPhone);
  if (dealer && dealer.dealerCode !== trontekDealerCode) return true;
  const [sent] = await db
    .select({ id: dealerOnboardingApplications.id })
    .from(whatsappOnboardingSessions)
    .innerJoin(dealerOnboardingApplications, eq(dealerOnboardingApplications.id, whatsappOnboardingSessions.application_id))
    .leftJoin(partnerApplications, eq(partnerApplications.application_id, dealerOnboardingApplications.id))
    .where(
      and(
        eq(whatsappOnboardingSessions.wa_phone, waPhone),
        ne(whatsappOnboardingSessions.session_kind, "operator_file"),
        ne(dealerOnboardingApplications.onboarding_status, "draft"),
        isNull(partnerApplications.application_id),
      ),
    )
    .limit(1);
  return !!sent;
}

/** Their dealer's CRM login, recorded as the uploader of a file started for that dealer. */
export async function dealerLoginId(dealerCode: string): Promise<string | null> {
  const [u] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.dealer_id, dealerCode), eq(users.role, "dealer"), eq(users.is_active, true)))
    .orderBy(asc(users.created_at))
    .limit(1);
  return u?.id ?? null;
}
