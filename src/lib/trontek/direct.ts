/**
 * E-412: customers a Trontek salesperson sends in with no dealer. They belong to
 * one "Trontek (Direct)" account, as iTarang's belong to its House, and
 * partner_leads says who sent each one. Server only.
 */
import { and, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { dealers, partnerApplications, partnerLeads, partnerMembers } from "@/lib/db/schema";
import type { PushTargetDealer } from "@/lib/leads/dealerByMobile";
import { hasTrontekDirect } from "./tables";

export const TRONTEK_DIRECT = "ACC-TRONTEK-HOUSE";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The Direct account, for an active salesperson. Null = not set up, so a dealer must be picked. */
export async function trontekDirectDealer(executiveId: string): Promise<PushTargetDealer | null> {
  if (!(await hasTrontekDirect())) return null;
  const [row] = await db
    .select({ financeEnabled: dealers.finance_enabled })
    .from(dealers)
    .innerJoin(partnerApplications, eq(partnerApplications.account_id, dealers.dealer_id))
    .innerJoin(partnerMembers, eq(partnerMembers.org_id, partnerApplications.org_id))
    .where(
      and(
        eq(dealers.dealer_id, TRONTEK_DIRECT),
        eq(dealers.onboarding_status, "active"),
        eq(partnerMembers.id, executiveId),
        eq(partnerMembers.kind, "executive"),
        eq(partnerMembers.is_active, true),
      ),
    )
    .limit(1);
  return row ? { dealerId: TRONTEK_DIRECT, name: "Trontek", financeEnabled: Boolean(row.financeEnabled) } : null;
}

/** Written with the lead, so a direct file is never without its salesperson. */
export async function creditDirectLead(tx: Tx, leadId: string, executiveId: string): Promise<void> {
  const [m] = await tx.select({ orgId: partnerMembers.org_id }).from(partnerMembers).where(eq(partnerMembers.id, executiveId));
  if (!m) throw new Error("Trontek salesperson not found");
  await tx.insert(partnerLeads).values({ lead_id: leadId, org_id: m.orgId, executive_id: executiveId });
}

/**
 * The salesperson a customer file is credited to, for a query over leads `tl`
 * joined to partner_applications `tpa`: whoever sent it, else the dealer's.
 */
export async function leadExecutive(): Promise<SQL> {
  return (await hasTrontekDirect())
    ? sql`COALESCE((SELECT tpl.executive_id FROM partner_leads tpl WHERE tpl.lead_id = tl.id), tpa.executive_id)`
    : sql`tpa.executive_id`;
}
