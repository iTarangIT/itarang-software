import { NextRequest, NextResponse } from 'next/server';
import {
    buildDealerEditLockMessage,
    isDealerKycEditsLocked,
} from '@/lib/kyc/admin-workflow';
import { storeSignedConsent, type ConsentFor } from '@/lib/kyc/consent-service';
import { requireLeadAccess } from "@/lib/auth/requireLeadAccess";
import { requireLeadWriter } from "@/lib/leads/actForDealerGuard";
import { recordKycMilestone } from "@/lib/kyc/kycEventLog";

export async function POST(req: NextRequest, { params }: { params: Promise<{ leadId: string }> }) {
    // ID 118: signed in, and this lead is the caller's to touch (a dealer's own lead, or back office).
    const leadGate = await requireLeadAccess((await params).leadId);
    if (!leadGate.ok) return leadGate.response;
    // ID 183: a change to the file — its own dealer, or Admin / Sales Head acting for the dealer.
    const writer = await requireLeadWriter((await params).leadId, req, leadGate.user);
    if (!writer.ok) return writer.response;
    try {
        const { leadId } = await params;

        if (await isDealerKycEditsLocked(leadId)) {
            return NextResponse.json(
                { success: false, error: { message: buildDealerEditLockMessage() } },
                { status: 409 }
            );
        }

        const formData = await req.formData();
        const file = formData.get('file') as File;
        const consentFor = String(formData.get('consent_for') || 'customer') as ConsentFor;

        if (!file) {
            return NextResponse.json({ success: false, error: { message: 'File is required' } }, { status: 400 });
        }
        if (file.type !== 'application/pdf') {
            return NextResponse.json({ success: false, error: { message: 'Only PDF files are accepted' } }, { status: 400 });
        }
        if (file.size > 10 * 1024 * 1024) {
            return NextResponse.json({ success: false, error: { message: 'File must be less than 10MB' } }, { status: 400 });
        }

        const buffer = Buffer.from(await file.arrayBuffer());
        // 20 Nov: refused (422) when the form has no customer signature.
        const result = await storeSignedConsent({ leadId, buffer, consentFor, mimeType: file.type });
        if (!result.ok) {
            return NextResponse.json(
                { success: false, error: { message: result.error }, signatureCheck: result.signature?.verdict ?? null },
                { status: result.status },
            );
        }

        await recordKycMilestone(writer.actor, `uploaded the signed consent${consentFor === 'borrower' ? ' (co-borrower)' : ''}`);
        // E-404 — an Other Finance file moves to its checks once consent is in (no-op otherwise).
        if (consentFor !== 'borrower') await (await import('@/lib/other-finance/hooks')).afterConsentOrSubmit(leadId, 'consent');
        return NextResponse.json({ success: true, fileUrl: result.fileUrl, signatureCheck: result.signature.verdict });
    } catch (error) {
        console.error('[Upload Signed Consent] Error:', error);
        const message = error instanceof Error ? error.message : 'Server error';
        return NextResponse.json({ success: false, error: { message } }, { status: 500 });
    }
}
