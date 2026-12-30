import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";

import { db } from "@/lib/db";
import { kycVerifications } from "@/lib/db/schema";
import { requireKycReviewerForLead } from "@/lib/kyc/admin-workflow";
import { recordStaffKycStep } from "@/lib/kyc/kycEventLog";
import { sendPanLink } from "@/lib/kyc/pan-link";
import { panStamp } from "@/lib/kyc/pan-link-rules";
import { publicOrigin } from "@/lib/public-origin";

type Ctx = { params: Promise<{ leadId: string }> };
const fail = (message: string, status: number) => NextResponse.json({ success: false, error: { message } }, { status });

/** Send the co-borrower a DigiLocker link for the PAN alone. */
export async function POST(req: NextRequest, { params }: Ctx) {
  try {
    const { leadId } = await params;
    const appUser = await requireKycReviewerForLead(leadId);
    if (!appUser) return fail("Unauthorized", 403);
    const r = await sendPanLink(leadId, "co_borrower", publicOrigin({ req }));
    const ok = !("error" in r);
    // ID 201: the check, who ran it and its outcome in the file's KYC history.
    await recordStaffKycStep(leadId, appUser, "DigiLocker (PAN) request sent (co-borrower)", { result: ok ? { success: true } : { success: false, error: r.error } });
    return ok ? NextResponse.json({ success: true, data: r }) : fail(r.error, r.status);
  } catch (error) {
    console.error("[PAN link] Error:", error);
    return fail("The link could not be sent. Please try again.", 500);
  }
}

/** Has anything changed? The open PAN card asks while it waits. */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { leadId } = await params;
  if (!(await requireKycReviewerForLead(leadId))) return fail("Unauthorized", 403);
  const [row] = await db
    .select({ status: kycVerifications.status, request: kycVerifications.api_request })
    .from(kycVerifications)
    .where(and(eq(kycVerifications.lead_id, leadId), eq(kycVerifications.verification_type, "pan"), eq(kycVerifications.applicant, "co_borrower")))
    .orderBy(desc(kycVerifications.created_at))
    .limit(1);
  return NextResponse.json({ success: true, data: { stamp: panStamp(row?.status, row?.request) } });
}
