import { NextRequest, NextResponse } from 'next/server';

import { submitCoBorrowerVerification } from '@/lib/kyc/coborrower-submit';
import { requireLeadAccess } from "@/lib/auth/requireLeadAccess";
import { requireLeadWriter } from "@/lib/leads/actForDealerGuard";
import { recordKycMilestone } from "@/lib/kyc/kycEventLog";

// BRD §2.9.3 step 5 — When dealer submits Step 3 (co-borrower KYC), the
// lead must move to 'pending_itarang_reverification' and a high-priority
// row must land in adminVerificationQueue so the admin sees it.
//
// The implementation moved to src/lib/kyc/coborrower-submit.ts (E-264) so the
// WhatsApp bot — which has no Supabase session and therefore cannot call this
// route — drives exactly the same writes. This handler is now the HTTP wrapper.

export async function POST(_req: NextRequest, { params }: { params: Promise<{ leadId: string }> }) {
    // ID 118: signed in, and this lead is the caller's to touch (a dealer's own lead, or back office).
    const leadGate = await requireLeadAccess((await params).leadId);
    if (!leadGate.ok) return leadGate.response;
    // ID 183: a change to the file — its own dealer, or Admin / Sales Head acting for the dealer.
    const writer = await requireLeadWriter((await params).leadId, _req, leadGate.user);
    if (!writer.ok) return writer.response;
    try {
        const { leadId } = await params;
        // 9 Dec 2026 — Other/Self Finance: the dealer's wallet must cover the
        // co-borrower's document verification (charged when iTarang's
        // co-borrower credit report succeeds), like the customer's.
        const { coBorrowerWalletGate } = await import("@/lib/other-finance/coborrower-charge");
        const wallet = await coBorrowerWalletGate(leadId);
        if (!wallet.ok) {
            return NextResponse.json({ success: false, error: { message: wallet.message, code: "wallet_low" }, walletGate: wallet }, { status: 402 });
        }
        const result = await submitCoBorrowerVerification(leadId);
        await recordKycMilestone(writer.actor, 'submitted the co-borrower KYC for verification');
        return NextResponse.json({ success: true, ...result });
    } catch (error) {
        console.error('[Co-borrower Submit Verification] Error:', error);
        return NextResponse.json({ success: false, error: { message: 'Server error' } }, { status: 500 });
    }
}
