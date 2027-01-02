import { NextRequest, NextResponse } from "next/server";
import { typedAnswerOf } from "@/lib/kyc/typed-answer";
import { eq, desc } from "drizzle-orm";

import { db } from "@/lib/db";
import {
  adminKycReviews,
  adminVerificationQueue,
  coBorrowerDocuments,
  coBorrowerRequests,
  coBorrowers,
  consentRecords,
  leads,
  digilockerTransactions,
  kycDocuments,
  kycVerificationMetadata,
  kycVerifications,
  otherDocumentRequests,
  personalDetails,
} from "@/lib/db/schema";
import {
  calculateQueuePriority,
  formatSlaAge,
  requireAdminAppUserForLead,
} from "@/lib/kyc/admin-workflow";
import {
  coBorrowerSlaMinutes,
  formatSlaWindow,
  getKycAutoApprovalSettings,
  scopedToLead,
} from "@/lib/kyc/auto-approval-settings";
import { fetchAndStoreSignedConsent } from "@/lib/digio/fetch-signed-consent";
import { syncConsentStatusFromDigio } from "@/lib/digio/sync-consent-status";
import { sanitizeDbError } from "@/lib/error-utils";
import { fullIdsForLead } from "@/lib/auth/requireLeadAccess";
import { signFileLinksDeep } from "@/lib/storage/fileAccess";
import { maskAadhaarDeep } from "@/lib/kyc/aadhaarMask";
import { maskPanDeep } from "@/lib/kyc/panMask";
import { withPhotoFather } from "@/lib/kyc/pan-father";
import { isOtherFinance } from "@/lib/leads/payment-method";

function formatDob(dob: Date | string | null | undefined): string | null {
  if (!dob) return null;
  const d = new Date(dob);
  if (isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

/**
 * ID 166 (5 Nov): the Active Video KYC face-match pictures are Decentro links.
 * They leave as our own checked + logged picture route (liveness-image), never
 * as the stored Decentro address.
 */
function livenessPicturesViaServer(apiResponse: unknown, leadId: string, verificationId: string): unknown {
  const ar = apiResponse as { results?: { videoFaceMatchResults?: unknown } } | null;
  const rows = ar?.results?.videoFaceMatchResults;
  if (!ar || !Array.isArray(rows)) return apiResponse;
  const base = `/api/admin/kyc/${encodeURIComponent(leadId)}/verification/${encodeURIComponent(verificationId)}/liveness-image`;
  return {
    ...ar,
    results: {
      ...ar.results,
      videoFaceMatchResults: rows.map((r, i) => {
        if (!r || typeof r !== "object") return r;
        const row = r as Record<string, unknown>;
        return {
          ...row,
          originalImage: row.originalImage ? `${base}?row=${i}&kind=original` : row.originalImage,
          finalMatchImage: row.finalMatchImage ? `${base}?row=${i}&kind=match` : row.finalMatchImage,
        };
      }),
    },
  };
}

export async function GET(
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

    // Parallel fetch all case data (primary + Step 3 supporting docs + co-borrower)
    const [
      leadRows,
      personalRows,
      documents,
      verifications,
      consentRows,
      metadataRows,
      queueRows,
      reviewRows,
      digilockerRows,
      supportingDocsRows,
      coBorrowerRows,
      coBorrowerDocRows,
      coBorrowerRequestRows,
      automationSettings,
    ] = await Promise.all([
      db
        .select()
        .from(leads)
        .where(eq(leads.id, leadId))
        .limit(1),
      db
        .select()
        .from(personalDetails)
        .where(eq(personalDetails.lead_id, leadId))
        .limit(1),
      db
        .select()
        .from(kycDocuments)
        .where(eq(kycDocuments.lead_id, leadId))
        .orderBy(kycDocuments.uploaded_at),
      db
        .select()
        .from(kycVerifications)
        .where(eq(kycVerifications.lead_id, leadId))
        .orderBy(kycVerifications.created_at),
      db
        .select()
        .from(consentRecords)
        .where(eq(consentRecords.lead_id, leadId))
        .orderBy(desc(consentRecords.created_at)),
      db
        .select()
        .from(kycVerificationMetadata)
        .where(eq(kycVerificationMetadata.lead_id, leadId))
        .limit(1),
      db
        .select()
        .from(adminVerificationQueue)
        .where(eq(adminVerificationQueue.lead_id, leadId))
        .orderBy(desc(adminVerificationQueue.created_at))
        .limit(1),
      db
        .select()
        .from(adminKycReviews)
        .where(eq(adminKycReviews.lead_id, leadId))
        .orderBy(desc(adminKycReviews.reviewed_at)),
      db
        .select()
        .from(digilockerTransactions)
        .where(eq(digilockerTransactions.lead_id, leadId))
        .orderBy(desc(digilockerTransactions.created_at)),
      db
        .select()
        .from(otherDocumentRequests)
        .where(eq(otherDocumentRequests.lead_id, leadId))
        .orderBy(desc(otherDocumentRequests.created_at)),
      db
        .select()
        .from(coBorrowers)
        .where(eq(coBorrowers.lead_id, leadId))
        .limit(1),
      db
        .select()
        .from(coBorrowerDocuments)
        .where(eq(coBorrowerDocuments.lead_id, leadId))
        .orderBy(coBorrowerDocuments.uploaded_at),
      db
        .select()
        .from(coBorrowerRequests)
        .where(eq(coBorrowerRequests.lead_id, leadId))
        .orderBy(desc(coBorrowerRequests.attempt_number)),
      // E-247 — the automation's own settings. The consent card draws a
      // timeline, not just a number, and a timeline needs the length of the
      // window as well as its end: the clock started at
      // `auto_verify_due_at - slaMinutes`. Reading it here also lets the card
      // say WHY no countdown is running (feature off / consent half off /
      // this consent never admitted) instead of rendering nothing.
      // Never throws — it fails closed to `enabled: false`.
      getKycAutoApprovalSettings(),
    ]);

    const lead = leadRows[0];
    if (!lead) {
      return NextResponse.json(
        { success: false, error: { message: "Lead not found" } },
        { status: 404 },
      );
    }

    const personal = personalRows[0] || null;
    const metadata = metadataRows[0] || null;
    const queueEntry = queueRows[0] || null;
    const coBorrower = coBorrowerRows[0] || null;
    const activeCoBorrowerRequest =
      coBorrowerRequestRows.find((r) => r.status === "open") ||
      coBorrowerRequestRows[0] ||
      null;

    // DigiLocker gives no father's name for a PAN: show the one on the PAN card photo.
    const panAnswer = (v: typeof verifications[number]) => {
      const panNumber = (v.api_request as { pan_number?: unknown } | null)?.pan_number;
      return v.applicant === "co_borrower"
        ? withPhotoFather(v.api_response, panNumber, coBorrowerDocRows.map((d) => ({ type: d.document_type, ocr: d.ocr_data })), coBorrower?.father_or_husband_name ?? null)
        : withPhotoFather(v.api_response, panNumber, documents.filter((d) => (d.doc_for ?? "customer") === "customer").map((d) => ({ type: d.doc_type, ocr: d.ocr_data })), personal?.father_husband_name || lead.father_or_husband_name);
    };

    const mapVerification = (v: typeof verifications[number]) => ({
      id: v.id,
      type: v.verification_type,
      applicant: v.applicant,
      status: v.status,
      provider: v.api_provider,
      matchScore: v.match_score,
      failedReason: v.failed_reason,
      retryCount: v.retry_count,
      adminAction: v.admin_action,
      adminActionNotes: v.admin_action_notes,
      // E-246 — 'system' means the SLA sweep accepted this card without the
      // provider ever being called. The UI must not present it as a verified
      // result.
      adminActionSource: v.admin_action_source ?? "admin",
      submittedAt: v.submitted_at,
      completedAt: v.completed_at,
      apiRequest: v.api_request,
      apiResponse:
        v.verification_type === "active_video_kyc"
          ? livenessPicturesViaServer(v.api_response, leadId, v.id)
          : v.verification_type === "pan"
            ? panAnswer(v)
            : v.api_response,
    });

    // Split verifications by applicant. Rows without an applicant column
    // (backfill default) count as primary.
    const verificationCards = verifications
      .filter((v) => (v.applicant ?? "primary") === "primary")
      .map(mapVerification);

    const coBorrowerVerificationCards = verifications
      .filter((v) => v.applicant === "co_borrower")
      .map(mapVerification);

    // SLA and priority for queue entry
    const sla = queueEntry?.created_at
      ? formatSlaAge(queueEntry.created_at)
      : null;
    const priority = queueEntry?.created_at
      ? calculateQueuePriority({
          createdAt: queueEntry.created_at,
          status: queueEntry.status,
        })
      : "normal";

    // ID 119: the full Aadhaar never goes to the browser (personal details,
    // co-borrower, DigiLocker / OCR data — the screen only shows the last 4).
    // ID 119 / 166: the full PAN only for Admin, Sales Head, CEO and the
    // lead's owner; sales managers / executives get it masked.
    const fullIds = await fullIdsForLead(appUser, leadId);
    // ID 166: every stored file on the case (documents and their thumbnails,
    // consent PDFs, supporting docs, video KYC recordings) leaves as a fresh
    // 15-minute link signed for this login, never the stored address.
    const protectIds = <T,>(payload: T): T =>
      signFileLinksDeep(
        fullIds ? maskAadhaarDeep(payload) : maskPanDeep(maskAadhaarDeep(payload)),
        appUser.id,
      );

    // E-392 — customer documents skipped with a reason (WhatsApp / CRM).
    const { listSkips } = await import("@/lib/kyc/customer-doc-config");
    const skippedDocs = await listSkips(leadId);

    return NextResponse.json(protectIds({
      success: true,
      data: {
        skippedDocs,
        lead: {
          id: lead.id,
          name: lead.full_name || lead.owner_name || "",
          phone: lead.phone || lead.mobile || lead.owner_contact || "",
          shopName: lead.business_name || "",
          location: lead.city
            ? `${lead.city}${lead.state ? ", " + lead.state : ""}`
            : lead.shop_address || "",
          currentStatus: lead.status || lead.kyc_status || "",
          // E-174 — origin channel ('whatsapp' for the WhatsApp dealer console).
          // The admin gate unlocks documents for WhatsApp leads (no coupon step)
          // once the consent is admin-verified.
          sourceChannel: lead.source_channel || null,
        },
        personalDetails: personal
          ? {
              aadhaarNo: personal.aadhaar_no,
              panNo: personal.pan_no,
              dob: formatDob(personal.dob || lead.dob),
              email: personal.email || lead.owner_email,
              fatherHusbandName:
                personal.father_husband_name || lead.father_or_husband_name,
              localAddress:
                personal.local_address || lead.local_address || lead.current_address,
              vehicleRc: personal.vehicle_rc || lead.vehicle_rc,
              financeType: personal.finance_type,
              financier: personal.financier,
              assetType: personal.asset_type,
            }
          : {
              aadhaarNo: null,
              panNo: null,
              dob: formatDob(lead.dob),
              email: lead.owner_email,
              fatherHusbandName: lead.father_or_husband_name,
              localAddress: lead.local_address || lead.current_address,
              vehicleRc: lead.vehicle_rc,
              financeType: null,
              financier: null,
              assetType: null,
            },
        documents: documents.map((d) => ({
          id: d.id,
          docType: d.doc_type,
          docFor: d.doc_for,
          fileUrl: d.file_url,
          fileName: d.file_name,
          verificationStatus: d.verification_status,
          ocrData: d.ocr_data,
          uploadedAt: d.uploaded_at,
        })),
        verificationCards,
        consent: await Promise.all(consentRows.map(async (c) => {
          let consentStatus = c.consent_status;
          let signedUrl = c.signed_consent_url;
          let signedAt = c.signed_at;

          // Pull latest status from DigiO if the record is still waiting.
          // Catches cases where the DigiO webhook never reached the server
          // (e.g. localhost dev, transient delivery failure).
          try {
            const synced = await syncConsentStatusFromDigio(c);
            if (synced) {
              consentStatus = synced.consent_status;
              signedUrl = synced.signed_consent_url;
              signedAt = synced.signed_at;
            }
          } catch (e) {
            console.error("[Case Review] DigiO status sync failed:", e);
          }

          // Auto-fetch signed PDF from DigiO any time the customer may have
          // signed — including statuses where the DigiO webhook hasn't fired
          // yet (common in local dev without a public callback URL). We skip
          // only terminal/non-eSign states where a download would be pointless.
          // fetchAndStoreSignedConsent is defensive: it returns null if DigiO
          // hasn't produced a signed PDF yet, so we preserve signed_consent_url.
          const SKIP_BACKFILL_STATUSES = new Set([
            'rejected',
            'esign_failed',
            'esign_blocked',
            'expired',
            'manual_uploaded',
            'verified',
          ]);
          if (
            !signedUrl &&
            c.esign_transaction_id &&
            !SKIP_BACKFILL_STATUSES.has(consentStatus ?? '')
          ) {
            try {
              const stored = await fetchAndStoreSignedConsent(c.esign_transaction_id, leadId);
              if (stored?.publicUrl) {
                signedUrl = stored.publicUrl;
                // Persist so we don't fetch again
                await db.update(consentRecords)
                  .set({ signed_consent_url: signedUrl, updated_at: new Date() })
                  .where(eq(consentRecords.id, c.id));
              }
            } catch (e) {
              console.error("[Case Review] Failed to auto-fetch signed consent PDF:", e);
            }
          }

          return {
            id: c.id,
            consentFor: c.consent_for,
            consentType: c.consent_type,
            consentStatus,
            esignTransactionId: c.esign_transaction_id,
            generatedPdfUrl: c.generated_pdf_url,
            signedConsentUrl: signedUrl,
            signedAt,
            verifiedAt: c.verified_at,
            // E-247 — when the sweep will verify this consent. Null means it
            // never will (signed before the feature, or while it was off).
            autoVerifyDueAt: c.auto_verify_due_at ?? null,
            verificationSource: c.verification_source ?? "admin",
            adminViewedBy: c.admin_viewed_by,
            adminViewedAt: c.admin_viewed_at,
            // Surface which Aadhaar actually signed, Digio's name-match score, and
            // any mismatch reason so the admin can see/act on a wrong-Aadhaar sign.
            signerAadhaarMasked: c.signer_aadhaar_masked,
            signerNameMatchScore: c.signer_name_match_score,
            esignErrorMessage: c.esign_error_message,
            deliveryChannel: c.consent_delivery_channel,
            // 20 Nov — the signature check on a manual upload (consent-signature-check).
            signatureCheckNote: c.consent_type === "manual" && c.reviewer_notes?.startsWith("Signature check") ? c.reviewer_notes : null,
          };
        })),
        metadata: metadata
          ? {
              caseType: metadata.case_type,
              couponCode: metadata.coupon_code,
              couponStatus: metadata.coupon_status,
              documentsCount: metadata.documents_count,
              consentVerified: metadata.consent_verified,
              dealerEditsLocked: metadata.dealer_edits_locked,
              submissionTimestamp: metadata.submission_timestamp,
              verificationStartedAt: metadata.verification_started_at,
              firstApiExecutionAt: metadata.first_api_execution_at,
              firstApiType: metadata.first_api_type,
              finalDecision: metadata.final_decision,
              finalDecisionAt: metadata.final_decision_at,
            }
          : lead.coupon_status
            // Fallback for leads that submitted via the legacy
            // /submit-verification path before it began upserting
            // kyc_verification_metadata. Without this, the admin gate sees no
            // metadata and shows "Awaiting Dealer Submission" even though the
            // dealer has already validated a coupon and submitted.
            ? {
                caseType: null,
                couponCode: lead.coupon_code,
                couponStatus: lead.coupon_status,
                documentsCount: documents.length,
                consentVerified: null,
                dealerEditsLocked: null,
                submissionTimestamp: queueEntry?.submitted_at ?? null,
                verificationStartedAt: null,
                firstApiExecutionAt: null,
                firstApiType: null,
                finalDecision: null,
                finalDecisionAt: null,
              }
            : null,
        queueEntry: queueEntry
          ? {
              id: queueEntry.id,
              status: queueEntry.status,
              priority,
              assignedTo: queueEntry.assigned_to,
              submittedAt: queueEntry.submitted_at,
              reviewedAt: queueEntry.reviewed_at,
              slaAge: sla,
              // E-246 — the auto-approval clock. slaDueAt null means this case
              // will never auto-approve (submitted before the feature, or while
              // it was off); autoApprovedAt non-null means the sweep has already
              // had its one attempt, and autoApprovalResult says how it went.
              slaDueAt: queueEntry.sla_due_at ?? null,
              autoApprovedAt: queueEntry.auto_approved_at ?? null,
              autoApprovalResult: queueEntry.auto_approval_result ?? null,
              // E-248 — each card's own deadline, as snapshotted at submit.
              // Null (a pre-E-248 case) means every card falls back to
              // `slaDueAt`, which is what the review screen then shows.
              cardSlaDueAt:
                (queueEntry.sla_card_due_at as Record<string, string> | null) ?? null,
              slaNextDueAt: queueEntry.sla_next_due_at ?? null,
            }
          : null,
        // E-247 — what the automation is currently configured to do, so the
        // consent timeline can show the length of the window it is counting
        // down (a bare deadline gives an end but no start) and can explain an
        // absent countdown rather than silently showing nothing. Deliberately
        // only the fields the review screen renders — this is a read-only echo
        // of /admin/settings, not a second place to change it.
        // 8 Dec 2026: `enabled` is reported as it applies to THIS file — false
        // when its finance kind is not ticked under "Applies to", so the card
        // explains the absent countdown instead of promising one.
        kycAutomation: {
          enabled: scopedToLead(automationSettings, lead.payment_method).enabled,
          slaMinutes: automationSettings.slaMinutes,
          slaWindowLabel: formatSlaWindow(automationSettings.slaMinutes),
          autoVerifyConsent: automationSettings.autoVerifyConsent,
          // Drives the same clock on the verification cards, which count down
          // to the CASE deadline rather than a per-record one.
          autoApproveCards: automationSettings.autoApproveCards,
          // The co-borrower's own switches and window. Its cards never go on
          // the clock on an Other/Self Finance file (optional there).
          coBorrower: {
            slaMinutes: coBorrowerSlaMinutes(automationSettings),
            slaWindowLabel: formatSlaWindow(coBorrowerSlaMinutes(automationSettings)),
            autoVerifyConsent:
              automationSettings.coBorrower.enabled && automationSettings.coBorrower.autoVerifyConsent,
            autoApproveCards:
              automationSettings.coBorrower.enabled &&
              automationSettings.coBorrower.autoApproveCards &&
              !isOtherFinance(lead.payment_method),
          },
        },
        reviews: reviewRows.map((r) => ({
          id: r.id,
          documentId: r.document_id,
          documentType: r.document_type,
          reviewFor: r.review_for,
          outcome: r.outcome,
          rejectionReason: r.rejection_reason,
          reviewerNotes: r.reviewer_notes,
          reviewedAt: r.reviewed_at,
        })),
        digilocker: digilockerRows.map((d) => ({
          id: d.id,
          status: d.status,
          sessionId: d.session_id,
          linkSentAt: d.link_sent_at,
          customerAuthorizedAt: d.customer_authorized_at,
          aadhaarExtractedData: d.aadhaar_extracted_data,
          crossMatchResult: d.cross_match_result,
          expiresAt: d.expires_at,
        })),
        supportingDocs: supportingDocsRows.map((r) => ({
          id: r.id,
          docFor: r.doc_for,
          docLabel: r.doc_label,
          docKey: r.doc_key,
          isRequired: r.is_required,
          fileUrl: r.file_url,
          typedAnswer: typedAnswerOf(r),
          uploadStatus: r.upload_status,
          rejectionReason: r.rejection_reason,
          requestedAt: r.created_at,
          uploadedAt: r.uploaded_at,
          reviewedAt: r.reviewed_at,
          uploadToken: r.upload_token,
          tokenExpiresAt: r.token_expires_at,
        })),
        coBorrower: coBorrower
          ? coBorrower.verification_submitted_at
            ? {
                id: coBorrower.id,
                gated: false,
                fullName: coBorrower.full_name,
                fatherOrHusbandName: coBorrower.father_or_husband_name,
                dob: formatDob(coBorrower.dob),
                phone: coBorrower.phone,
                permanentAddress: coBorrower.permanent_address,
                currentAddress: coBorrower.current_address,
                isCurrentSame: coBorrower.is_current_same,
                panNo: coBorrower.pan_no,
                aadhaarNo: coBorrower.aadhaar_no,
                kycStatus: coBorrower.kyc_status,
                consentStatus: coBorrower.consent_status,
                verificationSubmittedAt: coBorrower.verification_submitted_at,
                documents: coBorrowerDocRows.map((d) => ({
                  id: d.id,
                  docType: d.document_type,
                  fileUrl: d.document_url,
                  status: d.status,
                  ocrData: d.ocr_data,
                  uploadedAt: d.uploaded_at,
                })),
                verificationCards: coBorrowerVerificationCards,
                activeRequest: activeCoBorrowerRequest
                  ? {
                      id: activeCoBorrowerRequest.id,
                      attemptNumber: activeCoBorrowerRequest.attempt_number,
                      reason: activeCoBorrowerRequest.reason,
                      status: activeCoBorrowerRequest.status,
                      createdAt: activeCoBorrowerRequest.created_at,
                    }
                  : null,
              }
            : {
                // Dealer hasn't submitted Step 3 yet. Withhold documents,
                // profile, and verification cards so the admin UI shows an
                // "awaiting submission" banner instead of actionable rows.
                id: coBorrower.id,
                gated: true,
                awaitingDealerSubmission: true,
                requestedAt: activeCoBorrowerRequest?.created_at ?? null,
                attemptNumber: activeCoBorrowerRequest?.attempt_number ?? null,
              }
          : null,
      },
    }));
  } catch (error) {
    // Log the full error (including raw SQL / stack) to the server, but
    // never surface raw DB internals to the UI — sanitize via the shared
    // helper which strips `Failed query: …` prefixes and maps known SQL
    // state codes to friendly labels.
    console.error("[Admin Case Review] Error:", error);
    const message = sanitizeDbError(error) || "Failed to fetch case review";
    return NextResponse.json(
      { success: false, error: { message } },
      { status: 500 },
    );
  }
}
