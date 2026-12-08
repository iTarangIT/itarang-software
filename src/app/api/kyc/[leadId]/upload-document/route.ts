import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { kycDocuments } from '@/lib/db/schema';
import { and, eq } from 'drizzle-orm';
import { createClient } from '@/lib/supabase/server';
import { isS3Backend, putObject, filesProxyPath } from '@/lib/storage/s3';
import {
    buildDealerEditLockMessage,
    isDealerKycEditsLocked,
} from '@/lib/kyc/admin-workflow';
import { requireLeadAccess } from "@/lib/auth/requireLeadAccess";
import { requireLeadWriter } from "@/lib/leads/actForDealerGuard";
import { recordKycStep } from "@/lib/kyc/kycEventLog";

export async function POST(req: NextRequest, { params }: { params: Promise<{ leadId: string }> }) {
    // ID 118: signed in, and this lead is the caller's to touch (a dealer's own lead, or back office).
    const leadGate = await requireLeadAccess((await params).leadId);
    if (!leadGate.ok) return leadGate.response;
    // ID 183: the dealer, or iTarang acting for the dealer (permission,
    // "being worked by", dealer wins). Every document records who uploaded it.
    const gate = await requireLeadWriter((await params).leadId, req, leadGate.user);
    if (!gate.ok) return gate.response;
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
        const docType = (formData.get('docType') || formData.get('documentType')) as string;
        const rawDocFor = (formData.get('docFor') as string) || 'customer';
        const docFor = rawDocFor === 'borrower' ? 'borrower' : 'customer';

        if (!file || !docType) {
            return NextResponse.json(
                { success: false, error: { message: 'File and docType are required' } },
                { status: 400 }
            );
        }

        if (file.size > 5 * 1024 * 1024) {
            return NextResponse.json(
                { success: false, error: { message: 'File size must be less than 5MB' } },
                { status: 400 }
            );
        }

        // Upload to Supabase Storage
        const supabase = await createClient();
        const ext = file.name.split('.').pop() || 'bin';
        const fileName = `kyc/${leadId}/${docType}_${Date.now()}.${ext}`;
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
                return NextResponse.json(
                    { success: false, error: { message: `Upload failed: ${uploadError.message}` } },
                    { status: 500 }
                );
            }

            const { data: urlData } = supabase.storage.from('documents').getPublicUrl(fileName);
            fileUrl = urlData.publicUrl;
        }

        // Upsert document record — replace any prior upload of the same (doc_for, doc_type)
        const existing = await db
            .select({ id: kycDocuments.id })
            .from(kycDocuments)
            .where(and(
                eq(kycDocuments.lead_id, leadId),
                eq(kycDocuments.doc_for, docFor),
                eq(kycDocuments.doc_type, docType),
            ))
            .limit(1);

        const now = new Date();

        if (existing.length > 0) {
            await db
                .update(kycDocuments)
                .set({
                    file_url: fileUrl,
                    file_name: file.name,
                    file_size: file.size,
                    file_type: file.type,
                    verification_status: 'pending',
                    failed_reason: null,
                    uploaded_by: leadGate.user.id,
                    uploaded_at: now,
                    updated_at: now,
                })
                .where(eq(kycDocuments.id, existing[0].id));
        } else {
            const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
            const seq = Math.floor(Math.random() * 10000).toString().padStart(4, '0');
            await db.insert(kycDocuments).values({
                id: `KYCDOC-${dateStr}-${seq}`,
                lead_id: leadId,
                doc_for: docFor,
                doc_type: docType,
                file_url: fileUrl,
                file_name: file.name,
                file_size: file.size,
                file_type: file.type,
                verification_status: 'pending',
                uploaded_by: leadGate.user.id,
            });
        }

        // E-392 — an uploaded document is no longer "skipped".
        if (docFor === 'customer') {
            const { clearSkip } = await import('@/lib/kyc/customer-doc-config');
            await clearSkip(leadId, docType);
            // Other/Self Finance file waiting on a decision: re-check its documents now.
            const { refreshByLead } = await import('@/lib/other-finance/files');
            await refreshByLead(leadId);
        }

        // file_url on the record: the dealer opens a file iTarang uploaded for
        // him (ID 166 rule, fileAuthz — kyc_documents has no upload_source).
        await recordKycStep(gate.actor, `uploaded ${docType.replace(/_/g, ' ')}${docFor === 'borrower' ? ' (co-borrower)' : ''}`, { file_url: fileUrl });
        return NextResponse.json({
            success: true,
            fileUrl,
            file_url: fileUrl,
        });
    } catch (error) {
        console.error('[KYC Upload] Error:', error);
        const message = error instanceof Error ? error.message : 'Server error';
        return NextResponse.json({ success: false, error: { message } }, { status: 500 });
    }
}
