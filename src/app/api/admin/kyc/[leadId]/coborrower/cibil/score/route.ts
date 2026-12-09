import { NextRequest, NextResponse } from "next/server";

import { executeCibilScore } from "@/lib/kyc/cibil-verification";
import { requireAdminAppUserForLead } from "@/lib/kyc/admin-workflow";
import { recordStaffKycStep } from "@/lib/kyc/kycEventLog";

// Mirrors the primary CIBIL score route at
// src/app/api/admin/kyc/[leadId]/cibil/score/route.ts but sources name / pan /
// dob / phone / address from the coBorrowers row and persists with
// applicant='co_borrower'. The shared shaping lives in
// @/lib/kyc/cibil-verification.
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ leadId: string }> },
) {
  try {
    const appUser = await requireAdminAppUserForLead((await params).leadId);
    if (!appUser) {
      return NextResponse.json(
        { success: false, error: { message: "Unauthorized" } },
        { status: 403 },
      );
    }

    const { leadId } = await params;

    // 9 Dec 2026 — Other/Self Finance: the dealer's wallet pays for the
    // co-borrower's checks like the customer's — the report does not run while
    // the wallet is short, and the first successful pull is charged once.
    const { coBorrowerWalletGate, chargeCoBorrowerOnce } = await import("@/lib/other-finance/coborrower-charge");
    const wallet = await coBorrowerWalletGate(leadId);
    if (!wallet.ok) {
      return NextResponse.json(
        { success: false, error: { message: `Dealer wallet ₹${Math.round(wallet.balance)} is below the ₹${wallet.charge} co-borrower processing charge — the dealer must recharge before the co-borrower credit report can run.` } },
        { status: 402 },
      );
    }

    const result = await executeCibilScore(leadId, { applicant: "co_borrower" });
    let charged = 0;
    if (result.success && wallet.applies) {
      try {
        charged = await chargeCoBorrowerOnce(leadId, appUser.id ?? null);
      } catch (e) {
        console.error("[Co-Borrower CIBIL Score] wallet charge failed:", e);
      }
    }
    // ID 201: the check, who ran it and its outcome in the file's KYC history.
    await recordStaffKycStep(leadId, appUser, "CIBIL score pulled (co-borrower)", { result });

    return NextResponse.json(
      {
        success: result.success,
        ...(result.data ? { data: result.data } : {}),
        ...(charged ? { walletCharged: charged } : {}),
        ...(result.error ? { error: result.error } : {}),
      },
      result.status ? { status: result.status } : undefined,
    );
  } catch (error) {
    console.error("[Co-Borrower CIBIL Score] Error:", error);
    const message =
      error instanceof Error ? error.message : "Failed to fetch CIBIL score";
    return NextResponse.json(
      { success: false, error: { message } },
      { status: 500 },
    );
  }
}
