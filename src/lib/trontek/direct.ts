/**
 * Which Trontek sales executive a customer file is credited to (partner_leads,
 * E-412). Server only.
 *
 * 22 Dec 2026: every customer file a Trontek executive's WhatsApp number sends in
 * is credited to them, whichever dealer it is for (or iTarang House when skipped).
 * The file itself is iTarang's: the Sales Head and CEO review it. The credit only
 * decides which Trontek manager may view it, and counts for the executive.
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { partnerLeads, partnerMembers } from "@/lib/db/schema";
import { hasTrontekDirect, hasTrontekWhatsapp } from "./tables";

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

/**
 * 22 Dec 2026 — the WhatsApp numbers of the Trontek executive a customer file is
 * credited to, so a Sales Head request (co-borrower, documents) reaches them
 * even when the file has no lead_dealer_reviews row (sent with no dealer).
 * Their number is a whatsapp_operators row linked by user_id = executive id, or
 * by partner_operators. Empty when the file is not a Trontek executive's.
 */
export async function executiveWaPhonesForLead(leadId: string): Promise<{ name: string | null; phones: string[] }> {
  if (!(await hasTrontekDirect()) || !(await hasTrontekWhatsapp())) return { name: null, phones: [] };
  const rows = (await db.execute(sql`
    SELECT m.full_name AS name, wo.wa_phone AS phone
      FROM partner_leads pl
      JOIN partner_members m ON m.id = pl.executive_id AND m.is_active
      LEFT JOIN whatsapp_operators wo
        ON wo.is_active
       AND (wo.user_id = pl.executive_id
            OR wo.id IN (SELECT po.operator_id FROM partner_operators po WHERE po.member_id = pl.executive_id))
     WHERE pl.lead_id = ${leadId}`)) as unknown;
  const list = (Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] }).rows ?? [])) as Array<{ name: string | null; phone: string | null }>;
  return {
    name: list[0]?.name ?? null,
    phones: [...new Set(list.map((r) => r.phone).filter((p): p is string => !!p))],
  };
}
