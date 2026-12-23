import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { otherDocumentRequests } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { isS3Backend, putObject, filesProxyPath } from "@/lib/storage/s3";
import { recomputeWrapperStatus } from "@/lib/nbfc/doc-requests";
import { notifyAdminsOfUpload } from "@/lib/nbfc/doc-request-notify";
import { requireLeadAccess } from "@/lib/auth/requireLeadAccess";
import { stampUploader } from "@/lib/storage/uploaderStamp";
import { dealerViewableFiles } from "@/lib/storage/fileAuthz";
import { requireLeadWriter } from "@/lib/leads/actForDealerGuard";
import { recordKycMilestone } from "@/lib/kyc/kycEventLog";
import { acceptsTypedAnswer, typedAnswerOf } from "@/lib/kyc/typed-answer";
import { saveTypedAnswer } from "@/lib/kyc/save-typed-answer";

/**
 * GET — Fetch all document requests for a lead (from admin "Request More Docs")
 */
export async function GET(
    _req: NextRequest,
    { params }: { params: Promise<{ leadId: string }> }
) {
    // ID 118: signed in, and this lead is the caller's to touch (a dealer's own lead, or back office).
    // ID 166: read-only list, so the dealer account's owner (ISR / ASM) reads it too.
    const leadGate = await requireLeadAccess((await params).leadId, { read: true });
    if (!leadGate.ok) return leadGate.response;
    try {
        const { leadId } = await params;
        const url = new URL(_req.url);
        const docFor = url.searchParams.get("doc_for") || "primary";

        const requests = await db
            .select()
            .from(otherDocumentRequests)
            .where(
                and(
                    eq(otherDocumentRequests.lead_id, leadId),
                    eq(otherDocumentRequests.doc_for, docFor)
                )
            );

        // ID 166 item 12: mark the files a dealer may not open (the customer's
        // public-link upload, Admin's, or one with no upload record).
        const viewable = await dealerViewableFiles(leadGate.user, leadId, requests.map((r) => r.file_url));
        return NextResponse.json({
            success: true,
            data: requests.map(r => ({
                id: r.id,
                doc_label: r.doc_label,
                doc_key: r.doc_key,
                doc_for: r.doc_for,
                is_required: r.is_required,
                file_url: r.file_url,
                file_viewable: viewable(r.file_url),
                accepts_text: acceptsTypedAnswer(r),
                // The words follow the file's rule: shown only where the file may be opened.
                typed_answer: viewable(r.file_url) ? typedAnswerOf(r) : null,
                upload_status: r.upload_status,
                rejection_reason: r.rejection_reason,
                created_at: r.created_at,
                uploaded_at: r.uploaded_at,
            })),
        });
    } catch (error) {
        console.error("[Requested Docs] Error:", error);
        return NextResponse.json(
            { success: false, error: { message: "Failed to fetch requested docs" } },
            { status: 500 }
        );
    }
}

/**
 * POST — Upload a file for a requested document
 */
export async function POST(
    req: NextRequest,
    { params }: { params: Promise<{ leadId: string }> }
) {
    // ID 118: signed in, and this lead is the caller's to touch (a dealer's own lead, or back office).
    const leadGate = await requireLeadAccess((await params).leadId);
    if (!leadGate.ok) return leadGate.response;
    // ID 183: a change to the file — its own dealer, or Admin / Sales Head acting for the dealer.
    const writer = await requireLeadWriter((await params).leadId, req, leadGate.user);
    if (!writer.ok) return writer.response;
    try {
        const { leadId } = await params;
        const formData = await req.formData();
        const file = formData.get("file") as File | null;
        const text = formData.get("text");
        const requestId = formData.get("requestId") as string;

        if ((!file && typeof text !== "string") || !requestId) {
            return NextResponse.json(
                { success: false, error: { message: "File and requestId are required" } },
                { status: 400 }
            );
        }

        // Find the request
        const [request] = await db
            .select()
            .from(otherDocumentRequests)
            .where(
                and(
                    eq(otherDocumentRequests.id, requestId),
                    eq(otherDocumentRequests.lead_id, leadId)
                )
            )
            .limit(1);

        if (!request) {
            return NextResponse.json(
                { success: false, error: { message: "Document request not found" } },
                { status: 404 }
            );
        }

        const typed = !file && typeof text === "string" ? await saveTypedAnswer(leadId, request, text) : null;
        if (typed && !typed.ok) {
            return NextResponse.json({ success: false, error: { message: typed.problem } }, { status: 400 });
        }

        // Upload to storage
        const bucket = (process.env.CONSENT_STORAGE_BUCKET || "documents").trim();
        const arrayBuffer = file ? await file.arrayBuffer() : new ArrayBuffer(0);
        const storagePath = `kyc/${leadId}/requested-docs/${requestId}-${Date.now()}.${file?.name.split('.').pop()}`;

        let fileUrl: string;
        if (typed?.ok || !file) {
            fileUrl = typed?.ok ? typed.file_url : "";
        } else if (isS3Backend) {
            await putObject(bucket, storagePath, Buffer.from(arrayBuffer), file.type);
            fileUrl = filesProxyPath(bucket, storagePath);
        } else {
            const { createClient } = await import("@supabase/supabase-js");
            const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
            const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();

            const supabase = createClient(supabaseUrl, serviceKey);

            const { error: uploadError } = await supabase.storage
                .from(bucket)
                .upload(storagePath, arrayBuffer, {
                    contentType: file.type,
                    upsert: true,
                });

            if (uploadError) {
                console.error("[Requested Docs] Upload error:", uploadError);
                return NextResponse.json(
                    { success: false, error: { message: "File upload failed" } },
                    { status: 500 }
                );
            }

            const { data: urlData } = supabase.storage.from(bucket).getPublicUrl(storagePath);
            fileUrl = urlData?.publicUrl || "";
        }

        // Update the request record
        await db
            .update(otherDocumentRequests)
            .set({
                file_url: fileUrl,
                ...(typed?.ok ? { description: typed.description } : {}),
                upload_status: "uploaded",
                uploaded_at: new Date(),
            })
            .where(eq(otherDocumentRequests.id, requestId));
        // ID 166: who uploaded it decides whether the dealer may open it later.
        await stampUploader("other_document_requests", { id: requestId }, { userId: leadGate.user.id, source: "portal", actForDealer: writer.actor.kind === "itarang" });

        // E-200 — if this doc belongs to an NBFC request wrapper, reproject its
        // hop-status and notify the admins that an upload is ready to review.
        if (request.nbfc_request_id) {
            await recomputeWrapperStatus(request.nbfc_request_id).catch(() => {});
            await notifyAdminsOfUpload({
                leadId,
                requestId: request.nbfc_request_id,
                docLabel: request.doc_label,
                req,
            }).catch(() => {});
        }

        await recordKycMilestone(writer.actor, `${typed ? "typed the requested details" : "uploaded the requested document"} "${request.doc_label}"`);
        return NextResponse.json({
            success: true,
            fileUrl,
        });
    } catch (error) {
        console.error("[Requested Docs] Upload error:", error);
        return NextResponse.json(
            { success: false, error: { message: "Failed to upload document" } },
            { status: 500 }
        );
    }
}
