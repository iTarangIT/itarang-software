import { linkOnboardingToLead } from "@/lib/onboarding/linkToLead";
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { createServerClient } from "@supabase/ssr";

import { db } from "@/lib/db/index";
import {
  dealerOnboardingApplications,
  dealerOnboardingDocuments,
} from "@/lib/db/schema";
import { recordLeadCapture } from "@/lib/leads/lead-registry";
import { markDocsSubmitted } from "@/lib/onboarding/leadMilestones";
import { resolveSalesperson, salespersonMobile } from "@/lib/onboarding/salesperson";
import { checkCustomerGstin, GSTIN_CHECK_MESSAGE } from "@/lib/leads/gstin";
import { checkStoredPaths } from "@/lib/onboarding/storedDocuments";
import { getPartnerTag, tagApplication } from "@/lib/trontek/applications";
import { decidePartner, readCompanyChoice } from "@/lib/trontek/companyChoice";
import { hasTrontekTables } from "@/lib/trontek/tables";

type NullableString = string | null;
type SafeRecord = Record<string, unknown>;

function cleanString(value: unknown): NullableString {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function cleanEmail(value: unknown): NullableString {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

function cleanPhone(value: unknown): NullableString {
  if (typeof value !== "string") return null;
  const digits = value.replace(/\D/g, "");
  return digits.length > 0 ? digits : null;
}

function cleanBoolean(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    return normalized === "true" || normalized === "yes";
  }
  return false;
}

function cleanObject(value: unknown): SafeRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as SafeRecord)
    : {};
}

function mergeCookies(from: NextResponse, to: NextResponse) {
  from.cookies.getAll().forEach((cookie) => to.cookies.set(cookie));
}

export async function POST(req: NextRequest) {
  const cookieCollector = new NextResponse();

  try {
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        // Use the getAll/setAll adapter — the deprecated get/set/remove form
        // fails to reassemble Supabase's chunked auth cookie under this
        // @supabase/ssr version, so getUser() returned null and every autosave
        // 401'd silently. setAll still writes onto the cookieCollector so
        // refreshed session cookies ride back out via mergeCookies.
        cookies: {
          getAll() {
            return req.cookies.getAll().map(({ name, value }) => ({
              name,
              value,
            }));
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieCollector.cookies.set({ name, value, ...options })
            );
          },
        },
      }
    );

    const {
      data: { user },
    } = await supabase.auth.getUser();

    // Middleware treats /api/* as public (src/middleware.ts), so enforce auth
    // here. Without this, an unauthenticated caller could hit the ownerEmail /
    // dealerCode fallback lookups below and claim/update another dealer's draft.
    if (!user) {
      const res = NextResponse.json(
        { success: false, message: "Unauthorized" },
        { status: 401 }
      );
      mergeCookies(cookieCollector, res);
      return res;
    }

    const body = await req.json();

    const dealerUserId: string = user.id;
    const dealerCode =
      cleanString(body.dealerCode) ||
      cleanString(body.dealer_id) ||
      cleanString(body.dealerId) ||
      null;

    // Which draft to update. Internal staff onboard several dealers, each its
    // own draft row, so we key on the applicationId the client round-trips —
    // NOT on user.id (which would collapse every dealer onto a single row).
    // A UUID-shaped value is required before we query the uuid PK column.
    const requestedApplicationId =
      cleanString(body.applicationId) ||
      cleanString(body.internalApplicationId) ||
      null;
    const isUuid = (v: string | null): v is string =>
      !!v &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
    const targetApplicationId = isUuid(requestedApplicationId)
      ? requestedApplicationId
      : null;

    // Last wizard step (1–6) so a resumed draft reopens where the user left off.
    const draftStepRaw = Number(body.draftStep ?? body.step);
    const draftStep =
      Number.isFinite(draftStepRaw) && draftStepRaw >= 1 && draftStepRaw <= 6
        ? Math.floor(draftStepRaw)
        : null;

    const companyName = cleanString(body.companyName);
    const companyType = cleanString(body.companyType);
    const dealerType = cleanString(body.dealerType);
    const gstNumber = cleanString(body.gstNumber);
    const panNumber = cleanString(body.panNumber);

    const businessAddress = cleanObject(body.businessAddress);
    const registeredAddress = cleanObject(body.registeredAddress);
    const financeEnabled = cleanBoolean(body.financeEnabled);

    // The final onboarding/review status is computed AFTER we look up the
    // existing row, so a draft autosave cannot regress a row that the dealer
    // already submitted (or that the admin moved to correction_requested /
    // rejected). See the computation block after the `existing` query below.
    const isExplicitSubmission = body.onboardingStatus === "submitted";

    // ID 62: a submission through this route gets the same GSTIN check as
    // /api/dealer/onboarding/submit (shape, check digit, never iTarang's own).
    // A draft autosave keeps what is typed — the dealer may be mid-entry — and
    // is checked again on submit and at approval.
    if (isExplicitSubmission && gstNumber) {
      const gst = checkCustomerGstin(gstNumber);
      if (gst !== "ok") {
        return NextResponse.json({ success: false, message: GSTIN_CHECK_MESSAGE[gst] }, { status: 400 });
      }
    }

    const ownerName = cleanString(body.ownerName);
    const ownerPhone = cleanPhone(body.ownerPhone);
    const ownerEmail = cleanEmail(body.ownerEmail);

    // ── Landline (optional) ──────────────────────────────────────────────────
    const ownerLandline = cleanPhone(body.ownerLandline) || null;
    // ────────────────────────────────────────────────────────────────────────

    const bankName = cleanString(body.bankName);
    const accountNumber = cleanString(body.accountNumber);
    const beneficiaryName = cleanString(body.beneficiaryName);
    const ifscCode = cleanString(body.ifscCode);

    // Distinguish "client explicitly sent a (possibly empty) documents list"
    // from "client omitted documents entirely" — the former is a replace; the
    // latter must NOT touch existing document rows.
    const documentsProvided = Array.isArray(body.documents);
    const documents: SafeRecord[] = documentsProvided
      ? (body.documents as SafeRecord[])
      : [];

    const agreementConfig = cleanObject(body.agreement);

    const salesManager =
      cleanObject(agreementConfig["salesManager"]) ||
      cleanObject(body["salesManager"]);

    const itarangSignatory1 =
      cleanObject(agreementConfig["itarangSignatory1"]) ||
      cleanObject(body["itarangSignatory1"]);

    const itarangSignatory2 =
      cleanObject(agreementConfig["itarangSignatory2"]) ||
      cleanObject(body["itarangSignatory2"]);

    // ID 66 (E-321): the salesperson is picked from a dropdown and arrives as a
    // user id. Name, email and mobile then come from that user's row — the
    // wizard no longer collects them — so the agreement, the emails and the
    // exports that read the typed columns keep working.
    const salesperson = await resolveSalesperson(cleanString(salesManager["userId"]));

    const salesManagerName = salesperson
      ? salesperson.name
      : cleanString(salesManager["name"] ?? salesManager["salesManagerName"]);

    const salesManagerEmail = salesperson
      ? cleanEmail(salesperson.email)
      : cleanEmail(
          salesManager["email"] ??
            salesManager["emailId"] ??
            salesManager["salesManagerEmail"]
        );

    const salesManagerMobile = salesperson
      ? salespersonMobile(salesperson.phone)
      : cleanPhone(
          salesManager["mobile"] ??
            salesManager["phone"] ??
            salesManager["contactNumber"] ??
            salesManager["salesManagerMobile"]
        );

    if (salesperson) {
      agreementConfig["salesManager"] = {
        ...salesManager,
        userId: salesperson.id,
        name: salesManagerName,
        email: salesManagerEmail ?? "",
        mobile: salesManagerMobile ?? "",
      };
    }

    const itarangSignatory1Name = cleanString(itarangSignatory1["name"]);
    const itarangSignatory1Email = cleanEmail(itarangSignatory1["email"]);
    const itarangSignatory1Mobile = cleanPhone(itarangSignatory1["mobile"]);

    const itarangSignatory2Name = cleanString(itarangSignatory2["name"]);
    const itarangSignatory2Email = cleanEmail(itarangSignatory2["email"]);
    const itarangSignatory2Mobile = cleanPhone(itarangSignatory2["mobile"]);

    console.log("SAVE ROUTE AUTH USER ID:", dealerUserId);
    console.log("SAVE ROUTE COMPANY NAME:", companyName);
    console.log("SAVE ROUTE EXPLICIT SUBMISSION:", isExplicitSubmission);

    if (!companyName) {
      const res = NextResponse.json(
        { success: false, message: "Company name is required" },
        { status: 400 }
      );
      mergeCookies(cookieCollector, res);
      return res;
    }

    if (isExplicitSubmission) {
      if (!ownerName) {
        const res = NextResponse.json(
          { success: false, message: "Primary contact name is required before submission" },
          { status: 400 }
        );
        mergeCookies(cookieCollector, res);
        return res;
      }

      if (!ownerPhone) {
        const res = NextResponse.json(
          { success: false, message: "Primary contact phone is required before submission" },
          { status: 400 }
        );
        mergeCookies(cookieCollector, res);
        return res;
      }

      if (!ownerEmail) {
        const res = NextResponse.json(
          { success: false, message: "Primary contact email is required before submission" },
          { status: 400 }
        );
        mergeCookies(cookieCollector, res);
        return res;
      }
    }

    let application: typeof dealerOnboardingApplications.$inferSelect | null = null;

    // Resolve the specific draft the client is editing by its applicationId.
    // Ownership guard: a row already claimed by a *different* user must not be
    // writable here (prevents one dealer hijacking another's draft). Rows with
    // no owner yet (created by lead-conversion, E-127) or owned by this caller
    // are fine to resume/claim. When no applicationId is supplied — or it
    // points at a row that no longer exists — we fall through and INSERT a
    // fresh draft, so "start a new dealer" always begins a new row.
    if (targetApplicationId) {
      const existing = await db
        .select()
        .from(dealerOnboardingApplications)
        .where(eq(dealerOnboardingApplications.id, targetApplicationId))
        .limit(1);

      if (existing.length > 0) {
        const row = existing[0];
        if (row.dealer_user_id && row.dealer_user_id !== dealerUserId) {
          const res = NextResponse.json(
            { success: false, message: "This onboarding draft belongs to another user." },
            { status: 403 }
          );
          mergeCookies(cookieCollector, res);
          return res;
        }
        application = row;
      }
    }

    // ID 169: a form withdrawn by Undo Mark Won is closed. Saving it from an
    // invite link sent before the undo would bring it back as a live
    // onboarding for a lead that is no longer Won. (Submit refuses it too.)
    if (application && application.onboarding_status === "withdrawn") {
      const res = NextResponse.json(
        {
          success: false,
          message: "This onboarding was withdrawn by iTarang. Please contact your iTarang sales contact for a new link.",
        },
        { status: 409 },
      );
      mergeCookies(cookieCollector, res);
      return res;
    }

    if (application && application.onboarding_status === "approved") {
      // Don't modify approved applications via auto-save.
      // Return success silently so the frontend doesn't show an error.
      const res = NextResponse.json({
        success: true,
        data: { applicationId: application.id, onboardingStatus: "approved" },
        message: "Application already approved.",
      });
      mergeCookies(cookieCollector, res);
      return res;
    }

    // A draft autosave must NEVER regress a row that the dealer already
    // submitted, or that the admin moved to correction_requested / rejected —
    // otherwise the admin queue shows the row as "pending admin review" while
    // the approve endpoint rejects it for `onboarding_status !== "submitted"`.
    // Only an explicit submission (body.onboardingStatus === "submitted")
    // promotes a draft to submitted; anything else preserves the prior state.
    const previousOnboardingStatus = application?.onboarding_status ?? null;
    const previousReviewStatus = application?.review_status ?? null;

    const onboardingStatus = isExplicitSubmission
      ? "submitted"
      : previousOnboardingStatus && previousOnboardingStatus !== "draft"
        ? previousOnboardingStatus
        : "draft";

    const reviewStatus =
      onboardingStatus === "submitted"
        ? "pending_admin_review"
        : previousReviewStatus && previousReviewStatus !== "draft"
          ? previousReviewStatus
          : "draft";

    // Transitioning to submitted (or an explicit agreement regen request)
    // should reset the Digio workflow. On a plain draft autosave we must
    // preserve the live provider document — otherwise every keystroke would
    // blow away the signing URL, requestId, and stamp/completion status
    // of an in-flight agreement.
    const isSubmissionTransition = onboardingStatus === "submitted";
    const shouldResetProviderWorkflow =
      isSubmissionTransition ||
      cleanString(agreementConfig["regenerate"]) === "true";

    // Shared fields including ownerLandline
    const sharedFields = {
      dealer_code: dealerCode,
      company_name: companyName,
      company_type: companyType,
      dealer_type: dealerType,
      gst_number: gstNumber,
      pan_number: panNumber,
      business_address: businessAddress ? JSON.stringify(businessAddress) : null,
      registered_address: registeredAddress ? JSON.stringify(registeredAddress) : null,
      finance_enabled: financeEnabled,
      onboarding_status: onboardingStatus,
      review_status: reviewStatus,
      ...(draftStep !== null ? { draft_step: draftStep } : {}),
      owner_name: ownerName,
      owner_phone: ownerPhone,
      owner_email: ownerEmail,
      owner_landline: ownerLandline,   // ← new field
      bank_name: bankName,
      account_number: accountNumber,
      beneficiary_name: beneficiaryName,
      ifsc_code: ifscCode,
      sales_manager_name: salesManagerName,
      sales_manager_email: salesManagerEmail,
      sales_manager_mobile: salesManagerMobile,
      // Only ever set, never cleared, by an autosave: an Admin may have picked
      // the salesperson at verification, and a later save must not undo it.
      ...(salesperson ? { salesperson_user_id: salesperson.id } : {}),
      itarang_signatory_1_name: itarangSignatory1Name,
      itarang_signatory_1_email: itarangSignatory1Email,
      itarang_signatory_1_mobile: itarangSignatory1Mobile,
      itarang_signatory_2_name: itarangSignatory2Name,
      itarang_signatory_2_email: itarangSignatory2Email,
      itarang_signatory_2_mobile: itarangSignatory2Mobile,
      // Merge — never replace — the jsonb provider_raw_response. The dealer
      // submit route writes the full `submissionSnapshot` (owner residential
      // address, bank branch/account type, GST places of business) under this
      // same column; a naive `{ agreement }` replace here wiped that snapshot
      // whenever an autosave fired after submission, so the admin verification
      // page rendered those fields as "Not available / MISSING". Keep every
      // existing key (submissionSnapshot, source, …) and update only agreement.
      provider_raw_response: {
        ...cleanObject(application?.provider_raw_response),
        agreement: agreementConfig,
      },
      last_action_timestamp: new Date(),
    };

    if (application) {
      const updatePayload: Record<string, unknown> = {
        ...sharedFields,
        dealer_user_id: dealerUserId || application.dealer_user_id,
        submitted_at: isSubmissionTransition ? new Date() : application.submitted_at,
        updated_at: new Date(),
      };

      if (shouldResetProviderWorkflow) {
        updatePayload.agreementStatus = "not_generated";
        updatePayload.providerSigningUrl = null;
        updatePayload.providerDocumentId = null;
        updatePayload.requestId = null;
        updatePayload.stampStatus = "pending";
        updatePayload.completionStatus = "pending";
      } else {
        // Autosave on a draft: keep whatever Digio state the row already has.
        updatePayload.agreementStatus =
          (typeof agreementConfig["agreementStatus"] === "string" &&
            agreementConfig["agreementStatus"]) ||
          application.agreement_status ||
          "not_generated";
      }

      const updatedApplications = await db
        .update(dealerOnboardingApplications)
        .set(updatePayload)
        .where(eq(dealerOnboardingApplications.id, application.id))
        .returning();

      application = updatedApplications[0] ?? null;
    } else {
      const insertedApplications = await db
        .insert(dealerOnboardingApplications)
        .values({
          ...sharedFields,
          dealer_user_id: dealerUserId,
          submitted_at: onboardingStatus === "submitted" ? new Date() : null,
          agreement_status: "not_generated",
          // New rows start in the "pending" workflow states — these were
          // previously in sharedFields but were moved out so autosave on
          // existing rows doesn't overwrite live Digio state.
          stamp_status: "pending",
          completion_status: "pending",
        })
        .returning();

      application = insertedApplications[0] ?? null;
    }

    if (!application) {
      const res = NextResponse.json(
        { success: false, message: "Failed to create or update onboarding application" },
        { status: 500 }
      );
      mergeCookies(cookieCollector, res);
      return res;
    }

    // E-410: is this Trontek's? Best-effort: an error here must not answer 500,
    // or the form would lose the draft id and insert a second draft.
    const choice = readCompanyChoice(body);
    let isPartner = choice?.company === "trontek";
    try {
      const tag = await getPartnerTag(application.id);
      const decided = decidePartner({ choice, status: previousOnboardingStatus, tagged: !!tag });
      isPartner = decided.partner;
      if (decided.mayChange && (await hasTrontekTables())) {
        await tagApplication(db, {
          applicationId: application.id,
          partner: isPartner,
          code: choice?.code ?? null,
          channel: "web",
          by: dealerUserId,
        });
      }
    } catch (err) {
      console.error("[dealer-onboarding/save] company choice not saved:", err);
    }

    // ID 67 / P1-4: link this onboarding to its lead by phone. The phone is
    // typed partway through the wizard, so every save tries until it links
    // (an already-linked application returns at once). Never throws.
    // Not for a Trontek dealer: an iTarang lead must not get the credit.
    if (!isPartner) await linkOnboardingToLead(application.id);

    // ID 84.2: the submission transition stamps the lead's "docs submitted"
    // milestone (first submission only; autosaves of a draft do not).
    // Best-effort — never throws.
    if (onboardingStatus === "submitted") {
      await markDocsSubmitted(application.id);
    }

    // E-179 central registry. Autosave fires on every wizard step, so wait for
    // the first save that actually carries an identity; the unique
    // (source_table, source_id) index turns every later attempt into a no-op.
    if (!isPartner && (ownerName || companyName || ownerPhone)) {
      await recordLeadCapture({
        leadType: "dealer",
        name: ownerName || companyName,
        phone: ownerPhone,
        sourceChannel: "web",
        sourceTable: "dealer_onboarding_applications",
        sourceId: application.id,
      });
    }

    // Only replace documents when the client explicitly sent a documents
    // array. Omitting the field must leave existing rows untouched —
    // otherwise any partial save (e.g. company-name edit) would wipe every
    // uploaded KYC file for the applicationId.
    //
    // ID 166-B: the form re-sends a stored path for a file uploaded on an
    // earlier visit. Check every path BEFORE the replace: this draft's own
    // document or a fresh form upload only — a path naming another
    // application's file aborts the document update (text is still saved).
    // The stored URL is derived here, never taken from the browser.
    let documentUrlFor: ((bucket: string, key: string) => string) | null = null;
    if (documentsProvided && documents.length > 0) {
      const check = await checkStoredPaths(
        application.id,
        documents
          .filter(
            (doc) =>
              typeof doc["bucketName"] === "string" &&
              typeof doc["storagePath"] === "string"
          )
          .map((doc) => ({
            bucketName: String(doc["bucketName"]),
            storagePath: String(doc["storagePath"]),
          })),
      );
      if (check.ok) {
        documentUrlFor = check.urlFor;
      } else {
        console.warn(
          "[dealer-onboarding/save] refused a document path not belonging to",
          application.id
        );
      }
    }
    const replaceDocuments =
      documentsProvided && (documents.length === 0 || documentUrlFor !== null);

    if (replaceDocuments) {
      await db
        .delete(dealerOnboardingDocuments)
        .where(eq(dealerOnboardingDocuments.application_id, application.id));
    }

    if (replaceDocuments && documentUrlFor && documents.length > 0) {
      const urlFor = documentUrlFor;
      const validDocuments = documents
        .filter((doc) => {
          return (
            typeof doc["documentType"] === "string" &&
            typeof doc["bucketName"] === "string" &&
            typeof doc["storagePath"] === "string" &&
            typeof doc["fileName"] === "string"
          );
        })
        .map((doc) => ({
          application_id: application!.id,
          document_type: String(doc["documentType"]),
          bucket_name: String(doc["bucketName"]),
          storage_path: String(doc["storagePath"]),
          file_name: String(doc["fileName"]),
          file_url: urlFor(String(doc["bucketName"]), String(doc["storagePath"])),
          mime_type: typeof doc["mimeType"] === "string" ? doc["mimeType"] : null,
          file_size: typeof doc["fileSize"] === "number" ? doc["fileSize"] : null,
          uploaded_by: dealerUserId,
          doc_status: typeof doc["docStatus"] === "string" ? doc["docStatus"] : "uploaded",
          verification_status:
            typeof doc["verificationStatus"] === "string"
              ? doc["verificationStatus"]
              : "pending",
          metadata:
            doc["metadata"] &&
            typeof doc["metadata"] === "object" &&
            !Array.isArray(doc["metadata"])
              ? (doc["metadata"] as Record<string, unknown>)
              : {},
        }));

      if (validDocuments.length > 0) {
        await db.insert(dealerOnboardingDocuments).values(validDocuments);
      }
    }

    const res = NextResponse.json({ success: true, application });
    mergeCookies(cookieCollector, res);
    return res;
  } catch (error: any) {
    console.error("SAVE ONBOARDING ERROR FULL:", error);
    console.error("SAVE ONBOARDING ERROR MESSAGE:", error?.message);
    console.error("SAVE ONBOARDING ERROR CAUSE:", error?.cause);

    const res = NextResponse.json(
      {
        success: false,
        message:
          error?.cause?.message ||
          error?.message ||
          "Failed to save onboarding application",
      },
      { status: 500 }
    );
    mergeCookies(cookieCollector, res);
    return res;
  }
}