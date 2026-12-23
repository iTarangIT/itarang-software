import { db } from '@/lib/db';
import { otherDocumentRequests } from '@/lib/db/schema';
import { eq, and } from 'drizzle-orm';
import { withErrorHandler, successResponse, errorResponse } from '@/lib/api-utils';
import { createClient } from '@supabase/supabase-js';
import { isS3Backend, putObject, filesProxyPath } from '@/lib/storage/s3';
import { recomputeWrapperStatus } from '@/lib/nbfc/doc-requests';
import { notifyAdminsOfUpload } from '@/lib/nbfc/doc-request-notify';
import { stampUploader } from '@/lib/storage/uploaderStamp';
import { acceptsTypedAnswer, askedFor } from '@/lib/kyc/typed-answer';
import { saveTypedAnswer } from '@/lib/kyc/save-typed-answer';

const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export const GET = withErrorHandler(async (req: Request, { params }: { params: Promise<{ leadId: string; requestId: string; token: string }> }) => {
    const { leadId, requestId, token } = await params;

    const [docRequest] = await db.select({
        id: otherDocumentRequests.id,
        doc_label: otherDocumentRequests.doc_label,
        doc_key: otherDocumentRequests.doc_key,
        reason: otherDocumentRequests.rejection_reason,
        doc_for: otherDocumentRequests.doc_for,
        upload_status: otherDocumentRequests.upload_status,
        upload_token: otherDocumentRequests.upload_token,
        token_expires_at: otherDocumentRequests.token_expires_at,
    })
        .from(otherDocumentRequests)
        .where(and(
            eq(otherDocumentRequests.id, requestId),
            eq(otherDocumentRequests.lead_id, leadId),
        ))
        .limit(1);

    if (!docRequest) return errorResponse('Invalid upload link', 404);
    if (docRequest.upload_token !== token) return errorResponse('Invalid token', 403);
    if (docRequest.token_expires_at && new Date() > docRequest.token_expires_at)
        return errorResponse('Upload link has expired', 410);

    return successResponse({
        doc_label: docRequest.doc_label,
        doc_for: docRequest.doc_for,
        asked_for: askedFor(docRequest.reason),
        accepts_text: acceptsTypedAnswer(docRequest),
        upload_status: docRequest.upload_status,
        already_uploaded: docRequest.upload_status === 'uploaded',
    });
});

export const POST = withErrorHandler(async (req: Request, { params }: { params: Promise<{ leadId: string; requestId: string; token: string }> }) => {
    const { leadId, requestId, token } = await params;

    const [docRequest] = await db.select({
        id: otherDocumentRequests.id,
        doc_key: otherDocumentRequests.doc_key,
        doc_label: otherDocumentRequests.doc_label,
        upload_token: otherDocumentRequests.upload_token,
        token_expires_at: otherDocumentRequests.token_expires_at,
        upload_status: otherDocumentRequests.upload_status,
        nbfc_request_id: otherDocumentRequests.nbfc_request_id,
    })
        .from(otherDocumentRequests)
        .where(and(
            eq(otherDocumentRequests.id, requestId),
            eq(otherDocumentRequests.lead_id, leadId),
        ))
        .limit(1);

    if (!docRequest) return errorResponse('Invalid upload link', 404);
    if (docRequest.upload_token !== token) return errorResponse('Invalid token', 403);
    if (docRequest.token_expires_at && new Date() > docRequest.token_expires_at)
        return errorResponse('Upload link has expired', 410);
    if (docRequest.upload_status === 'uploaded') return errorResponse('Document already uploaded', 400);

    const formData = await req.formData();
    const file = formData.get('file') as File | null;
    const text = formData.get('text');
    const typed = !file && typeof text === 'string' ? await saveTypedAnswer(leadId, docRequest, text) : null;
    if (typed && !typed.ok) return errorResponse(typed.problem, 400);
    if (!file && !typed) return errorResponse('No file provided', 400);

    const ext = file?.name.split('.').pop() ?? 'jpg';
    const path = `public-uploads/${leadId}/${requestId}-${Date.now()}.${ext}`;

    let publicUrl: string;

    if (typed?.ok) {
        publicUrl = typed.file_url;
    } else if (!file) {
        return errorResponse('No file provided', 400);
    } else if (isS3Backend) {
        const buffer = Buffer.from(await file.arrayBuffer());
        await putObject('private-documents', path, buffer, file.type);
        publicUrl = filesProxyPath('private-documents', path);
    } else {
        const { error } = await supabase.storage
            .from('private-documents')
            .upload(path, file, { upsert: false });

        if (error) return errorResponse('File upload failed', 500);

        const { data } = supabase.storage
            .from('private-documents')
            .getPublicUrl(path);
        publicUrl = data.publicUrl;
    }

    await db.update(otherDocumentRequests).set({
        file_url: publicUrl,
        ...(typed?.ok ? { description: typed.description } : {}),
        upload_status: 'uploaded',
        uploaded_at: new Date(),
    }).where(eq(otherDocumentRequests.id, requestId));
    // ID 166: the customer sent this, not the dealer — the dealer does not open it.
    await stampUploader('other_document_requests', { id: requestId }, { userId: null, source: 'public_link' });

    // E-200 — NBFC request child: reproject the wrapper + notify admins.
    if (docRequest.nbfc_request_id) {
        await recomputeWrapperStatus(docRequest.nbfc_request_id).catch(() => {});
        await notifyAdminsOfUpload({
            leadId,
            requestId: docRequest.nbfc_request_id,
            docLabel: docRequest.doc_label,
            req,
        }).catch(() => {});
    }

    return successResponse({ message: 'Document uploaded successfully' });
});
