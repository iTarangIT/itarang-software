/**
 * Which Trontek sales executive a customer file is credited to (partner_leads,
 * E-412). Server only.
 *
 * 22 Dec 2026: every customer file a Trontek executive's WhatsApp number sends in
 * is credited to them, whichever dealer it is for (or iTarang House when skipped).
 * The file itself is iTarang's: the Sales Head and CEO review it. The credit only
 * decides which Trontek manager may view it, and counts for the executive.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { partnerLeads, partnerMembers } from "@/lib/db/schema";
import { hasTrontekDirect } from "./tables";

/** The old "Trontek (Direct)" account (E-412). No new file goes there. */
export const TRONTEK_DIRECT = "ACC-TRONTEK-HOUSE";

/** Credit a customer file to an executive. The first credit stands; a second is ignored. */
export async function creditLeadToExecutive(leadId: string, executiveId: string): Promise<void> {
  if (!(await hasTrontekDirect())) return;
  const [m] = await db
    .select({ orgId: partnerMembers.org_id })
    .from(partnerMembers)
    .where(eq(partnerMembers.id, executiveId))
    .limit(1);
  if (!m) return;
  await db.insert(partnerLeads).values({ lead_id: leadId, org_id: m.orgId, executive_id: executiveId }).onConflictDoNothing();
}
