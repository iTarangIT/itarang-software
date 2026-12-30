import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { kycDocuments, kycVerifications } from '@/lib/db/schema';
import { eq, and } from 'drizzle-orm';
import { createClient } from '@/lib/supabase/server';
import { isS3Backend, putObject, filesProxyPath } from '@/lib/storage/s3';
import {
    buildDealerEditLockMessage,
    isDealerKycEditsLocked,
} from '@/lib/kyc/admin-workflow';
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

        const formData = await req.formData();
        const file = formData.get('file') as File;
        const verificationType = formData.get('verificationType') as string;
        const rawDocFor = (formData.get('docFor') as string) || 'customer';
        const docFor = rawDocFor === 'borrower' ? 'borrower' : 'customer';
        const applicant = docFor === 'borrower' ? 'co_borrower' : 'primary';

        if (!file || !verificationType) {
            return NextResponse.json({ success: false, error: { message: 'File and verificationType required' } }, { status: 400 });
        }

        // Other/Self Finance: no iTarang review — a check that could not read the photo
        // takes a new one after Submit too, and runs again. Everything else stays locked.
        const { mayReuploadForCheck, rerunWithNewPhoto } = await import('@/lib/other-finance/auto-verify');
        const ofRerun = docFor === 'customer' && (await mayReuploadForCheck(leadId, verificationType));
        if (!ofRerun && (await isDealerKycEditsLocked(leadId))) {
            return NextResponse.json(
                { success: false, error: { message: buildDealerEditLockMessage() } },
                { status: 409 }
            );
        }

        // Upload new file
        const supabase = await createClient();
        const fileName = `kyc/${leadId}/${verificationType}_reupload_${Date.now()}.${file.name.split('.').pop()}`;
        const buffer = Buffer.from(await file.arrayBuffer());

        let fileUrl: string;
        if (isS3Backend) {
            await putObject('documents', fileName, buffer, file.type);
            fileUrl = filesProxyPath('documents', fileName);
        } else {
            const { error: uploadError } = await supabase.storage
                .from('documents')
                .upload(fileName, buffer, { contentType: file.type, upsert: true });

            if (uploadError) {
                return NextResponse.json({ success: false, error: { message: 'Upload failed' } }, { status: 500 });
            }

            const { data: urlData } = supabase.storage.from('documents').getPublicUrl(fileName);
            fileUrl = urlData.publicUrl;
        }

        if (ofRerun) {
            await rerunWithNewPhoto(leadId, verificationType, { url: fileUrl, name: file.name, size: file.size, by: leadGate.user.id });
            await recordKycMilestone(writer.actor, `re-uploaded for the ${verificationType} check`, { file_url: fileUrl });
            return NextResponse.json({ success: true, newStatus: 'in_progress' });
        }

        // Update document record
        const docTypeMap: Record<string, string> = {
            aadhaar: 'aadhaar_front',
            pan: 'pan_card',
            bank: 'bank_statement',
            address: 'address_proof',
            rc: 'rc_copy',
        };

        const docType = docTypeMap[verificationType] || verificationType;
        const now = new Date();

        // Update document (scoped by doc_for so customer/borrower rows stay independent)
        await db.update(kycDocuments)
            .set({
                file_url: fileUrl,
                verification_status: 'pending',
                failed_reason: null,
                // ID 166: who uploaded the file decides whether the dealer opens it.
                uploaded_by: leadGate.user.id,
                updated_at: now,
            })
            .where(and(
                eq(kycDocuments.lead_id, leadId),
                eq(kycDocuments.doc_for, docFor),
                eq(kycDocuments.doc_type, docType)
            ));

        // Reset verification status (scoped by applicant)
        await db.update(kycVerifications)
            .set({
                status: 'awaiting_action',
                failed_reason: null,
                updated_at: now,
            })
            .where(and(
                eq(kycVerifications.lead_id, leadId),
                eq(kycVerifications.applicant, applicant),
                eq(kycVerifications.verification_type, verificationType)
            ));

        // TODO: Re-trigger specific verification API

        // file_url on the record: the dealer opens a file iTarang uploaded for him (fileAuthz).
        await recordKycMilestone(writer.actor, `re-uploaded for the ${verificationType} check`, { file_url: fileUrl });
        return NextResponse.json({ success: true, newStatus: 'awaiting_action' });
    } catch {
        return NextResponse.json({ success: false, error: { message: 'Server error' } }, { status: 500 });
    }
}
