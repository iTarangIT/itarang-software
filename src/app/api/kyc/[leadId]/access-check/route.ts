import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { kycVerificationMetadata, leads, personalDetails } from '@/lib/db/schema';
import { eq } from 'drizzle-orm';
import { requireLeadAccess } from "@/lib/auth/requireLeadAccess";
import { maskAadhaar, maskAadhaarDeep } from "@/lib/kyc/aadhaarMask";
import { maskPan, maskPanDeep } from "@/lib/kyc/panMask";
import { isOtherFinance } from "@/lib/leads/payment-method";
import { getPlanByLead } from "@/lib/other-finance/files";
import { isSubmitted } from "@/lib/other-finance/verification-charge";

const FINANCE_METHODS = ['finance', 'other_finance', 'dealer_finance'];

export async function GET(req: NextRequest, { params }: { params: Promise<{ leadId: string }> }) {
    // ID 118: signed in, and this lead is the caller's to touch (a dealer's own lead, or back office).
    const leadGate = await requireLeadAccess((await params).leadId);
    if (!leadGate.ok) return leadGate.response;
    try {
        const { leadId } = await params;
        const lead = await db.select().from(leads).where(eq(leads.id, leadId)).limit(1);

        if (!lead.length) {
            return NextResponse.json({ success: false, allowed: false, message: 'Lead not found' });
        }

        const l = lead[0];

        // Access condition: lead must not be abandoned, must be Hot, and must have a finance payment method.
        // Warm/Cold leads are parked at Step 1 until promoted to Hot — they cannot enter KYC.
        const isFinance = FINANCE_METHODS.includes(l.payment_method || '');
        const isHot = l.interest_level === 'hot';
        const isNotAbandoned = l.status !== 'ABANDONED';
        const allowed = isNotAbandoned && isFinance && isHot;

        // Pull aadhaar_no / pan_no from personal_details — those don't live
        // on the leads table. Other primary applicant fields (dob, addresses,
        // father / husband) live on leads itself.
        const personal = await db
            .select()
            .from(personalDetails)
            .where(eq(personalDetails.lead_id, l.id))
            .limit(1);
        const pd = personal[0];

        // Admin's "Already APPROVED" badge in CaseReview reads
        // kycVerificationMetadata.final_decision. Surface it here so the
        // dealer-side gate can agree with the admin source of truth even if
        // leads.kyc_status is briefly out of step.
        const metaRow = await db
            .select({ final_decision: kycVerificationMetadata.final_decision })
            .from(kycVerificationMetadata)
            .where(eq(kycVerificationMetadata.lead_id, l.id))
            .limit(1);
        const finalDecision = metaRow[0]?.final_decision ?? null;

        // A file sent in on WhatsApp has no web Submit: its Other/Self Finance file says it.
        const submitted = l.coupon_status === 'used' || (isOtherFinance(l.payment_method) && isSubmitted(await getPlanByLead(l.id)));

        const leadData = {
            submitted,
            id: l.id,
            reference_id: l.reference_id,
            full_name: l.full_name,
            owner_name: l.owner_name,
            father_or_husband_name: l.father_or_husband_name ?? pd?.father_husband_name ?? null,
            phone: l.phone,
            owner_contact: l.owner_contact,
            dob: (l.dob ?? pd?.dob) ?? null,
            permanent_address: l.permanent_address ?? pd?.permanent_address ?? null,
            current_address: l.current_address ?? pd?.local_address ?? null,
            local_address: l.local_address ?? pd?.local_address ?? null,
            // ID 119: never send the full Aadhaar to the browser — the screens
            // only display it masked, and nothing on them needs the digits.
            aadhaar_no: maskAadhaar(pd?.aadhaar_no),
            // ID 119 / 166: full PAN only for Admin, Sales Head, CEO and the lead's owner.
            pan_no: leadGate.user.fullIds ? pd?.pan_no ?? null : maskPan(pd?.pan_no),
            asset_model: l.asset_model,
            asset_category: null, // column not present on current leads schema
            payment_method: l.payment_method,
            interest_level: l.interest_level,
            consent_status: l.consent_status,
            kyc_status: l.kyc_status,
            workflow_step: l.workflow_step,
            coupon_code: l.coupon_code,
            coupon_status: l.coupon_status,
            lead_status: l.lead_status,
            has_co_borrower: l.has_co_borrower,
            kyc_draft_data: maskAadhaarDeep(leadGate.user.fullIds ? l.kyc_draft_data : maskPanDeep(l.kyc_draft_data)),
            draft_updated_at: l.updated_at,
            final_decision: finalDecision,
        };

        return NextResponse.json({
            success: true,
            allowed,
            lead: leadData,
            message: !allowed
                ? !isNotAbandoned
                    ? 'This lead has been abandoned.'
                    : !isHot
                        ? 'Step 2 (KYC) is only available for Hot leads. Promote this lead to Hot to proceed.'
                        : 'KYC is only available for leads with a finance payment method.'
                : undefined,
        });
    } catch (error) {
        return NextResponse.json({ success: false, error: { message: 'Server error' } }, { status: 500 });
    }
}
