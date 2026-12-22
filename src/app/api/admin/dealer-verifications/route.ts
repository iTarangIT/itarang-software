import { NextResponse } from "next/server";
import { db } from "@/lib/db/index";
import {
  dealerCorrectionRounds,
  dealerOnboardingApplications,
  dealerOnboardingDocuments,
} from "@/lib/db/schema";
import { and, desc, inArray, isNotNull, ne, notInArray, or, sql } from "drizzle-orm";
import { requireDealerValidationReader } from "@/lib/auth/requireSalesHead";
import { classifyApplicationsBatch } from "@/lib/dealer/duplicate-check";
import { type CompanyType, docTypeLabel, requiredDocuments } from "@/lib/whatsapp/checklist";
import { buildLocationHaystack } from "@/lib/dealer/location-haystack";
import { approvalTagsFor } from "@/lib/dealer/approval-tag";
import { inTrontekScope } from "@/lib/trontek/applications";
import { onboardedByMany, onboardedByWords } from "@/lib/onboarding/onboardedBy";
import { executiveContacts, isPlaceholderEmail } from "@/lib/trontek/executiveOptions";

export async function GET() {
  // ID 166 item 11: Sales Head, CEO and Admin see the whole queue; the owner
  // of a dealer account sees only the applications it owns.
  const auth = await requireDealerValidationReader();
  if (!auth.ok) return auth.response;
  const me = auth.user.id;
  const ownOnly =
    auth.scope === "own"
      ? sql`(
          ${dealerOnboardingApplications.salesperson_user_id}::text = ${me}
          OR ${dealerOnboardingApplications.owner_id} = ${me}
          OR EXISTS (
            SELECT 1 FROM account_ownership ao
             WHERE ao.source_application_id = ${dealerOnboardingApplications.id}::text
               AND ao.owner_user_id::text = ${me}
          )
        )`
      : auth.scope === "trontek"
        ? inTrontekScope(auth.trontek)
        : undefined;
  try {
    const applications = await db
      .select({
        id: dealerOnboardingApplications.id,
        companyName: dealerOnboardingApplications.company_name,
        companyType: dealerOnboardingApplications.company_type,
        // E-202 — dealer business type (new | scrap | both); drives the queue's
        // dealer-type badge and filter.
        dealerType: dealerOnboardingApplications.dealer_type,
        gstNumber: dealerOnboardingApplications.gst_number,
        panNumber: dealerOnboardingApplications.pan_number,
        businessAddress: dealerOnboardingApplications.business_address,
        registeredAddress: dealerOnboardingApplications.registered_address,
        providerRawResponse: dealerOnboardingApplications.provider_raw_response,
        dealerCode: dealerOnboardingApplications.dealer_code,
        financeEnabled: dealerOnboardingApplications.finance_enabled,
        onboardingStatus: dealerOnboardingApplications.onboarding_status,
        reviewStatus: dealerOnboardingApplications.review_status,
        agreementStatus: dealerOnboardingApplications.agreement_status,
        dealerAccountStatus: dealerOnboardingApplications.dealer_account_status,
        isBranchDealer: dealerOnboardingApplications.is_branch_dealer,
        submittedAt: dealerOnboardingApplications.submitted_at,
        approvedAt: dealerOnboardingApplications.approved_at,
        approvedBy: dealerOnboardingApplications.approved_by,
        rejectedAt: dealerOnboardingApplications.rejected_at,
        rejectionReason: dealerOnboardingApplications.rejection_reason,
        rejectionRemarks: dealerOnboardingApplications.rejection_remarks,
        updatedAt: dealerOnboardingApplications.updated_at,
        createdAt: dealerOnboardingApplications.created_at,
        city: dealerOnboardingApplications.city,
        state: dealerOnboardingApplications.state,
        pincode: dealerOnboardingApplications.pincode,
        ownerName: dealerOnboardingApplications.owner_name,
        ownerEmail: dealerOnboardingApplications.owner_email,
        salesManagerName: dealerOnboardingApplications.sales_manager_name,
        salesManagerEmail: dealerOnboardingApplications.sales_manager_email,
        salespersonUserId: dealerOnboardingApplications.salesperson_user_id,
        salesManagerMobile: dealerOnboardingApplications.sales_manager_mobile,
        // E-167: collection channel + bot-surfaced verification warnings so the
        // queue can badge WhatsApp-collected applications and flag failed checks.
        source: dealerOnboardingApplications.source,
        onboardingOperatorId: dealerOnboardingApplications.onboarding_operator_id,
        verificationWarnings: dealerOnboardingApplications.verification_warnings,
        waSessionId: dealerOnboardingApplications.wa_session_id,
      })
      .from(dealerOnboardingApplications)
      // Hide rows the dealer never finished. A pure draft (status = "draft"
      // AND submitted_at IS NULL) is in-progress dealer work that admins
      // can't action anyway — including it just produces the misleading
      // "Dealer onboarding must be submitted before approval." alert when
      // an admin opens the row and clicks Approve. Submitted, approved,
      // rejected, and correction_requested rows are still returned.
      .where(
        and(
          or(
            ne(dealerOnboardingApplications.onboarding_status, "draft"),
            isNotNull(dealerOnboardingApplications.submitted_at),
          ),
          // ID 169: a form withdrawn by Undo Mark Won was never submitted —
          // it leaves the queue, the cards and the export.
          sql`NOT (${dealerOnboardingApplications.onboarding_status} = 'withdrawn' AND ${dealerOnboardingApplications.submitted_at} IS NULL)`,
          ownOnly,
        ),
      )
      .orderBy(
        desc(dealerOnboardingApplications.updated_at),
        desc(dealerOnboardingApplications.created_at)
      );

    if (applications.length === 0) {
      return NextResponse.json({ success: true, applications: [] });
    }

    const applicationIds = applications.map((a) => a.id);
    const approvalTags = await approvalTagsFor(applications.map((a) => a.approvedBy));

    // Count DISTINCT document types per application (not raw rows) and ignore
    // superseded / pending_correction history — so the badge matches the unique
    // set of documents the detail page shows, even if a dealer re-sent some.
    const docCounts = await db
      .select({
        applicationId: dealerOnboardingDocuments.application_id,
        count: sql<number>`cast(count(distinct ${dealerOnboardingDocuments.document_type}) as integer)`,
      })
      .from(dealerOnboardingDocuments)
      .where(
        and(
          sql`${dealerOnboardingDocuments.application_id} = ANY(ARRAY[${sql.join(
            applicationIds.map((id) => sql`${id}::uuid`),
            sql`, `
          )}])`,
          notInArray(dealerOnboardingDocuments.doc_status, [
            "superseded",
            "pending_correction",
          ]),
        )
      )
      .groupBy(dealerOnboardingDocuments.application_id);

    // Also gather the DISTINCT document types present per application, to compute
    // which required documents are still missing (WhatsApp onboarding).
    const typeRows = await db
      .select({
        applicationId: dealerOnboardingDocuments.application_id,
        documentType: dealerOnboardingDocuments.document_type,
      })
      .from(dealerOnboardingDocuments)
      .where(
        and(
          sql`${dealerOnboardingDocuments.application_id} = ANY(ARRAY[${sql.join(
            applicationIds.map((id) => sql`${id}::uuid`),
            sql`, `
          )}])`,
          notInArray(dealerOnboardingDocuments.doc_status, [
            "superseded",
            "pending_correction",
          ]),
        )
      );
    const typesByApp = new Map<string, Set<string>>();
    for (const r of typeRows) {
      const set = typesByApp.get(r.applicationId) ?? new Set<string>();
      set.add(r.documentType);
      typesByApp.set(r.applicationId, set);
    }

    // Correction rounds per application (dealer_correction_rounds is the real
    // correction event log; correction_requested_at is never written).
    const roundRows = await db
      .select({
        applicationId: dealerCorrectionRounds.application_id,
        count: sql<number>`cast(count(*) as integer)`,
      })
      .from(dealerCorrectionRounds)
      .where(inArray(dealerCorrectionRounds.application_id, applicationIds))
      .groupBy(dealerCorrectionRounds.application_id);
    const roundCountMap = new Map<string, number>();
    for (const r of roundRows) roundCountMap.set(r.applicationId, Number(r.count) || 0);

    // ID 238: documents the dealer tapped Skip on in the WhatsApp chat, from
    // each dealer's own session (one query for the page).
    const skippedBySession = new Map<string, string[]>();
    const sessionIds = applications.map((a) => a.waSessionId).filter((v): v is string => !!v);
    if (sessionIds.length > 0) {
      try {
        const rows = (await db.execute(sql`
          SELECT id::text AS id, context -> 'skipped' AS skipped
            FROM whatsapp_onboarding_sessions
           WHERE id IN (${sql.join(sessionIds.map((id) => sql`${id}::uuid`), sql`, `)})
             AND jsonb_typeof(context -> 'skipped') = 'array'
        `)) as unknown as Array<{ id: string; skipped: unknown }>;
        for (const r of rows) {
          if (Array.isArray(r.skipped)) {
            skippedBySession.set(r.id, r.skipped.filter((t): t is string => typeof t === "string"));
          }
        }
      } catch (e) {
        console.warn("[dealer-verifications] skipped documents unavailable:", (e as Error)?.message);
      }
    }

    // Build a quick lookup map: applicationId → document count
    const docCountMap = new Map<string, number>();
    for (const row of docCounts) {
      docCountMap.set(row.applicationId, row.count);
    }

    // Batch-classify GSTIN conflicts in a SINGLE accounts query (no N+1).
    // Rows already approved as branches of another account are deliberately
    // kept flagged as `branch` so admins can see the linkage.
    const classificationMap = await classifyApplicationsBatch(
      applications.map((a) => ({
        id: a.id,
        gst_number: a.gstNumber,
        pan_number: a.panNumber,
        business_address: a.businessAddress as string | null,
        dealer_code: a.dealerCode,
      })),
    );

    // 22 Dec 2026: who onboarded it on WhatsApp, shown while no salesperson is set.
    const onboardedBy = await onboardedByMany(applications.map((a) => a.onboardingOperatorId));
    // A Trontek executive picked before their real details were copied: show them, not the placeholder.
    const execContacts = await executiveContacts(
      applications.filter((a) => isPlaceholderEmail(a.salesManagerEmail) || (a.salespersonUserId && !a.salesManagerMobile)).map((a) => a.salespersonUserId),
    );

    // Shape the response for the admin dashboard table
    const formatted = applications.map((item) => {
      const by = item.onboardingOperatorId ? onboardedBy.get(String(item.onboardingOperatorId)) : undefined;
      const ec = item.salespersonUserId ? execContacts.get(String(item.salespersonUserId)) : undefined;
      const docCount = docCountMap.get(item.id) ?? 0;
      const classification = classificationMap.get(item.id);
      const duplicateFlag = classification?.conflict ?? "none";
      const onboardingStatus = (item.onboardingStatus || "draft").toLowerCase();
      const reviewStatus = (item.reviewStatus || "").toLowerCase();

      // Which required documents are still missing (WhatsApp onboarding — the
      // checklist is entity-type specific). For web dealers we don't compute
      // this, since they follow a different document set.
      const isWhatsApp = (item.source || "web").toLowerCase() === "whatsapp";
      const uploadedTypes = typesByApp.get(item.id) ?? new Set<string>();
      const missingDocuments = isWhatsApp
        ? requiredDocuments(item.companyType as CompanyType | null)
            .filter((d) => !uploadedTypes.has(d.type))
            .map((d) => d.label)
        : [];

      // Human-readable document badge value (+ a "N missing" hint when known)
      const documentsLabel =
        docCount === 0
          ? "None uploaded"
          : missingDocuments.length > 0
            ? `${docCount} uploaded · ${missingDocuments.length} missing`
            : `${docCount} uploaded`;

      // Human-readable agreement badge value
      // If finance is not enabled, agreement is not applicable
      // Otherwise, surface the real agreement status from the DB
      const agreementLabel = !item.financeEnabled
        ? "N/A"
        : item.agreementStatus?.trim() || "not_generated";
      const status =
        onboardingStatus === "approved" ||
        onboardingStatus === "rejected" ||
        onboardingStatus === "correction_requested"
          ? onboardingStatus
          : reviewStatus && reviewStatus !== "draft"
            ? reviewStatus
            : onboardingStatus;

      return {
        dealerId: item.id,
        // Use ownerName as the dealer display name; fall back to company name
        dealerName: item.ownerName || item.companyName || "—",
        companyName: item.companyName || "—",
        dealerDisplayName:
          item.ownerName || item.companyName || item.ownerEmail || "—",
        documents: documentsLabel,
        // Names of required documents not yet uploaded (WhatsApp dealers only).
        missingDocuments,
        agreement: agreementLabel,
        // Raw agreement status (lowercased) for the agreement-status filter +
        // CSV. "pending" in the filter maps to: finance-enabled, initiated, and
        // not completed/failed/expired.
        agreementStatus: (item.agreementStatus || "").toLowerCase(),
        // The admin table StatusBadge reads `status` — map from onboardingStatus
        legacyStatus: item.onboardingStatus ?? "draft",
        status,
        // Raw review_status (KYC/document review stage), shown as its own column
        // beside the derived `status`.
        reviewStatus: reviewStatus || null,
        rejectionReason:
          onboardingStatus === "rejected"
            ? item.rejectionReason || item.rejectionRemarks || null
            : null,
        rejectedAt: item.rejectedAt,
        correctionRounds: roundCountMap.get(item.id) ?? 0,
        dealerAccountStatus: (item.dealerAccountStatus || "").toLowerCase(),
        submittedAt: item.submittedAt,
        approvedAt: item.approvedAt,
        // "CEO approved" | "Admin approved" | null (legacy rows without approved_by)
        approvedByTag:
          item.onboardingStatus === "approved" && item.approvedBy
            ? approvalTags.get(item.approvedBy) ?? null
            : null,
        city: item.city || "",
        state: item.state || "",
        pincode: item.pincode || "",
        // Combined location haystack (flat columns + free-text address +
        // submissionSnapshot owner address & GST places) so the
        // state/city/pincode filters work even when the flat columns are empty —
        // which they are for most web/WhatsApp onboarding rows.
        location: buildLocationHaystack({
          city: item.city,
          state: item.state,
          pincode: item.pincode,
          business_address: item.businessAddress,
          registered_address: item.registeredAddress,
          provider_raw_response: item.providerRawResponse,
        }),
        gstNumber: item.gstNumber,
        financeEnabled: item.financeEnabled,
        companyType: item.companyType,
        // Null for applications submitted before E-202 — the UI badges those as
        // "Not specified" rather than hiding them.
        dealerType: item.dealerType || null,
        salesManagerName: item.salesManagerName,
        salesManagerEmail: ec ? ec.email || null : item.salesManagerEmail,
        salesManagerMobile: ec ? item.salesManagerMobile || ec.mobile || null : item.salesManagerMobile,
        onboardedBy: by ? { name: by.name, mobile: by.mobile, detail: onboardedByWords(by) } : null,
        duplicateFlag,
        isBranchDealer: item.isBranchDealer,
        // E-167: 'web' (default) | 'whatsapp'. warningCount drives a red flag on
        // the row so admins notice bot checks that failed/mismatched.
        source: (item.source || "web").toLowerCase(),
        warningCount: Array.isArray(item.verificationWarnings)
          ? item.verificationWarnings.length
          : 0,
        // ID 238: skipped in the chat and still not uploaded.
        skippedDocuments: (item.waSessionId ? skippedBySession.get(item.waSessionId) ?? [] : [])
          .filter((t) => !uploadedTypes.has(t))
          .map((t) => docTypeLabel(t)),
      };
    });

    return NextResponse.json({
      success: true,
      applications: formatted,
    });
  } catch (error: any) {
    console.error("ADMIN DEALER VERIFICATIONS LIST ERROR:", error);

    return NextResponse.json(
      {
        success: false,
        message: "Failed to fetch dealer verifications",
      },
      { status: 500 }
    );
  }
}
