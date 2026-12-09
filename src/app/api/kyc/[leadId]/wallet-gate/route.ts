/**
 * GET /api/kyc/[leadId]/wallet-gate — may this file be submitted for
 * verification as far as the Other/Self Finance wallet is concerned?
 * Read-only; `applies: false` for every non-Other-Finance file.
 * ?for=co_borrower (9 Dec 2026) — the co-borrower's submit at Step 3 instead.
 */
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";

import { db } from "@/lib/db";
import { leads } from "@/lib/db/schema";
import { requireLeadAccess } from "@/lib/auth/requireLeadAccess";
import { kycSubmitWalletGate } from "@/lib/other-finance/kyc-submit-gate";
import { coBorrowerWalletGate } from "@/lib/other-finance/coborrower-charge";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: Promise<{ leadId: string }> }) {
  const { leadId } = await params;
  const gate = await requireLeadAccess(leadId, { read: true });
  if (!gate.ok) return gate.response;
  const [lead] = await db
    .select({ id: leads.id, dealer_id: leads.dealer_id, payment_method: leads.payment_method })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);
  if (!lead) return NextResponse.json({ success: false, error: { message: "Lead not found" } }, { status: 404 });
  if (req.nextUrl.searchParams.get("for") === "co_borrower") {
    return NextResponse.json({ success: true, data: { walletGate: await coBorrowerWalletGate(leadId) } });
  }
  return NextResponse.json({ success: true, data: { walletGate: await kycSubmitWalletGate(lead) } });
}
