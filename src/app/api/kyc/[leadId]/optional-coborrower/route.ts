import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";

import { db } from "@/lib/db";
import { leads } from "@/lib/db/schema";
import { requireLeadAccess } from "@/lib/auth/requireLeadAccess";
import { requireLeadWriter } from "@/lib/leads/actForDealerGuard";
import { recordKycMilestone } from "@/lib/kyc/kycEventLog";
import { isOtherFinance } from "@/lib/leads/payment-method";

// 9 Dec 2026 — Other/Self Finance: the dealer adds a co-borrower by choice
// (Step 2 "Co-borrower" button), at any time, even after iTarang approved the
// customer. Only opens Step 3's co-borrower section (has_co_borrower) — the
// lead's status is NOT touched, so Step 4 / the plan carry on as they were.
// The co-borrower's checks are charged from the wallet like the customer's
// (src/lib/other-finance/coborrower-charge.ts).
export async function POST(req: NextRequest, { params }: { params: Promise<{ leadId: string }> }) {
  const { leadId } = await params;
  const leadGate = await requireLeadAccess(leadId);
  if (!leadGate.ok) return leadGate.response;
  const writer = await requireLeadWriter(leadId, req, leadGate.user);
  if (!writer.ok) return writer.response;
  try {
    const [lead] = await db
      .select({ payment_method: leads.payment_method, has_co_borrower: leads.has_co_borrower })
      .from(leads)
      .where(eq(leads.id, leadId))
      .limit(1);
    if (!lead) return NextResponse.json({ success: false, error: { message: "Lead not found" } }, { status: 404 });
    if (!isOtherFinance(lead.payment_method)) {
      return NextResponse.json(
        { success: false, error: { message: "Only Other/Self Finance files can add a co-borrower themselves — for iTarang Finance, iTarang asks for one." } },
        { status: 409 },
      );
    }
    if (!lead.has_co_borrower) {
      await db.update(leads).set({ has_co_borrower: true, updated_at: new Date() }).where(eq(leads.id, leadId));
      await recordKycMilestone(writer.actor, "chose to add a co-borrower (Other/Self Finance)");
    }
    return NextResponse.json({ success: true, next: `/dealer-portal/leads/${leadId}/borrower-consent` });
  } catch (error) {
    console.error("[Optional co-borrower] Error:", error);
    return NextResponse.json({ success: false, error: { message: "Server error" } }, { status: 500 });
  }
}
