/**
 * Trontek has its own lenders (partner_lenders). Neither company's dealers may
 * be offered the other's, and a Trontek file never falls back to iTarang's.
 */
import { eq, inArray, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { db } from "@/lib/db";
import { dealers, partnerApplications, partnerLenders } from "@/lib/db/schema";
import { isTrontekAccount } from "./applications";
import { hasTrontekTables } from "./tables";

export const NO_TRONTEK_LENDER = "Trontek lenders are being set up. This file cannot go to a lender yet.";

/** Keeps only the lenders this dealer (dealers.id) may use. Undefined = no partner module, no filter. */
export async function lendersForDealer(dealerInternalId: number, nbfcId: SQLWrapper): Promise<SQL | undefined> {
  if (!(await hasTrontekTables())) return undefined;
  const [tag] = await db
    .select({ orgId: partnerApplications.org_id })
    .from(dealers)
    .innerJoin(partnerApplications, eq(partnerApplications.account_id, dealers.dealer_id))
    .where(eq(dealers.id, dealerInternalId))
    .limit(1);
  return tag
    ? sql`${nbfcId} IN (SELECT nbfc_id FROM partner_lenders WHERE org_id = ${tag.orgId}::uuid)`
    : sql`${nbfcId} NOT IN (SELECT nbfc_id FROM partner_lenders)`;
}

/** The last check before a file is sent out, whatever the page or chat asked for. */
export async function assertLendersAllowed(p: { dealerCode: string | null; nbfcIds: number[]; outsideLender: boolean }) {
  if (!(await hasTrontekTables())) return;
  const trontek = !!p.dealerCode && (await isTrontekAccount(p.dealerCode));
  const theirs = p.nbfcIds.length
    ? await db.select({ id: partnerLenders.nbfc_id }).from(partnerLenders).where(inArray(partnerLenders.nbfc_id, p.nbfcIds))
    : [];
  if (trontek && (p.outsideLender || theirs.length !== new Set(p.nbfcIds).size)) throw new Error(NO_TRONTEK_LENDER);
  if (!trontek && theirs.length) throw new Error("This lender is not available for this dealer.");
}
