/** POST /api/admin/kyc/[leadId]/step3/resend-request { kind: "coborrower" | "docs" } — send the open request again on WhatsApp. */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { requireKycReviewerForLead } from "@/lib/kyc/admin-workflow";
import { ResendError, resendKycRequest } from "@/lib/kyc/request-resend";

const fail = (message: string, status: number) => NextResponse.json({ success: false, error: { message } }, { status });

export async function POST(req: NextRequest, { params }: { params: Promise<{ leadId: string }> }) {
  try {
    const { leadId } = await params;
    const appUser = await requireKycReviewerForLead(leadId);
    if (!appUser) return fail("Unauthorized", 403);
    const parsed = z.object({ kind: z.enum(["coborrower", "docs"]) }).safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail("Validation failed", 400);
    const data = await resendKycRequest(leadId, parsed.data.kind, { id: appUser.id, name: appUser.name, role: appUser.role });
    return NextResponse.json({ success: true, data });
  } catch (error) {
    if (error instanceof ResendError) return fail(error.message, error.status);
    console.error("[Admin Step3 Resend Request] Error:", error);
    return fail("Could not send the message again. Please try again.", 500);
  }
}
