/** Has the customer's Aadhaar and PAN been verified? Rules: ./identity-rules.ts. */
import { and, desc, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { kycVerifications } from "@/lib/db/schema";
import { identityOf, type Identity } from "./identity-rules";

export async function identityOfLeads(leadIds: string[]): Promise<Map<string, Identity>> {
  if (!leadIds.length) return new Map();
  const rows = await db
    .select({ lead_id: kycVerifications.lead_id, type: kycVerifications.verification_type, status: kycVerifications.status, admin_action: kycVerifications.admin_action })
    .from(kycVerifications)
    .where(and(inArray(kycVerifications.lead_id, leadIds), inArray(kycVerifications.verification_type, ["aadhaar", "pan"]), sql`coalesce(${kycVerifications.applicant}, 'primary') = 'primary'`))
    .orderBy(desc(kycVerifications.updated_at));
  return new Map(leadIds.map((id) => [id, identityOf(rows.filter((r) => r.lead_id === id))]));
}

export async function identityOfLead(leadId: string): Promise<Identity> {
  return (await identityOfLeads([leadId])).get(leadId)!;
}
