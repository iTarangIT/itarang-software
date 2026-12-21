import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { DEALER_AGREEMENT_EXPIRE_IN_DAYS } from "@/lib/agreement/constants";
import { eq } from "drizzle-orm";
import {
  dealerAgreementSigners,
  dealerOnboardingApplications,
  whatsappMessages,
} from "@/lib/db/schema";
import {
  insertAgreementEvent,
  insertAgreementSigners,
} from "@/lib/agreement/tracking";
import { mergeProviderRawResponse } from "@/lib/agreement/providerRaw";
import { backfillMissingAgreementFields } from "@/lib/agreement/document-backfill";
import { defaultDealerDesignation } from "@/lib/onboarding/dealer-address";
import {
  companyAddressParts,
  resolveScheduleThreeDefaults,
} from "@/lib/onboarding/agreement-defaults";
import { resolveAccountType } from "@/lib/onboarding/account-type";
import { isMaskedPhone, resolveOwnerPhone } from "@/lib/onboarding/owner-phone";
import { requireDealerVerifier } from "@/lib/auth/requireSalesHead";
import { usesManualAgreement } from "@/lib/dealer/dealer-capabilities";
import { getPartnerTag } from "@/lib/trontek/applications";
import { dealerTypeLabel } from "@/lib/dealer/dealer-type";
import { getAdapter } from "@/lib/whatsapp";
import { sendPdf } from "@/lib/whatsapp/sendPdf";
import { POST as createDigioAgreement } from "@/app/api/integrations/digio/create-agreement/route";
import { extractStampCertificateIds } from "@/lib/digio/parse-status";
import { notifyDealerAgreementInitiated } from "@/lib/notifications/events";

type AgreementParty = {
  name?: string | null;
  designation?: string | null;
  email?: string | null;
  mobile?: string | null;
  address?: string | null;
  signingMethod?: string | null;
};

type AgreementConfig = {
  agreementName?: string | null;
  agreementVersion?: string | null;
  dateOfSigning?: string | null;
  mouDate?: string | null;
  financierName?: string | null;

  dealerSignerName?: string | null;
  dealerSignerDesignation?: string | null;
  dealerSignerEmail?: string | null;
  dealerSignerPhone?: string | null;
  dealerSigningMethod?: string | null;

  financierSignatory?: AgreementParty | null;
  itarangSignatory1?: AgreementParty | null;
  itarangSignatory2?: AgreementParty | null;

  signingOrder?: string[] | null;

  isOemFinancing?: boolean;
  vehicleType?: string | null;
  manufacturer?: string | null;
  brand?: string | null;
  statePresence?: string | null;
};

type RequestBody = {
  agreementConfig?: AgreementConfig;
};

function cleanString(value: unknown) {
  if (typeof value !== "string") return "";
  return value.trim();
}

function normalizePhone(value: unknown) {
  return String(value || "").replace(/[^\d]/g, "");
}

function isValidEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isValidPhone(value: string) {
  const digits = normalizePhone(value);
  return digits.length >= 10 && digits.length <= 15;
}

function mapSigningMethod(method?: string | null) {
  const safe = cleanString(method).toLowerCase();

  if (safe === "aadhaar_esign") return "aadhaar_esign";
  if (safe === "electronic_signature") return "electronic_signature";
  if (safe === "dsc_signature") return "dsc_signature";

  return "aadhaar_esign";
}

function buildSigner(params: {
  name?: string | null;
  email?: string | null;
  mobile?: string | null;
  reason: string;
  signingMethod?: string | null;
}) {
  const name = cleanString(params.name);
  const email = cleanString(params.email);
  const mobile = normalizePhone(params.mobile);

  if (!name) return null;
  if (!email || !isValidEmail(email)) return null;
  if (!mobile || !isValidPhone(mobile)) return null;

  return {
    name,
    email,
    mobile,
    reason: params.reason,
    signingMethod: mapSigningMethod(params.signingMethod),
  };
}

function pickFirstString(...values: unknown[]) {
  for (const value of values) {
    const safe = cleanString(value);
    if (safe) return safe;
  }
  return null;
}

function extractProviderDocumentId(data: any) {
  return pickFirstString(
    data?.providerDocumentId,
    data?.provider_document_id,
    data?.documentId,
    data?.document_id,
    data?.id,
    data?.agreement_id,
    data?.agreement?.id,
    data?.agreement?.documentId,
    data?.agreement?.document_id,
    data?.raw?.documentId,
    data?.raw?.document_id,
    data?.raw?.id
  );
}

function extractRequestId(data: any) {
  return pickFirstString(
    data?.requestId,
    data?.request_id,
    data?.id,
    data?.agreement?.requestId,
    data?.agreement?.request_id,
    data?.agreement?.id,
    data?.raw?.requestId,
    data?.raw?.request_id,
    data?.raw?.id
  );
}

function extractSigningUrl(data: any) {
  return pickFirstString(
    data?.signingUrl,
    data?.signing_url,
    data?.providerSigningUrl,
    data?.provider_signing_url,
    data?.authentication_url,
    data?.authenticationUrl,
    data?.agreement?.signing_url,
    data?.agreement?.provider_signing_url,
    data?.agreement?.authentication_url,
    data?.raw?.signing_url,
    data?.raw?.authentication_url,
    data?.signing_parties?.[0]?.authentication_url,
    data?.signing_parties?.[0]?.authenticationUrl,
    data?.signing_parties?.[0]?.sign_url,
    data?.signing_parties?.[0]?.signUrl,
    data?.raw?.signing_parties?.[0]?.authentication_url,
    data?.raw?.signing_parties?.[0]?.authenticationUrl,
    data?.raw?.signing_parties?.[0]?.sign_url,
    data?.raw?.signing_parties?.[0]?.signUrl
  );
}

function extractStampStatus(data: any) {
  return pickFirstString(
    data?.stampStatus,
    data?.stamp_status,
    data?.agreement?.stamp_status,
    data?.raw?.stamp_status
  );
}

function extractAgreementStatus(data: any) {
  return (
    pickFirstString(
      data?.agreementStatus,
      data?.agreement_status,
      data?.status,
      data?.agreement?.agreement_status,
      data?.agreement?.status,
      data?.raw?.agreement_status,
      data?.raw?.status
    ) || "requested"
  );
}

function extractSignerUrls(data: any) {
  if (Array.isArray(data?.signerUrls)) return data.signerUrls;
  if (Array.isArray(data?.signer_urls)) return data.signer_urls;
  if (Array.isArray(data?.signers)) return data.signers;
  if (Array.isArray(data?.signing_parties)) return data.signing_parties;
  if (Array.isArray(data?.raw?.signerUrls)) return data.raw.signerUrls;
  if (Array.isArray(data?.raw?.signer_urls)) return data.raw.signer_urls;
  if (Array.isArray(data?.raw?.signers)) return data.raw.signers;
  if (Array.isArray(data?.raw?.signing_parties)) return data.raw.signing_parties;
  return [];
}

function normalizeSignerStatus(value: unknown) {
  const safe = cleanString(value).toLowerCase();

  if (!safe) return "sent";
  if (safe === "requested") return "sent";
  if (safe === "sequenced") return "sent";

  return safe;
}

function getSignerUrl(item: any) {
  return (
    pickFirstString(
      item?.authenticationUrl,
      item?.authentication_url,
      item?.providerSigningUrl,
      item?.provider_signing_url,
      item?.signUrl,
      item?.sign_url,
      item?.url
    ) || null
  );
}

type ExistingSignerRow = {
  signer_name?: string | null;
  signer_email?: string | null;
  signer_mobile?: string | null;
  signing_method?: string | null;
  created_at?: Date | string;
};

// Fill a signer party's missing name/email/mobile from a previously-saved
// dealer_agreement_signers row. Values present in the incoming config always
// win; the existing row only backfills blanks.
function hydrateParty(
  party: AgreementParty | null | undefined,
  existing: ExistingSignerRow | undefined
): AgreementParty | null {
  if (!existing) return party ?? null;
  return {
    ...(party || {}),
    name: cleanString(party?.name) || existing.signer_name || "",
    email: cleanString(party?.email) || existing.signer_email || "",
    mobile: normalizePhone(party?.mobile) || existing.signer_mobile || "",
    signingMethod:
      cleanString(party?.signingMethod) ||
      existing.signing_method ||
      "aadhaar_esign",
  };
}

// Same as hydrateParty but keeps the optional iTarang signer 2 null when there
// is neither incoming data nor a saved row — so we don't fabricate a 3rd signer.
function hydrateOptionalParty(
  party: AgreementParty | null | undefined,
  existing: ExistingSignerRow | undefined
): AgreementParty | null {
  const started = !!(party?.name || party?.email || party?.mobile);
  if (!started && !existing) return null;
  return hydrateParty(party, existing);
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ dealerId: string }> }
) {
  const auth = await requireDealerVerifier((await params).dealerId);
  if (!auth.ok) return auth.response;
  try {
    const { dealerId } = await params;

    let body: RequestBody = {};
    try {
      body = (await req.json()) as RequestBody;
    } catch {
      body = {};
    }

    const applicationRows = await db
      .select()
      .from(dealerOnboardingApplications)
      .where(eq(dealerOnboardingApplications.id, dealerId))
      .limit(1);

    const application = applicationRows[0];

    if (!application) {
      return NextResponse.json(
        { success: false, message: "Application not found" },
        { status: 404 }
      );
    }

    // E-225 — scrap and new+scrap dealers sign on paper. There is no scrap
    // agreement template to generate, and sending them through Digio would
    // e-sign the NEW-battery finance agreement, i.e. bind them to the wrong
    // contract. Checked before finance_enabled because a scrap dealer usually
    // has finance off, and "finance not enabled" would be a misleading reason.
    if (usesManualAgreement(application.dealer_type)) {
      return NextResponse.json(
        {
          success: false,
          message:
            `${dealerTypeLabel(application.dealer_type)} agreements are signed manually — ` +
            "upload the signed copy instead of initiating an e-sign.",
        },
        { status: 400 }
      );
    }

    if (!application.finance_enabled) {
      return NextResponse.json(
        {
          success: false,
          message:
            "Agreement can only be initiated for finance-enabled applications.",
        },
        { status: 400 }
      );
    }

    const isWhatsappDealer =
      String(application.source || "").toLowerCase() === "whatsapp";

    const currentAgreementStatus = String(
      application.agreement_status || ""
    ).toLowerCase();

    const canInitiateStatuses = ["", "not_generated", "failed", "expired"];

    if (!canInitiateStatuses.includes(currentAgreementStatus)) {
      return NextResponse.json(
        {
          success: false,
          message:
            "Agreement already exists for this application. Use refresh or re-initiate only after failed or expired state.",
        },
        { status: 400 }
      );
    }

    const agreement = body.agreementConfig;

    if (!agreement) {
      return NextResponse.json(
        {
          success: false,
          message:
            "agreementConfig is required in request body. Admin initiation needs full Step 5 agreement data.",
        },
        { status: 400 }
      );
    }

    // Recover signer details from previously-saved agreement signers when the
    // saved agreement config (provider_raw_response.agreement) is incomplete.
    // The admin "Initiate / Re-initiate" button rebuilds the signer payload
    // from that config; for some applications it's missing the dealer / iTarang
    // signer fields even though a prior initiation already persisted full signer
    // rows in dealer_agreement_signers (the Agreement Tracking Table). Without
    // this fallback, re-initiation 400s with "Dealer and iTarang Signer 1 must
    // have valid name, email, and phone" even though the data exists and the
    // signers were already sent.
    const existingSignerRows = await db
      .select()
      .from(dealerAgreementSigners)
      .where(eq(dealerAgreementSigners.application_id, application.id));

    const existingSignerByRole = new Map<
      string,
      (typeof existingSignerRows)[number]
    >();
    for (const rowSigner of existingSignerRows) {
      const prior = existingSignerByRole.get(rowSigner.signer_role);
      if (
        !prior ||
        new Date(rowSigner.created_at).getTime() >
          new Date(prior.created_at).getTime()
      ) {
        existingSignerByRole.set(rowSigner.signer_role, rowSigner);
      }
    }

    const dealerExisting = existingSignerByRole.get("dealer");
    const itarang1Existing = existingSignerByRole.get("itarang_signatory_1");
    const itarang2Existing = existingSignerByRole.get("itarang_signatory_2");

    // For WhatsApp-onboarded dealers there is no web Step-5 agreement config, so
    // the incoming dealerSigner* fields are blank. Fall back to the application's
    // owner contact (owner_name/email/phone) — captured during the WhatsApp flow —
    // so the dealer signer is always valid without forcing a manual re-entry.
    const hydratedAgreement: AgreementConfig = {
      ...agreement,
      dealerSignerName:
        cleanString(agreement.dealerSignerName) ||
        dealerExisting?.signer_name ||
        cleanString(application.owner_name) ||
        "",
      dealerSignerEmail:
        cleanString(agreement.dealerSignerEmail) ||
        dealerExisting?.signer_email ||
        cleanString(application.owner_email) ||
        "",
      // owner_phone may hold a MASKED value read off the Udyam certificate
      // ("98*****366" → "98366" after stripping) — resolveOwnerPhone rejects
      // that and recovers the real number from wa_phone when it matches.
      dealerSignerPhone:
        normalizePhone(agreement.dealerSignerPhone) ||
        dealerExisting?.signer_mobile ||
        resolveOwnerPhone(application.owner_phone, application.wa_phone) ||
        "",
      dealerSigningMethod:
        cleanString(agreement.dealerSigningMethod) ||
        dealerExisting?.signing_method ||
        "aadhaar_esign",
      itarangSignatory1: hydrateParty(
        agreement.itarangSignatory1,
        itarang1Existing
      ),
      itarangSignatory2: hydrateOptionalParty(
        agreement.itarangSignatory2,
        itarang2Existing
      ),
    };

    // E-410: messages only. The signer "reason" below is matched as text by
    // sync-signers.ts, so it stays the same for both companies.
    const firm = (await getPartnerTag(application.id)) ? "Trontek" : "iTarang";

    const dealerSigner = buildSigner({
      name: hydratedAgreement.dealerSignerName,
      email: hydratedAgreement.dealerSignerEmail,
      mobile: hydratedAgreement.dealerSignerPhone,
      reason: "dealer signer",
      signingMethod: hydratedAgreement.dealerSigningMethod || "aadhaar_esign",
    });

    const itarangSigner1 = buildSigner({
      name: hydratedAgreement.itarangSignatory1?.name,
      email: hydratedAgreement.itarangSignatory1?.email,
      mobile: hydratedAgreement.itarangSignatory1?.mobile,
      reason: "iTarang signer 1",
      signingMethod:
        hydratedAgreement.itarangSignatory1?.signingMethod || "aadhaar_esign",
    });

    const itarangSigner2 = buildSigner({
      name: hydratedAgreement.itarangSignatory2?.name,
      email: hydratedAgreement.itarangSignatory2?.email,
      mobile: hydratedAgreement.itarangSignatory2?.mobile,
      reason: "iTarang signer 2",
      signingMethod:
        hydratedAgreement.itarangSignatory2?.signingMethod || "aadhaar_esign",
    });

    if (!dealerSigner || !itarangSigner1) {
      const maskedOwnerPhone =
        !dealerSigner &&
        !hydratedAgreement.dealerSignerPhone &&
        isMaskedPhone(application.owner_phone);
      return NextResponse.json(
        {
          success: false,
          message: maskedOwnerPhone
            ? `The dealer owner's phone on file is masked (${application.owner_phone}) — ` +
              "it was read from a document that hides the number. Use Edit on " +
              "Section 1 to enter the owner's full 10-digit mobile, then initiate again."
            : `Dealer and ${firm} Signer 1 must have valid name, email, and phone.`,
          debug: {
            dealerSigner,
            itarangSigner1,
          },
        },
        { status: 400 }
      );
    }

    // E-175 — Aadhaar signer-match enforcement (no sign mismatch). When the
    // dealer signs via Aadhaar eSign, the Aadhaar actually used to sign is
    // matched (last 4 digits, all Digio exposes) against the owner's captured
    // Aadhaar at signing time (lib/agreement/sync-signers.ts). That match is
    // impossible when we never captured the owner's Aadhaar — the gate would
    // silently pass ANY signer's Aadhaar. So block initiation until the owner's
    // 12-digit Aadhaar is on file, guaranteeing every Aadhaar-eSigned dealer
    // agreement can be verified against the owner's Aadhaar card.
    const dealerOwnerAadhaar = String(application.owner_aadhaar_no || "").replace(
      /\D/g,
      ""
    );
    if (
      dealerSigner.signingMethod === "aadhaar_esign" &&
      dealerOwnerAadhaar.length !== 12
    ) {
      return NextResponse.json(
        {
          success: false,
          message:
            "Owner Aadhaar is not on file, so the dealer's Aadhaar e-sign can't be " +
            "matched against the Aadhaar card. Capture the owner's 12-digit Aadhaar " +
            "(re-upload the Owner Aadhaar document) before initiating the agreement, " +
            "or switch the dealer's signing method off Aadhaar eSign.",
        },
        { status: 400 }
      );
    }

    const signer2Started =
      !!hydratedAgreement.itarangSignatory2?.name ||
      !!hydratedAgreement.itarangSignatory2?.email ||
      !!hydratedAgreement.itarangSignatory2?.mobile;

    if (signer2Started && !itarangSigner2) {
      return NextResponse.json(
        {
          success: false,
          message:
            `${firm} Signer 2 is optional, but if provided, all fields must be valid.`,
        },
        { status: 400 }
      );
    }

    const signers = [dealerSigner, itarangSigner1];

    if (itarangSigner2) {
      signers.push(itarangSigner2);
    }

    const finalSigningOrder =
      agreement.signingOrder && agreement.signingOrder.length > 0
        ? agreement.signingOrder
        : itarangSigner2
          ? ["dealer", "itarang_1", "itarang_2"]
          : ["dealer", "itarang_1"];

    // Owner residential address, bank branch and account type are NOT columns —
    // they live in provider_raw_response.submissionSnapshot.ownership. The GST
    // Principal Place of Business (submissionSnapshot.gstAddresses) is the
    // company-address fallback for WhatsApp dealers whose business_address column
    // was never written. Reconstruct the same values the admin detail GET returns
    // so the agreement PDF renders them instead of leaving the placeholders
    // blank. For any field still missing from the snapshot, backfill it from the
    // dealer's uploaded documents (GST cert, bank statement / cheque) — reading
    // the stored extraction for free and only re-calling Gemini when needed. This
    // mutates application.provider_raw_response in memory and persists the fill,
    // and is best-effort (never blocks initiation).
    const { ownershipSnapshot, gstAddressesSnapshot, dealerOfficeAddress } =
      await backfillMissingAgreementFields(application);

    // Schedule 3's Vehicle Type / Manufacturer / Brand / State (Presence) are
    // only captured by the web Step-5 form when OEM financing is ticked, so for
    // every other dealer those four cells printed blank. Derive them (the state
    // from the dealer's own address; the product fields are constants) while
    // letting any explicitly-captured value win.
    const scheduleThree = resolveScheduleThreeDefaults({
      vehicleType: agreement.vehicleType,
      manufacturer: agreement.manufacturer,
      brand: agreement.brand,
      statePresence: agreement.statePresence,
      ownershipSnapshot,
      gstAddressesSnapshot,
      businessAddress: application.business_address,
    });

    // Structured office-address parts the template joins onto the company
    // address line — previously never sent, so a thin business_address produced
    // a thin "having its office at …".
    const companyParts = companyAddressParts(gstAddressesSnapshot);

    // Dealer designation: keep an explicitly-captured value (web Step-5), else
    // default by firm type (WhatsApp dealers never capture one).
    const dealerSignerDesignation =
      cleanString(agreement.dealerSignerDesignation) ||
      defaultDealerDesignation(application.company_type);

    // iTarang signatory doubles as the "Authorised Financer Partner" signer on
    // the agreement. Default its designation to a generic authorized-signatory
    // title when the config didn't carry one (WhatsApp flow).
    const itarangSignatory1 = hydratedAgreement.itarangSignatory1
      ? {
          ...hydratedAgreement.itarangSignatory1,
          designation:
            cleanString(hydratedAgreement.itarangSignatory1.designation) ||
            "Authorized Signatory",
        }
      : null;

    const createAgreementPayload = {
      // (applicationId is set once, below — the later duplicate key was the one
      // that won at runtime, so only that one is kept.)
      company: {
        companyName: application.company_name || "",
        companyType: application.company_type || "",
        // Full reconstructed office address, plus the structured parts the
        // template joins onto it when the single line is thin.
        companyAddress: dealerOfficeAddress,
        companyCity: companyParts.companyCity,
        companyDistrict: companyParts.companyDistrict,
        companyState: companyParts.companyState,
        companyPinCode: companyParts.companyPinCode,
        gstNumber: application.gst_number || "",
        panNumber: application.pan_number || "",
      },
      ownership: {
        ownerName: application.owner_name || "",
        ownerPhone: application.owner_phone || "",
        ownerEmail: application.owner_email || "",
        businessAddress: application.business_address || {},
        // Owner RESIDENTIAL address (Schedule 3) — from the ownership snapshot.
        ownerAddressLine1: ownershipSnapshot?.ownerAddressLine1 || "",
        ownerCity: ownershipSnapshot?.ownerCity || "",
        ownerDistrict: ownershipSnapshot?.ownerDistrict || "",
        ownerState: ownershipSnapshot?.ownerState || "",
        ownerPinCode: ownershipSnapshot?.ownerPinCode || "",
        bankName: application.bank_name || "",
        accountNumber: application.account_number || "",
        ifscCode: application.ifsc_code || "",
        beneficiaryName: application.beneficiary_name || "",
        branch: ownershipSnapshot?.branch || "",
        // Indian cancelled cheques and many statements never print the account
        // type, so a pure normalise left Schedule 3's cell blank. resolveAccountType
        // falls back to inferring from the holder / firm name (RBI bars business
        // entities from savings accounts) and only returns "" when it truly can't tell.
        accountType: resolveAccountType(
          ownershipSnapshot?.accountType,
          application.beneficiary_name,
          application.company_name,
        ),
      },
      agreement: {
        agreementName:
          cleanString(agreement.agreementName) ||
          "Dealer Finance Enablement Agreement",
        agreementVersion: cleanString(agreement.agreementVersion) || "v1.0",
        // Stamp the initiation date so "executed on this __ day of ___" and the
        // "Date & Stamp with Signature" cell are populated when no date was set.
        dateOfSigning:
          cleanString(agreement.dateOfSigning) || new Date().toISOString(),
        mouDate: cleanString(agreement.mouDate),
        financierName: "",
        dealerSignerName: cleanString(hydratedAgreement.dealerSignerName),
        dealerSignerDesignation,
        dealerSignerEmail: cleanString(hydratedAgreement.dealerSignerEmail),
        dealerSignerPhone: normalizePhone(hydratedAgreement.dealerSignerPhone),
        dealerSigningMethod:
          cleanString(hydratedAgreement.dealerSigningMethod) || "aadhaar_esign",
        // The Authorised Financer Partner signer IS the iTarang signatory.
        financierSignatory: itarangSignatory1,
        itarangSignatory1,
        itarangSignatory2: itarangSigner2
          ? hydratedAgreement.itarangSignatory2 || null
          : null,
        signingOrder: finalSigningOrder,
        isOemFinancing: !!agreement.isOemFinancing,
        vehicleType: scheduleThree.vehicleType,
        manufacturer: scheduleThree.manufacturer,
        brand: scheduleThree.brand,
        statePresence: scheduleThree.statePresence,
        signers,
        sequential: true,
        // Digio caps this at 90 — see constants.ts before raising it.
        expireInDays: DEALER_AGREEMENT_EXPIRE_IN_DAYS,
        // Keep Digio's email/SMS notifications ON so the iTarang signer is
        // notified by email (requirement). Digio's notify flag is global — there
        // is no per-signer suppression — so the dealer may also receive a Digio
        // email, but their PRIMARY channel is the WhatsApp link we send below.
        suppressSignerEmails: false,
      },
      applicationId: dealerId,
      // Dealer business type — selects the agreement template in
      // create-agreement (E-202). Always 'new' in practice: the manual-mode
      // guard above turns scrap / both away before we get here (E-225).
      dealerType: application.dealer_type ?? null,
      // Persist the unsigned PDF only for WhatsApp dealers — we send it as a
      // WhatsApp document below. Web dealers don't need the extra storage.
      storeUnsignedCopy: isWhatsappDealer,
    };

    console.log(
      "[DIGIO INITIATE] createAgreementPayload:",
      JSON.stringify(createAgreementPayload, null, 2)
    );

    // Call the Digio integration handler in-process. Earlier we did an HTTP
    // fetch to `${origin}/api/integrations/digio/create-agreement`, which is
    // brittle behind reverse proxies (Hostinger returned "fetch failed"
    // because the server can't dial its own public URL). Invoking the
    // handler directly keeps it on the same Node process and surfaces the
    // real downstream error (e.g. Puppeteer launch issues) instead of an
    // opaque network failure.
    const internalReq = new NextRequest(
      new Request(`${req.nextUrl.origin}/api/integrations/digio/create-agreement`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(createAgreementPayload),
      })
    );
    const digioResponse = await createDigioAgreement(internalReq);

    let digioJson: any = null;
    try {
      digioJson = await digioResponse.json();
    } catch {
      digioJson = null;
    }

    console.log(
      "[DIGIO INITIATE] integration status:",
      digioResponse.status,
      digioResponse.statusText
    );
    console.log(
      "[DIGIO INITIATE] full integration response:",
      JSON.stringify(digioJson, null, 2)
    );

    if (!digioResponse.ok || !digioJson?.success) {
      return NextResponse.json(
        {
          success: false,
          message: digioJson?.message || "Failed to initiate Digio agreement",
          raw: digioJson || null,
        },
        { status: 500 }
      );
    }

    const responseData = digioJson?.data || {};

    const requestId = extractRequestId(responseData);
    const providerDocumentId =
      extractProviderDocumentId(responseData) || requestId || null;
    const signingUrl = extractSigningUrl(responseData);
    // Public URL of the unsigned agreement PDF (set for WhatsApp dealers). It's
    // also persisted into provider_raw_response via mergeProviderRawResponse, so
    // a later resend can reuse it.
    const unsignedAgreementUrl =
      (responseData as any)?.unsignedAgreementUrl || null;
    const rawStampStatus = extractStampStatus(responseData);
    const stampCertificateIds = extractStampCertificateIds(responseData);
    const stampStatus =
      stampCertificateIds.length > 0
        ? "attached"
        : rawStampStatus || "pending";
    const agreementStatus = extractAgreementStatus(responseData);
    const signerUrls = extractSignerUrls(responseData);

    console.log(
      "[DIGIO INITIATE] extracted providerDocumentId:",
      providerDocumentId
    );
    console.log("[DIGIO INITIATE] extracted requestId:", requestId);
    console.log("[DIGIO INITIATE] extracted signingUrl:", signingUrl);
    console.log("[DIGIO INITIATE] extracted stampStatus:", stampStatus);
    console.log("[DIGIO INITIATE] extracted agreementStatus:", agreementStatus);
    console.log(
      "[DIGIO INITIATE] extracted signerUrls:",
      JSON.stringify(signerUrls, null, 2)
    );
    console.log(
      "[DIGIO INITIATE] extracted stampCertificateIds:",
      JSON.stringify(stampCertificateIds)
    );

    if (!requestId) {
      return NextResponse.json(
        {
          success: false,
          message:
            "Digio agreement was created but requestId could not be extracted.",
          raw: responseData,
        },
        { status: 500 }
      );
    }

    // Post-approval finance enablement (enable-finance route): the dealer is
    // ALREADY approved and live, and is only now signing the finance agreement.
    // Resetting review_status/completion_status would drop them back into the
    // admin's pending-review queue and contradict their approved state, so the
    // review fields are left alone for an approved application. Only the
    // agreement-tracking fields below move.
    const isPostApprovalRun = application.onboarding_status === "approved";

    await db
      .update(dealerOnboardingApplications)
      .set({
        agreement_status:
          agreementStatus === "requested"
            ? "sent_to_external_party"
            : agreementStatus,
        ...(isPostApprovalRun
          ? {}
          : {
              review_status: "pending_admin_review",
              completion_status: "pending",
            }),
        provider_document_id: providerDocumentId || null,
        request_id: requestId,
        provider_signing_url: signingUrl || null,
        provider_raw_response: mergeProviderRawResponse(
          application.provider_raw_response,
          responseData,
        ),
        stamp_status: stampStatus,
        stamp_certificate_ids: stampCertificateIds,
        last_action_timestamp: new Date(),
        updated_at: new Date(),
      })
      .where(eq(dealerOnboardingApplications.id, dealerId));

    await db
      .delete(dealerAgreementSigners)
      .where(eq(dealerAgreementSigners.application_id, dealerId));

    const findSignerByEmail = (email: string | null) => {
      if (!email) return null;

      return signerUrls.find((item: any) => {
        const itemEmail = String(
          item?.email ||
            item?.signer_email ||
            item?.identifier ||
            item?.signerIdentifier ||
            ""
        )
          .trim()
          .toLowerCase();

        return itemEmail === email.trim().toLowerCase();
      });
    };

    const dealerSignerRaw = findSignerByEmail(dealerSigner.email || null);
    const itarangSigner1Raw = findSignerByEmail(itarangSigner1.email || null);
    const itarangSigner2Raw = itarangSigner2
      ? findSignerByEmail(itarangSigner2.email || null)
      : null;

    const signerInsertRows = [
      {
        applicationId: dealerId,
        providerDocumentId: providerDocumentId || null,
        requestId,
        signerRole: "dealer",
        signerName: dealerSigner.name || "",
        signerEmail: dealerSigner.email || null,
        signerMobile: dealerSigner.mobile || null,
        signingMethod: dealerSigner.signingMethod || null,
        providerSignerIdentifier:
          dealerSigner.email || dealerSigner.mobile || null,
        providerSigningUrl: getSignerUrl(dealerSignerRaw) || signingUrl || null,
        signerStatus: normalizeSignerStatus(dealerSignerRaw?.status),
        providerRawResponse: dealerSignerRaw || {},
      },
      {
        applicationId: dealerId,
        providerDocumentId: providerDocumentId || null,
        requestId,
        signerRole: "itarang_signatory_1",
        signerName: itarangSigner1.name || "",
        signerEmail: itarangSigner1.email || null,
        signerMobile: itarangSigner1.mobile || null,
        signingMethod: itarangSigner1.signingMethod || null,
        providerSignerIdentifier:
          itarangSigner1.email || itarangSigner1.mobile || null,
        providerSigningUrl: getSignerUrl(itarangSigner1Raw),
        signerStatus: normalizeSignerStatus(itarangSigner1Raw?.status),
        providerRawResponse: itarangSigner1Raw || {},
      },
    ];

    if (itarangSigner2) {
      signerInsertRows.push({
        applicationId: dealerId,
        providerDocumentId: providerDocumentId || null,
        requestId,
        signerRole: "itarang_signatory_2",
        signerName: itarangSigner2.name || "",
        signerEmail: itarangSigner2.email || null,
        signerMobile: itarangSigner2.mobile || null,
        signingMethod: itarangSigner2.signingMethod || null,
        providerSignerIdentifier:
          itarangSigner2.email || itarangSigner2.mobile || null,
        providerSigningUrl: getSignerUrl(itarangSigner2Raw),
        signerStatus: normalizeSignerStatus(itarangSigner2Raw?.status),
        providerRawResponse: itarangSigner2Raw || {},
      });
    }

    await insertAgreementSigners(signerInsertRows);

    await insertAgreementEvent({
      applicationId: dealerId,
      providerDocumentId: providerDocumentId || null,
      requestId,
      eventType: "initiated",
      eventStatus:
        agreementStatus === "requested"
          ? "sent_to_external_party"
          : agreementStatus,
      eventPayload: responseData,
    });

    // WhatsApp-onboarded dealers receive their sign link over WhatsApp (their
    // primary channel); the iTarang signer is notified by Digio email. This is a
    // best-effort send — a WhatsApp failure must not fail the whole initiation.
    const whatsappDelivery: {
      attempted: boolean;
      ok: boolean;
      error?: string | null;
    } = { attempted: false, ok: false, error: null };

    const dealerSigningUrl =
      getSignerUrl(dealerSignerRaw) || signingUrl || null;

    if (isWhatsappDealer && application.wa_phone && dealerSigningUrl) {
      whatsappDelivery.attempted = true;
      try {
        const adapter = getAdapter();

        // Log helper — append an outbound send to whatsapp_messages (best-effort).
        const logSend = async (
          messageType: "document" | "text",
          textBody: string,
          res: { ok: boolean; providerMessageId: string | null; raw?: unknown },
        ) => {
          if (!application.wa_session_id) return;
          await db.insert(whatsappMessages).values({
            session_id: application.wa_session_id,
            provider_message_id: res.providerMessageId,
            direction: "outbound",
            message_type: messageType,
            text_body: textBody,
            delivery_status: res.ok ? "sent" : "failed",
            raw_payload: (res.raw ?? null) as any,
          });
        };

        const linkMessage =
          `Hi ${dealerSigner.name}, please review your iTarang dealer agreement ` +
          `above, then *tap the link below to e-sign* it:\n\n${dealerSigningUrl}\n\n` +
          `This link is unique to you. Reply here if you need any help.`;

        if (unsignedAgreementUrl) {
          // Send the actual agreement PDF as a document, then the sign link as a
          // follow-up message so it renders as a tappable link.
          const docRes = await sendPdf(
            adapter,
            application.wa_phone,
            unsignedAgreementUrl,
            "iTarang-Dealer-Agreement.pdf",
            "📄 Your iTarang dealer agreement — please review it, then tap the link in the next message to e-sign.",
          );
          await logSend("document", "iTarang-Dealer-Agreement.pdf", docRes);

          const linkRes = await adapter.sendText(application.wa_phone, linkMessage);
          await logSend("text", linkMessage, linkRes);

          whatsappDelivery.ok = docRes.ok && linkRes.ok;
          whatsappDelivery.error = docRes.error ?? linkRes.error ?? null;
          if (!whatsappDelivery.ok) {
            console.error("[INITIATE] WhatsApp agreement doc/link send failed:", {
              doc: docRes.error,
              link: linkRes.error,
            });
          }
        } else {
          // Fallback (no stored PDF) — single link message, as before.
          const message =
            `📄 *Your dealer agreement is ready to sign.*\n\n` +
            `Hi ${dealerSigner.name}, please review and sign your iTarang dealer ` +
            `agreement using your secure link below:\n\n${dealerSigningUrl}\n\n` +
            `This link is unique to you. Reply here if you need any help.`;
          const sendRes = await adapter.sendText(application.wa_phone, message);
          await logSend("text", message, sendRes);
          whatsappDelivery.ok = sendRes.ok;
          whatsappDelivery.error = sendRes.error ?? null;
          if (!sendRes.ok) {
            console.error("[INITIATE] WhatsApp agreement send failed:", sendRes.error);
          }
        }
      } catch (waErr: any) {
        whatsappDelivery.error = waErr?.message || "whatsapp_send_error";
        console.error("[INITIATE] WhatsApp agreement send threw:", waErr);
      }
    }

    // Bell rows for both sides. Names BOTH signers on purpose: the question
    // everyone asks at this point is who it is waiting on, and the dealer's
    // signer and the iTarang counter-signatory are two different people on two
    // different channels (WhatsApp/email vs Digio email).
    await notifyDealerAgreementInitiated({
      dealerId,
      businessName: application.company_name || "the dealer",
      dealerSigner: dealerSigner.name || null,
      itarangSigner: itarangSigner1.name || null,
      channel: isWhatsappDealer ? "whatsapp" : "email",
    });

    return NextResponse.json({
      success: true,
      message: whatsappDelivery.attempted
        ? whatsappDelivery.ok
          ? `Agreement initiated. Sign link sent to the dealer on WhatsApp; the ${firm} signer was notified by email.`
          : `Agreement initiated and the ${firm} signer was emailed, but the dealer's WhatsApp sign link could not be delivered (their 24-hour window may be closed). Use the Open Link action to share it manually.`
        : "Agreement initiated successfully",
      whatsappDelivery,
      data: {
        ...responseData,
        requestId,
        providerDocumentId: providerDocumentId || null,
        providerSigningUrl: signingUrl || null,
        agreementStatus,
      },
    });
  } catch (error: any) {
    console.error("INITIATE AGREEMENT ERROR:", error);

    return NextResponse.json(
      {
        success: false,
        message: error?.message || "Failed to initiate agreement",
      },
      { status: 500 }
    );
  }
}