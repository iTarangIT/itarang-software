import { and, desc, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db";
import { coBorrowers, kycVerifications } from "@/lib/db/schema";
import {
  validateDocument,
  verifyBankAccount,
  verifyRcNumber,
  digilockerInitiateSession,
  digilockerGetEaadhaar,
  buildDigilockerSmsMessage,
} from "@/lib/decentro";
import { sendKycSms } from "@/lib/sms";
import { coBorrowerPanDue, matchTableDob, VIA_DIGILOCKER } from "@/lib/kyc/pan-digilocker-rules";
import { STALE_RUN_MS } from "@/lib/other-finance/check-rules";
import {
  crossMatchAadhaarData,
  type CrossMatchResult,
} from "@/lib/kyc/cross-match";

// BRD §2.9.3 Panel 3 co-borrower API verification cards. These helpers
// provide a thin Decentro wrapper scoped to a co-borrower row. They do NOT
// perform the full cross-match logic used by primary KYC because the
// co-borrower table has a smaller surface — only the fields the dealer
// collected in the Step 3 form.
//
// Each helper writes / upserts a row in `kyc_verifications` with
// `applicant = 'co_borrower'` so the case-review API can surface it on the
// co-borrower panel alongside the document cards.

function newVerId(prefix = "KYCVER"): string {
  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10).replace(/-/g, "");
  const seq = Math.floor(Math.random() * 10000)
    .toString()
    .padStart(4, "0");
  return `${prefix}-${dateStr}-${seq}`;
}

function nameSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  const normalize = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z\s]/g, "")
      .split(/\s+/)
      .filter(Boolean);
  const wordsA = new Set(normalize(a));
  const wordsB = new Set(normalize(b));
  if (wordsA.size === 0 || wordsB.size === 0) return 0;
  const intersection = [...wordsA].filter((w) => wordsB.has(w)).length;
  const union = new Set([...wordsA, ...wordsB]).size;
  return Math.round((intersection / union) * 100);
}

// Mirrors src/lib/kyc/pan-verification.ts:computeMatch so co-borrower PAN
// cross-match rows ship with the same { score, pass } shape the primary
// produces and PANCard.tsx already knows how to render.
function computeMatch(
  a: string | null | undefined,
  b: string | null | undefined,
  type: "similarity" | "exact" | "phone" = "similarity",
): { score: number | null; pass: boolean } {
  if (!a || !b) return { score: null, pass: true };
  if (type === "exact") {
    const match = a.trim().toLowerCase() === b.trim().toLowerCase();
    return { score: match ? 100 : 0, pass: match };
  }
  if (type === "phone") {
    const match =
      a.replace(/\D/g, "").slice(-10) === b.replace(/\D/g, "").slice(-10);
    return { score: match ? 100 : 0, pass: match };
  }
  const sim = nameSimilarity(a, b);
  return { score: sim, pass: sim >= 80 };
}

function formatDob(value: unknown): string {
  if (!value) return "";
  const d = new Date(value as string);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

// Decentro's eAadhaar dob comes back as DD-MM-YYYY or DD/MM/YYYY most of the
// time. PostgreSQL's date column wants YYYY-MM-DD, so normalise before the
// write. Returns null on anything we don't recognise — caller should skip
// the column update rather than risk a 500 mid-verification.
function normalizeDobForDb(s: string | null | undefined): string | null {
  if (!s) return null;
  const v = String(s).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  let m = v.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  m = v.match(/^(\d{4})[-/](\d{2})[-/](\d{2})$/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return null;
}

async function getCoBorrower(leadId: string) {
  const rows = await db
    .select()
    .from(coBorrowers)
    .where(eq(coBorrowers.lead_id, leadId))
    .limit(1);
  return rows[0] || null;
}

async function upsertCoBorrowerVerification(
  leadId: string,
  verification_type: string,
  record: {
    status: string;
    api_provider?: string | null;
    api_request?: unknown;
    api_response?: unknown;
    failed_reason?: string | null;
    match_score?: string | null;
    completed_at?: Date | null;
  },
) {
  const now = new Date();
  const existing = await db
    .select({ id: kycVerifications.id })
    .from(kycVerifications)
    .where(
      and(
        eq(kycVerifications.lead_id, leadId),
        eq(kycVerifications.verification_type, verification_type),
        eq(kycVerifications.applicant, "co_borrower"),
      ),
    )
    .orderBy(desc(kycVerifications.created_at))
    .limit(1);

  if (existing[0]) {
    await db
      .update(kycVerifications)
      .set({
        status: record.status,
        api_provider: record.api_provider ?? "decentro",
        api_request: record.api_request as Record<string, unknown>,
        api_response: record.api_response as Record<string, unknown>,
        failed_reason: record.failed_reason ?? null,
        match_score: record.match_score ?? null,
        completed_at: record.completed_at ?? now,
        updated_at: now,
      })
      .where(eq(kycVerifications.id, existing[0].id));
    return existing[0].id;
  }

  const id = newVerId();
  await db.insert(kycVerifications).values({
    id,
    lead_id: leadId,
    verification_type,
    applicant: "co_borrower",
    status: record.status,
    api_provider: record.api_provider ?? "decentro",
    api_request: record.api_request as Record<string, unknown>,
    api_response: record.api_response as Record<string, unknown>,
    failed_reason: record.failed_reason ?? null,
    match_score: record.match_score ?? null,
    submitted_at: now,
    completed_at: record.completed_at ?? now,
    created_at: now,
    updated_at: now,
  });
  return id;
}

export type CbVerifyError = { success: false; status: number; error: string };

// -- PAN ---------------------------------------------------------------------

export async function executeCoBorrowerPanVerification(
  leadId: string,
  /** digilocker: the PAN details already read from DigiLocker; the PAN service is not called then. */
  input: { panNumber: string; digilocker?: Record<string, unknown> },
) {
  if (!input.panNumber) {
    return { success: false, status: 400, error: "PAN number is required" };
  }
  const cb = await getCoBorrower(leadId);
  if (!cb) {
    return {
      success: false,
      status: 404,
      error: "Co-borrower not found for this lead",
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const decentroRes: any =
    input.digilocker ??
    (await validateDocument({
      document_type: "PAN_DETAILED_COMPLETE",
      id_number: input.panNumber.toUpperCase().trim(),
    }));

  const kycResult =
    decentroRes.kycResult || decentroRes.data?.kycResult || decentroRes.data || {};
  const panName =
    kycResult.fullName ||
    [kycResult.firstName, kycResult.middleName, kycResult.lastName]
      .filter(Boolean)
      .join(" ") ||
    kycResult.name ||
    "";
  const panStatus = (kycResult.idStatus || kycResult.status || "").toUpperCase();
  const isValid = panStatus === "VALID" || panStatus === "ACTIVE";

  const matchScore =
    cb.full_name && panName ? nameSimilarity(panName, cb.full_name) : null;

  const reasons: string[] = [];
  if (!isValid) reasons.push(`PAN status: ${panStatus || "UNKNOWN"}`);
  if (matchScore !== null && matchScore < 50) {
    reasons.push(
      `Name mismatch: PAN "${panName}" vs co-borrower "${cb.full_name}" (${matchScore}%)`,
    );
  }
  const overallSuccess = isValid && (matchScore === null || matchScore >= 50);

  // Mirror primary's allCrossMatchFields shape (pan-verification.ts:376-432)
  // so the front-end Verification Match Results table renders the same set of
  // rows on the co-borrower side. Aadhaar column stays null until we wire in
  // the co-borrower DigiLocker extracted data.
  const cbFatherName = (cb.father_or_husband_name as string | null) || null;
  const cbAddress = (cb.address as string | null) || (cb.current_address as string | null) || null;
  const cbDob = formatDob(cb.dob);
  const cbPhone = (cb.phone as string | null) || null;

  const panDob = (kycResult.dateOfBirth || kycResult.dob || "") as string;
  const panAddressRaw = kycResult.address as unknown;
  const panAddress =
    panAddressRaw && typeof panAddressRaw === "object" && (panAddressRaw as { full?: string }).full
      ? ((panAddressRaw as { full: string }).full)
      : typeof panAddressRaw === "string"
        ? panAddressRaw
        : "";
  const panMobile = (kycResult.mobile || kycResult.phone || kycResult.mobileNumber || "") as string;
  const panGender = (kycResult.gender || "") as string;
  const panFather = (kycResult.fatherName || "") as string;

  const dobMatch = computeMatch(cbDob, matchTableDob(panDob), "exact");
  const addressMatch = computeMatch(cbAddress, panAddress);
  const mobileMatch = computeMatch(cbPhone, panMobile, "phone");
  const fatherMatch = computeMatch(cbFatherName, panFather);

  const allCrossMatchFields = [
    {
      field: "Name",
      leadValue: cb.full_name || null,
      panValue: panName || null,
      aadhaarValue: null,
      matchScore,
      pass: matchScore === null ? true : matchScore >= 80,
    },
    {
      field: "Gender",
      leadValue: null,
      panValue: panGender || null,
      aadhaarValue: null,
      matchScore: null,
      pass: true,
    },
    {
      field: "DOB",
      leadValue: cbDob || null,
      panValue: panDob || null,
      aadhaarValue: null,
      matchScore: dobMatch.score,
      pass: dobMatch.pass,
    },
    {
      field: "Address",
      leadValue: cbAddress,
      panValue: panAddress || null,
      aadhaarValue: null,
      matchScore: addressMatch.score,
      pass: addressMatch.pass,
    },
    {
      field: "Mobile",
      leadValue: cbPhone,
      panValue: panMobile || null,
      aadhaarValue: null,
      matchScore: mobileMatch.score,
      pass: mobileMatch.pass,
    },
    {
      field: "Father/Husband Name",
      leadValue: cbFatherName,
      panValue: panFather || null,
      aadhaarValue: null,
      matchScore: fatherMatch.score,
      pass: fatherMatch.pass,
    },
  ];

  const crossMatchFields = allCrossMatchFields.filter((f) => f.leadValue || f.panValue);

  const message = overallSuccess ? `PAN verified. Name: ${panName}` : reasons.join(". ");
  const verificationId = await upsertCoBorrowerVerification(leadId, "pan", {
    status: overallSuccess ? "success" : "failed",
    api_provider: input.digilocker ? VIA_DIGILOCKER : "decentro",
    api_request: { pan_number: input.panNumber, source: input.digilocker ? "digilocker" : "registry" },
    api_response: {
      ...decentroRes,
      ...(input.digilocker ? { message } : {}),
      data: {
        crossMatchFields,
        pan_name: panName,
        pan_status: panStatus,
        name_match_score: matchScore,
      },
    },
    failed_reason: reasons.length > 0 ? reasons.join("; ") : null,
    match_score: matchScore !== null ? matchScore.toString() : null,
  });

  if (overallSuccess) {
    // Backfill what PAN reliably gives us. pan_no is the verification's
    // authoritative output. Other columns only fill when null so dealer
    // entries aren't overwritten.
    const panUpdates: Record<string, unknown> = {
      pan_no: input.panNumber.toUpperCase().trim(),
      updated_at: new Date(),
    };
    if (panName && !cb.full_name) panUpdates.full_name = panName;
    if (panFather && !cb.father_or_husband_name) {
      panUpdates.father_or_husband_name = panFather;
    }
    if (panDob && !cb.dob) {
      const normalisedPanDob = normalizeDobForDb(panDob);
      if (normalisedPanDob) panUpdates.dob = normalisedPanDob;
    }
    if (panAddress && !cb.address) panUpdates.address = panAddress;
    await db.update(coBorrowers).set(panUpdates).where(eq(coBorrowers.id, cb.id));
  }

  return {
    success: overallSuccess,
    message,
    data: {
      verificationId,
      pan_name: panName,
      lead_name: cb.full_name,
      pan_status: panStatus,
      name_match_score: matchScore,
      crossMatchFields,
    },
  };
}

/**
 * The co-borrower's PAN, from the same DigiLocker link as their Aadhaar. Call it
 * once the Aadhaar is in. Nothing paid runs when DigiLocker has no PAN: the row
 * says so and the reviewer checks the number. Never throws.
 */
export async function takeCoBorrowerPanFromDigilocker(leadId: string): Promise<boolean> {
  const latest = async (type: "aadhaar" | "pan") => {
    const [r] = await db
      .select({
        id: kycVerifications.id,
        status: kycVerifications.status,
        api_provider: kycVerifications.api_provider,
        admin_action: kycVerifications.admin_action,
        updated_at: kycVerifications.updated_at,
        api_response: kycVerifications.api_response,
      })
      .from(kycVerifications)
      .where(and(eq(kycVerifications.lead_id, leadId), eq(kycVerifications.verification_type, type), eq(kycVerifications.applicant, "co_borrower")))
      .orderBy(desc(kycVerifications.created_at))
      .limit(1);
    return r ?? null;
  };
  try {
    const [aadhaar, pan] = await Promise.all([latest("aadhaar"), latest("pan")]);
    const session = ((aadhaar?.api_response as { data?: Record<string, unknown> } | null)?.data ?? {}) as Record<string, unknown>;
    const txnId = typeof session.decentro_txn_id === "string" ? session.decentro_txn_id : null;
    if (!txnId || !coBorrowerPanDue(session, pan, new Date())) return false;

    // Claim the row, so the callback and an open review page never both read it.
    const now = new Date();
    const claimed = pan
      ? await db
          .update(kycVerifications)
          .set({ status: "in_progress", failed_reason: null, updated_at: now })
          .where(
            and(
              eq(kycVerifications.id, pan.id),
              sql`${kycVerifications.status} IS NOT DISTINCT FROM ${pan.status}`,
              pan.status === "in_progress" ? sql`${kycVerifications.updated_at} < ${new Date(now.getTime() - STALE_RUN_MS).toISOString()}::timestamptz` : undefined,
            ),
          )
          .returning({ id: kycVerifications.id })
      : await db
          .insert(kycVerifications)
          .values({
            id: `KYCVER-COB-${leadId}-pan`,
            lead_id: leadId,
            verification_type: "pan",
            applicant: "co_borrower",
            status: "in_progress",
            api_provider: "decentro",
            submitted_at: now,
            created_at: now,
            updated_at: now,
          })
          .onConflictDoNothing({ target: kycVerifications.id })
          .returning({ id: kycVerifications.id });
    if (claimed.length === 0) return false;

    try {
      const { readDigilockerPan } = await import("@/lib/other-finance/doc-checks");
      const digi = await readDigilockerPan(txnId);
      if (digi.pan && digi.answer) {
        const r = await executeCoBorrowerPanVerification(leadId, { panNumber: digi.pan, digilocker: digi.answer });
        if (!("error" in r)) return true;
      } else if (digi.pan) {
        // DigiLocker named the PAN but gave no details: keep the number for the check by number.
        await db.update(coBorrowers).set({ pan_no: digi.pan, updated_at: new Date() }).where(eq(coBorrowers.lead_id, leadId));
      }
    } catch (err) {
      console.error(`[Co-Borrower PAN] reading DigiLocker for ${leadId} failed:`, err);
    }
    await db
      .update(kycVerifications)
      .set({ status: "pending", api_provider: VIA_DIGILOCKER, failed_reason: "The co-borrower's DigiLocker gave no PAN card. Check the PAN by its number.", updated_at: new Date() })
      .where(and(eq(kycVerifications.id, claimed[0].id), eq(kycVerifications.status, "in_progress")));
  } catch (err) {
    console.error(`[Co-Borrower PAN] DigiLocker PAN for ${leadId} failed:`, err);
  }
  return false;
}

// -- Bank (penny drop) -------------------------------------------------------

export async function executeCoBorrowerBankVerification(
  leadId: string,
  input: {
    account_number: string;
    ifsc: string;
    name?: string;
    perform_name_match?: boolean;
    validation_type?: "penniless" | "pennydrop" | "hybrid";
  },
) {
  if (!input.account_number || !input.ifsc) {
    return {
      success: false,
      status: 400,
      error: "Account number and IFSC are required",
    };
  }

  const cb = await getCoBorrower(leadId);
  if (!cb) {
    return { success: false, status: 404, error: "Co-borrower not found" };
  }

  const decentroRes = await verifyBankAccount({
    account_number: input.account_number,
    ifsc: input.ifsc.toUpperCase().trim(),
    name: input.name || cb.full_name || undefined,
    perform_name_match: input.perform_name_match,
    validation_type: input.validation_type ?? "pennydrop",
  });

  // Mirror primary handler's misconfig short-circuit (bank-verification.ts:55-68)
  // so the BankCard front-end's existing config-banner branch (BankCard.tsx:110-114)
  // lights up cleanly on the co-borrower side too.
  const isMisconfig =
    typeof decentroRes.message === "string" &&
    /must be set in \.env/i.test(decentroRes.message);
  if (isMisconfig) {
    return {
      success: false,
      status: 503,
      error: {
        message:
          "Bank verification is not available on this server — contact the administrator to configure it.",
        code: "bank_verify_misconfigured",
      },
    };
  }

  // Decentro v2 /core_banking returns fields at the top level (no `data` envelope),
  // but the older mocked shape nests them under `data`. Flatten both like primary
  // does at bank-verification.ts:135-136 so accountStatus / beneficiaryName resolve
  // regardless of which shape we get.
  const nested = (decentroRes.data || null) as Record<string, unknown> | null;
  const flat: Record<string, unknown> = { ...decentroRes, ...(nested || {}) };
  const accountStatus = String(
    (flat.accountStatus as string) || (flat.status as string) || "",
  ).toUpperCase();
  const beneficiaryName = String(
    (flat.beneficiaryName as string) || (flat.accountHolderName as string) || "",
  );
  const bankReferenceNumber =
    (flat.bankReferenceNumber as string | undefined) ||
    (flat.bank_reference_number as string | undefined) ||
    null;

  const nameMatch = cb.full_name && beneficiaryName
    ? nameSimilarity(beneficiaryName, cb.full_name)
    : null;
  const overallSuccess = accountStatus === "SUCCESS" || accountStatus === "VALID";

  const verificationId = await upsertCoBorrowerVerification(leadId, "bank", {
    status: overallSuccess ? "success" : "failed",
    api_request: {
      account_number: input.account_number,
      ifsc: input.ifsc,
      perform_name_match: input.perform_name_match,
      validation_type: input.validation_type,
    },
    api_response: {
      ...decentroRes,
      data: {
        beneficiaryName,
        accountStatus,
        bankReferenceNumber,
        nameMatchScore: nameMatch,
      },
    },
    failed_reason: overallSuccess
      ? null
      : `Account status: ${accountStatus || "unknown"}`,
    match_score: nameMatch !== null ? nameMatch.toString() : null,
  });

  return {
    success: overallSuccess,
    message: overallSuccess
      ? `Bank verified. Name on account: ${beneficiaryName}`
      : `Bank verification failed${accountStatus ? `: ${accountStatus}` : ""}`,
    data: {
      verificationId,
      beneficiaryName,
      accountStatus,
      bankReferenceNumber,
      nameMatchScore: nameMatch,
    },
  };
}

// -- RC ---------------------------------------------------------------------

export async function executeCoBorrowerRcVerification(
  leadId: string,
  input: { rc_number: string },
) {
  if (!input.rc_number) {
    return { success: false, status: 400, error: "RC number is required" };
  }
  const cb = await getCoBorrower(leadId);
  if (!cb) {
    return { success: false, status: 404, error: "Co-borrower not found" };
  }

  const rcNumber = input.rc_number.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const rcPattern = /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}$/;
  if (!rcPattern.test(rcNumber) || rcNumber.length < 6 || rcNumber.length > 13) {
    return {
      success: false,
      status: 400,
      error: `Invalid RC number format: ${rcNumber}`,
    };
  }

  const decentroRes = (await verifyRcNumber(rcNumber)) as Record<
    string,
    unknown
  >;
  const responseData =
    (decentroRes.data as Record<string, unknown> | undefined) || {};
  const responseKey = String(decentroRes.responseKey || "");
  const isErrorResponse = responseKey.startsWith("error_");
  const overallSuccess =
    !isErrorResponse &&
    (decentroRes.status === "SUCCESS" || responseKey === "success") &&
    !!(responseData.chassisNumber || responseData.chassis_number);

  const chassisNumber =
    (responseData.chassisNumber as string | undefined) ??
    (responseData.chassis_number as string | undefined) ??
    null;

  const verificationId = await upsertCoBorrowerVerification(leadId, "rc", {
    status: overallSuccess ? "success" : "failed",
    api_request: { rc_number: rcNumber },
    api_response: decentroRes,
    failed_reason: overallSuccess
      ? null
      : String(decentroRes.message ?? "RC verification failed"),
  });

  return {
    success: overallSuccess,
    message: overallSuccess
      ? `RC verified. Chassis: ${chassisNumber}`
      : `RC verification failed`,
    data: {
      verificationId,
      chassisNumber,
      rcNumber,
    },
  };
}

// -- Aadhaar DigiLocker ------------------------------------------------------
//
// Re-uses the same Decentro DigiLocker session flow as primary but writes
// verification rows scoped to the co-borrower. The DigiLocker transaction
// rows still live in `digilockerTransactions` for the lead; we key them by
// `reference_id` with a co-borrower-specific prefix so the status route can
// distinguish them.

export async function executeCoBorrowerDigilockerInit(
  leadId: string,
  input: { phone?: string; email?: string; redirect_url?: string },
) {
  const cb = await getCoBorrower(leadId);
  if (!cb) {
    return { success: false, status: 404, error: "Co-borrower not found" };
  }
  const phone = input.phone || cb.phone;
  if (!phone) {
    return { success: false, status: 400, error: "Phone is required" };
  }

  const reference_id = `CB-${cb.id}-${Date.now()}`;
  // Caller must pass a validated redirect_url. The route handler runs it
  // through publicOrigin() which rejects unsafe hosts (localhost, ngrok,
  // .local) in production — this used to fall back to a raw
  // process.env.NEXT_PUBLIC_APP_URL which on sandbox was set to
  // http://localhost:3003 and caused Decentro to redirect customers to a
  // host their browsers couldn't reach.
  if (!input.redirect_url) {
    return {
      success: false,
      status: 500,
      error:
        "redirect_url is required (caller must resolve it via publicOrigin to ensure a safe public host)",
    };
  }
  const session = {
    reference_id,
    redirect_url: input.redirect_url,
    notification_channel: "sms" as const,
    mobile_number: phone,
    email: input.email,
  };
  // One link for Aadhaar and PAN, like the customer's.
  let withPan = true;
  let decentroRes = await digilockerInitiateSession({
    ...session,
    consent_purpose: "Co-borrower KYC Aadhaar and PAN verification",
    documents: ["ADHAR", "PANCR"],
  });
  if (
    decentroRes?.status !== "SUCCESS" &&
    decentroRes?.responseStatus !== "SUCCESS" &&
    decentroRes?.api_status !== "Success"
  ) {
    // PAN refused for our account: the co-borrower still gets the Aadhaar link.
    console.warn(
      `[Co-Borrower DigiLocker Init] ${leadId}: Aadhaar + PAN session refused (${decentroRes?.responseKey ?? decentroRes?.message ?? "no detail"}), asking for Aadhaar only`,
    );
    withPan = false;
    decentroRes = await digilockerInitiateSession({
      ...session,
      reference_id: `${reference_id}-A`,
      consent_purpose: "Co-borrower KYC Aadhaar verification",
    });
  }

  // Decentro's /v2/kyc/digilocker/initiate_session returns the auth URL under
  // `data.authorizationUrl` (camelCase) — see how the primary handler extracts
  // it at src/app/api/admin/kyc/[leadId]/aadhaar/digilocker/initiate/route.ts:165.
  // The previous co-borrower extraction read `data.digilockerUrl`, which Decentro
  // never returns, so digilocker_url was always null and the URL panel never
  // rendered. Mirror primary's priority chain.
  const resData = (decentroRes?.data as Record<string, unknown> | undefined) || {};
  const sessionId =
    (resData.session_id as string | undefined) ||
    (resData.sessionId as string | undefined) ||
    (decentroRes?.sessionId as string | undefined) ||
    null;
  const digilocker_url =
    (resData.authorizationUrl as string | undefined) ||
    (resData.authorization_url as string | undefined) ||
    (resData.digilocker_url as string | undefined) ||
    (resData.url as string | undefined) ||
    null;
  // Decentro's transaction id — REQUIRED for the eAadhaar status fetch.
  // /v2/kyc/digilocker/eaadhaar's `initial_decentro_transaction_id` field
  // expects THIS value, not our internal verificationId. Mirrors primary's
  // extraction at src/app/api/admin/kyc/[leadId]/aadhaar/digilocker/initiate/route.ts:166,
  // with extra key candidates so a Decentro tenant returning the id under a
  // less-common name still gets captured.
  const decentroTxnId =
    (decentroRes?.decentroTxnId as string | undefined) ||
    (decentroRes?.decentro_transaction_id as string | undefined) ||
    (decentroRes?.transactionId as string | undefined) ||
    (decentroRes?.txn_id as string | undefined) ||
    (resData.decentroTxnId as string | undefined) ||
    (resData.decentro_transaction_id as string | undefined) ||
    (resData.decentro_txn_id as string | undefined) ||
    (resData.transaction_id as string | undefined) ||
    (resData.txn_id as string | undefined) ||
    null;

  // Log enough of the Decentro response to debug missing-decentroTxnId
  // reports without dumping full PII into logs.
  console.log(
    "[Co-Borrower DigiLocker Init] Decentro response shape:",
    JSON.stringify({
      status: decentroRes?.status,
      responseStatus: decentroRes?.responseStatus,
      api_status: decentroRes?.api_status,
      responseKey: decentroRes?.responseKey,
      decentroTxnIdCaptured: decentroTxnId,
      topLevelKeys: decentroRes ? Object.keys(decentroRes) : [],
      dataKeys: resData ? Object.keys(resData) : [],
    }),
  );

  // If Decentro didn't actually generate a URL, surface the failure rather than
  // storing a useless in_progress row that the UI can't act on.
  const apiSuccess =
    (decentroRes?.status === "SUCCESS" ||
      decentroRes?.responseStatus === "SUCCESS" ||
      decentroRes?.api_status === "Success") &&
    !!digilocker_url;
  if (!apiSuccess) {
    return {
      success: false,
      status: 502,
      error:
        (decentroRes?.message as string | undefined) ||
        "Failed to initiate DigiLocker session for co-borrower",
    };
  }

  // Decentro sends the DigiLocker SMS itself when notification_channel='sms'.
  // We don't get back a per-channel ack on co-borrower today, so optimistically
  // mark sms as delivered (matches what the primary path does when its own SMS
  // send succeeds). The resend-sms endpoint will overwrite these on retry.
  const now = new Date();
  const initData: Record<string, unknown> = {
    sessionId,
    digilocker_url,
    reference_id,
    decentro_txn_id: decentroTxnId,
    // Does this link bring the PAN too?
    with_pan: withPan,
    sms_attempts: 1,
    sms_delivered_at: now.toISOString(),
    sms_failed_reason: null,
    // ID 201 gap 3: when this session started, so the status check can say
    // "expired" after COBORROWER_DIGILOCKER_VALID_HOURS.
    initiated_at: now.toISOString(),
  };

  const verificationId = await upsertCoBorrowerVerification(leadId, "aadhaar", {
    status: "in_progress",
    api_request: { reference_id, phone },
    api_response: {
      ...decentroRes,
      data: initData,
    },
    failed_reason: null,
  });

  // Mirror primary's response shape (src/app/api/admin/kyc/[leadId]/aadhaar/digilocker/initiate/route.ts:329-345)
  // so AadhaarCard.tsx:handleInitiate (which reads camelCase keys) populates
  // digilockerUrl + smsStatus + smsAttempts after a fresh init on the
  // co-borrower side too. snake_case keys are kept for any consumer that
  // already speaks them.
  return {
    success: true,
    message: "DigiLocker session initiated for co-borrower.",
    data: {
      verificationId,
      transactionId: verificationId,
      sessionId,
      digilockerUrl: digilocker_url,
      digilocker_url,
      reference_id,
      linkSent: true,
      smsStatus: "delivered" as const,
      smsStatusMessage: null,
      smsAttempts: 1,
      sentTo: { mobile: phone },
    },
  };
}

/**
 * ID 201 (28 Oct gap 3) — how long a co-borrower DigiLocker link is valid.
 * Decentro sessions are typically valid for 24 h (the resend SMS says so).
 */
export const COBORROWER_DIGILOCKER_VALID_HOURS = 24;

/**
 * ID 201 — has this co-borrower DigiLocker session run out? Only a session
 * whose start was recorded (initiated_at, since 30 Oct) can expire; an older
 * row behaves as before. Pure.
 */
export function coBorrowerDigilockerExpired(initiatedAt: unknown, now: Date = new Date()): boolean {
  if (typeof initiatedAt !== "string") return false;
  const started = new Date(initiatedAt).getTime();
  if (Number.isNaN(started)) return false;
  return now.getTime() - started > COBORROWER_DIGILOCKER_VALID_HOURS * 60 * 60 * 1000;
}

/** ID 201 — the KYC history line when the co-borrower refuses or DigiLocker fails. */
export const COBORROWER_DIGILOCKER_FAILED_STEP = "DigiLocker (Aadhaar) failed or refused (co-borrower)";

/**
 * ID 201 — the once-key of that line: per verification row and session start
 * (the row is reused when the request is run again). Pure.
 */
export function coBorrowerDigilockerFailedKey(verificationId: string, initiatedAt: unknown): string {
  return `digilocker:${verificationId}:failed:${typeof initiatedAt === "string" ? initiatedAt : ""}`;
}

/**
 * ID 201 — did the DigiLocker callback come back refused / failed for this
 * session (and nothing was fetched since)? Pure.
 */
export function coBorrowerDigilockerRefused(apiData: Record<string, unknown>): boolean {
  return apiData.consent_status === "denied" && typeof apiData.consent_given_at !== "string";
}

type StoredAadhaar = { aadhaarData: Record<string, string | null>; crossMatchResult: CrossMatchResult | null };

function storedCoBorrowerAadhaar(apiData: Record<string, unknown>): StoredAadhaar | null {
  const a = apiData.aadhaarData as Record<string, string | null> | null | undefined;
  if (!a || !(a.name || a.uid)) return null;
  return { aadhaarData: a, crossMatchResult: (apiData.crossMatchResult as CrossMatchResult | null) ?? null };
}

function fetchedAnswer(transactionId: string, initiatedAt: string | null, stored: StoredAadhaar) {
  return {
    success: true,
    message: "Co-borrower Aadhaar fetched from DigiLocker.",
    data: {
      verificationId: transactionId,
      transactionId,
      status: "document_fetched",
      initiatedAt,
      documentFetched: true,
      consentGiven: true,
      linkOpened: true,
      ...stored,
    },
  };
}

/** The co-borrower allowed DigiLocker: fetch the Aadhaar, then the PAN. For the callbacks. Never throws. */
export async function fetchCoBorrowerDigilocker(leadId: string, verificationId: string): Promise<void> {
  try {
    const r = await executeCoBorrowerDigilockerStatus(leadId, verificationId);
    if ("data" in r && r.data?.documentFetched) await takeCoBorrowerPanFromDigilocker(leadId);
  } catch (err) {
    console.error(`[Co-Borrower DigiLocker] fetching the result for ${leadId} failed:`, err);
  }
}

export async function executeCoBorrowerDigilockerStatus(
  leadId: string,
  transactionId: string,
) {
  const cb = await getCoBorrower(leadId);
  if (!cb) {
    return { success: false, status: 404, error: "Co-borrower not found" };
  }

  // The route's `transactionId` path segment is our internal verificationId
  // (KYCVER-...). Decentro's /v2/kyc/digilocker/eaadhaar expects ITS OWN
  // transaction id (decentroTxnId, captured during initiate). Without this
  // lookup, the previous code passed our KYCVER id straight to Decentro,
  // which returned an empty/error response — that's why the data table
  // showed only "Name" with leadValue and a blank Aadhaar column.
  const verRows = await db
    .select({
      id: kycVerifications.id,
      api_request: kycVerifications.api_request,
      api_response: kycVerifications.api_response,
    })
    .from(kycVerifications)
    .where(eq(kycVerifications.id, transactionId))
    .limit(1);
  const verRow = verRows[0];
  const apiResp = (verRow?.api_response ?? {}) as Record<string, unknown>;
  const apiData = (apiResp.data ?? {}) as Record<string, unknown>;
  const apiReq = (verRow?.api_request ?? {}) as Record<string, unknown>;
  const decentroTxnId =
    (apiData.decentro_txn_id as string | undefined) ||
    (apiData.decentroTxnId as string | undefined) ||
    (apiData.decentro_transaction_id as string | undefined) ||
    (apiData.transaction_id as string | undefined) ||
    (apiData.txn_id as string | undefined) ||
    (apiResp.decentroTxnId as string | undefined) ||
    (apiResp.decentro_transaction_id as string | undefined) ||
    (apiReq.decentro_txn_id as string | undefined) ||
    (apiReq.transaction_id as string | undefined) ||
    null;

  if (!decentroTxnId) {
    console.warn("[Co-Borrower DigiLocker Status] decentro_txn_id missing", {
      verificationId: transactionId,
      apiResponseDataKeys: Object.keys(apiData),
      apiResponseTopLevelKeys: Object.keys(apiResp),
      apiRequestKeys: Object.keys(apiReq),
    });
    return {
      success: false,
      status: 400,
      error:
        "Decentro transaction id missing on this verification. Click \"Re-run Aadhaar Verification\" to start a fresh DigiLocker session.",
    };
  }

  // Don't poll Decentro's eAadhaar endpoint before the customer has
  // consented — primary's status route warns that early calls can
  // invalidate the session, after which Decentro keeps returning "no
  // consent" even when the customer signs successfully. The no-segment
  // callback at src/app/api/kyc/digilocker/callback/route.ts now records
  // consent_given_at on the verification row when Decentro redirects
  // post-consent. If we don't see that timestamp yet, return a soft
  // "awaiting consent" response without ever hitting Decentro.
  const consentGivenAt =
    typeof apiData.consent_given_at === "string"
      ? (apiData.consent_given_at as string)
      : null;
  // Already-fetched data short-circuits the gate too — once we have
  // aadhaarData stored we don't need to keep polling.
  const alreadyHasData =
    !!(apiData.aadhaarData && Object.keys(apiData.aadhaarData as Record<string, unknown>).length > 0) ||
    !!apiData.proofOfIdentity ||
    !!apiData.aadhaarUid ||
    !!apiData.name;

  const initiatedAt = typeof apiData.initiated_at === "string" ? (apiData.initiated_at as string) : null;
  const expired = coBorrowerDigilockerExpired(initiatedAt);

  if (!consentGivenAt && !alreadyHasData) {
    // ID 201: the callback came back refused or failed — say so now instead
    // of "awaiting consent" until the link runs out.
    if (coBorrowerDigilockerRefused(apiData)) {
      return {
        success: true,
        message: "Co-borrower refused consent or DigiLocker failed. Start a new DigiLocker request.",
        data: {
          verificationId: transactionId,
          transactionId,
          status: "failed",
          initiatedAt,
          documentFetched: false,
          consentGiven: false,
          linkOpened: false,
          aadhaarData: {},
          crossMatchResult: null,
        },
      };
    }
    // ID 201 gap 3: never consented and the link has run out.
    if (expired) {
      return {
        success: true,
        message: "Co-borrower DigiLocker link expired. Start a new DigiLocker request.",
        data: {
          verificationId: transactionId,
          transactionId,
          status: "expired",
          initiatedAt,
          documentFetched: false,
          consentGiven: false,
          linkOpened: false,
          aadhaarData: {},
          crossMatchResult: null,
        },
      };
    }
    // Primary's status route returns success: true even pre-fetch — the
    // documentFetched boolean conveys whether eAadhaar is on file. Match
    // that so AadhaarCard's pollStatus doesn't surface this as an error
    // banner; the customer just hasn't consented yet.
    return {
      success: true,
      message: "Awaiting co-borrower consent on DigiLocker.",
      data: {
        verificationId: transactionId,
        transactionId,
        status: "awaiting_consent",
        documentFetched: false,
        consentGiven: false,
        linkOpened: false,
        aadhaarData: {},
        crossMatchResult: null,
      },
    };
  }

  // Already fetched on this session: answer from the row, do not ask DigiLocker again.
  const stored = storedCoBorrowerAadhaar(apiData);
  if (stored) return fetchedAnswer(transactionId, initiatedAt, stored);

  const reference_id = `CB-STATUS-${cb.id}-${Date.now()}`;
  const decentroRes = await digilockerGetEaadhaar({
    initial_decentro_transaction_id: decentroTxnId,
    reference_id,
  });

  // Mirror primary's status-route parsing
  // (src/app/api/admin/kyc/[leadId]/aadhaar/digilocker/status/[transactionId]/route.ts:159-200).
  // Decentro's eAadhaar response nests fields under proofOfIdentity /
  // proofOfAddress (not flat data.name). The previous co-borrower code read
  // data.name / data.aadhaarXmlUrl which only worked for an old/alternate
  // shape, so AadhaarCard ended up with `null` and the data table never
  // rendered.
  const remoteData = (decentroRes?.data ?? {}) as Record<string, unknown>;
  const poi = (remoteData.proofOfIdentity ?? {}) as Record<string, unknown>;
  const poa = (remoteData.proofOfAddress ?? {}) as Record<string, unknown>;
  const raw = (remoteData.aadhaar_data ??
    decentroRes?.kycResult ??
    remoteData) as Record<string, unknown>;

  const hasDocument =
    !!remoteData.document_fetched ||
    !!remoteData.aadhaar_data ||
    !!remoteData.kycResult ||
    !!remoteData.name ||
    !!remoteData.proofOfIdentity ||
    !!remoteData.aadhaarUid ||
    !!decentroRes?.kycResult ||
    (decentroRes?.status === "SUCCESS" &&
      typeof decentroRes?.responseKey === "string" &&
      (decentroRes.responseKey as string).includes("eaadhaar"));

  const addressParts = [
    poa.house, poa.street, poa.landmark, poa.locality,
    poa.vtc, poa.subDistrict, poa.district, poa.state, poa.pincode,
  ].filter(Boolean) as string[];
  const fullAddress =
    addressParts.length > 0
      ? addressParts.join(", ")
      : (raw.address as string | undefined) ||
        (raw.full_address as string | undefined) ||
        null;

  const aadhaarData: Record<string, string | null> = hasDocument
    ? {
        uid:
          (remoteData.aadhaarUid as string | undefined) ||
          (raw.uid as string | undefined) ||
          (raw.aadhaar_number as string | undefined) ||
          null,
        name: (poi.name as string | undefined) || (raw.name as string | undefined) || null,
        gender: (poi.gender as string | undefined) || (raw.gender as string | undefined) || null,
        dob:
          (poi.dob as string | undefined) ||
          (raw.dob as string | undefined) ||
          (raw.date_of_birth as string | undefined) ||
          null,
        careof:
          (poa.careOf as string | undefined) ||
          (poa.careof as string | undefined) ||
          (raw.careof as string | undefined) ||
          (raw.care_of as string | undefined) ||
          null,
        address: fullAddress,
        district:
          (poa.district as string | undefined) ||
          (raw.dist as string | undefined) ||
          (raw.district as string | undefined) ||
          null,
        state: (poa.state as string | undefined) || (raw.state as string | undefined) || null,
        pincode:
          (poa.pincode as string | undefined) ||
          (raw.pincode as string | undefined) ||
          (raw.zip as string | undefined) ||
          null,
        photo_base64:
          (remoteData.image as string | undefined) ||
          (raw.photo_base64 as string | undefined) ||
          (raw.photo as string | undefined) ||
          null,
        mobile:
          (poi.hashedMobileNumber as string | undefined) ||
          (raw.mobile as string | undefined) ||
          (raw.phone as string | undefined) ||
          null,
      }
    : {};

  // Cross-match against co-borrower fields (mirrors primary's
  // crossMatchAadhaarData call). Maps to the leadValue/aadhaarValue/pass
  // shape AadhaarCard.tsx:96-103 reads from.
  let crossMatchResult: CrossMatchResult | null = null;
  if (hasDocument) {
    const rawCrossMatch = crossMatchAadhaarData(
      {
        name: aadhaarData.name,
        dob: aadhaarData.dob,
        phone: aadhaarData.mobile,
        address: aadhaarData.address,
        gender: aadhaarData.gender,
        fatherOrHusbandName: aadhaarData.careof,
      },
      {
        name: cb.full_name,
        dob: cb.dob ? new Date(cb.dob).toISOString().slice(0, 10) : null,
        phone: cb.phone,
        address: cb.address || cb.current_address || null,
        gender: null,
        fatherOrHusbandName: cb.father_or_husband_name,
      },
    );
    crossMatchResult = {
      ...rawCrossMatch,
      fields: rawCrossMatch.fields.map((f) => ({
        field: f.field,
        leadValue: f.inputValue,
        aadhaarValue: f.documentValue,
        similarity: f.similarity,
        threshold: f.threshold,
        pass: f.matchResult === "strong" || f.matchResult === "moderate",
      })),
    } as unknown as CrossMatchResult;
  }

  // The callback and an open review page may both be asking. If the other one
  // has the Aadhaar by now, a failed answer here must not wipe it.
  if (!hasDocument) {
    const [fresh] = await db
      .select({ api_response: kycVerifications.api_response })
      .from(kycVerifications)
      .where(eq(kycVerifications.id, transactionId))
      .limit(1);
    const other = storedCoBorrowerAadhaar(((fresh?.api_response as { data?: Record<string, unknown> } | null)?.data ?? {}) as Record<string, unknown>);
    if (other) return fetchedAnswer(transactionId, initiatedAt, other);
  }

  // Persist normalised data into kyc_verifications.api_response.data so
  // AadhaarCard can hydrate aadhaarData / crossMatchResult on page reload
  // (we don't write a digilockerTransactions row for co-borrowers, so the
  // existingTransaction prop primary uses isn't available here).
  const verificationId = await upsertCoBorrowerVerification(leadId, "aadhaar", {
    status: hasDocument ? "success" : "in_progress",
    api_request: { transaction_id: transactionId },
    api_response: {
      ...decentroRes,
      data: {
        // Keep the session's own keys (decentro_txn_id, digilocker_url,
        // initiated_at, sms_*): the next poll and the resend SMS read them.
        ...apiData,
        ...remoteData,
        aadhaarData,
        crossMatchResult,
      },
    },
    failed_reason: hasDocument ? null : "Aadhaar document not yet fetched",
  });

  if (hasDocument) {
    // Persist eAadhaar fields onto coBorrowers columns. aadhaar_no is the
    // authoritative output of the verification and always overwritten.
    // For full_name / dob / father / address we only backfill when the
    // existing column is null/empty so dealer-entered values aren't
    // clobbered by Aadhaar text variations. The full eAadhaar payload
    // also lives in kyc_verifications.api_response.data for audit.
    const updates: Record<string, unknown> = { updated_at: new Date() };
    if (aadhaarData.uid) updates.aadhaar_no = String(aadhaarData.uid);
    if (aadhaarData.name && !cb.full_name) updates.full_name = aadhaarData.name;
    if (aadhaarData.dob && !cb.dob) {
      const normalisedDob = normalizeDobForDb(aadhaarData.dob);
      if (normalisedDob) updates.dob = normalisedDob;
    }
    if (aadhaarData.careof && !cb.father_or_husband_name) {
      updates.father_or_husband_name = aadhaarData.careof;
    }
    if (aadhaarData.address) {
      if (!cb.address) updates.address = aadhaarData.address;
      if (!cb.permanent_address) updates.permanent_address = aadhaarData.address;
    }
    await db.update(coBorrowers).set(updates).where(eq(coBorrowers.id, cb.id));
  }

  return {
    // Always success: true — primary's status route uses the same
    // convention. documentFetched conveys whether the eAadhaar is on
    // file. AadhaarCard.pollStatus's `if (!data.success) setError` path
    // is reserved for genuine errors (missing decentro_txn_id, network).
    success: true,
    message: hasDocument
      ? "Co-borrower Aadhaar fetched from DigiLocker."
      : expired
        ? "Co-borrower DigiLocker link expired. Start a new DigiLocker request."
        : "Awaiting co-borrower consent on DigiLocker.",
    data: {
      verificationId,
      transactionId,
      status: hasDocument ? "document_fetched" : expired ? "expired" : "awaiting_consent",
      initiatedAt,
      // Match primary status-route response shape (lines 297-318) so
      // AadhaarCard's pollStatus (which reads s.documentFetched +
      // s.aadhaarData + s.crossMatchResult) finds the values it expects.
      documentFetched: hasDocument,
      consentGiven: hasDocument,
      linkOpened: hasDocument,
      aadhaarData,
      crossMatchResult,
    },
  };
}

/**
 * Co-borrower variant of the DigiLocker resend-sms flow.
 *
 * Unlike the primary flow (which records sessions in `digilocker_transactions`),
 * the co-borrower DigiLocker session is stored inside
 * `kyc_verifications.api_response.data` keyed by
 * (lead_id, verification_type='aadhaar', applicant='co_borrower'). This helper
 * picks the latest such row, pulls the saved `digilocker_url` + `reference_id`
 * out of api_response, and pushes a fresh SMS to the co-borrower's phone
 * without burning a second Decentro credit.
 *
 * Returns `{ status, body }`; the calling route does
 *   NextResponse.json(result.body, { status: result.status }).
 */
export async function executeCoBorrowerDigilockerResendSms(
  leadId: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const now = new Date();

  // Latest co-borrower Aadhaar verification on this lead
  const [ver] = await db
    .select()
    .from(kycVerifications)
    .where(
      and(
        eq(kycVerifications.lead_id, leadId),
        eq(kycVerifications.verification_type, "aadhaar"),
        eq(kycVerifications.applicant, "co_borrower"),
      ),
    )
    .orderBy(desc(kycVerifications.created_at))
    .limit(1);

  if (!ver) {
    return {
      status: 404,
      body: {
        success: false,
        error: {
          message:
            "No active co-borrower DigiLocker session to resend. Create a fresh link first.",
        },
      },
    };
  }

  const apiResponse = (ver.api_response ?? {}) as Record<string, unknown>;
  const data = (apiResponse.data ?? {}) as Record<string, unknown>;
  const digilocker_url =
    typeof data.digilocker_url === "string" ? data.digilocker_url : null;
  const reference_id =
    typeof data.reference_id === "string"
      ? data.reference_id
      : `CB-RESEND-${ver.id}`;

  if (!digilocker_url) {
    return {
      status: 404,
      body: {
        success: false,
        error: {
          message:
            "DigiLocker URL missing on this co-borrower verification — create a fresh link.",
        },
      },
    };
  }

  // Pull the co-borrower's phone for the SMS target
  const [cb] = await db
    .select({ phone: coBorrowers.phone })
    .from(coBorrowers)
    .where(eq(coBorrowers.lead_id, leadId))
    .limit(1);

  const phone = cb?.phone ?? "";
  if (!phone) {
    return {
      status: 400,
      body: { success: false, error: { message: "Co-borrower phone is missing." } },
    };
  }

  // Co-borrower flow doesn't persist explicit expiry — Decentro DigiLocker
  // sessions are typically valid for 24h, so use that for the SMS body.
  const remainingHours = 24;

  const smsAttempts =
    typeof data.sms_attempts === "number" ? data.sms_attempts : 0;
  const attempt = smsAttempts + 1;
  const smsResult = await sendKycSms({
    mobile_number: phone,
    message: buildDigilockerSmsMessage(digilocker_url, remainingHours),
    reference_id: `${reference_id}-RESEND-${attempt}`,
    templateParams: [digilocker_url, String(remainingHours)],
  });

  // Mirror the primary handler: bump the counter so the UI reflects the retry
  // even on delivery failure. Keeps retry accounting honest.
  const updatedData: Record<string, unknown> = {
    ...data,
    sms_attempts: attempt,
    sms_message_id: smsResult.messageId ?? data.sms_message_id ?? null,
    sms_delivered_at: smsResult.success
      ? now.toISOString()
      : (data.sms_delivered_at ?? null),
    sms_failed_reason: smsResult.success ? null : (smsResult.error ?? "unknown"),
  };
  await db
    .update(kycVerifications)
    .set({
      api_response: { ...apiResponse, data: updatedData },
      updated_at: now,
    })
    .where(eq(kycVerifications.id, ver.id));

  const smsStatus = smsResult.success
    ? "delivered"
    : smsResult.skipped
      ? "skipped"
      : "failed";

  return {
    status: 200,
    body: {
      success: smsResult.success,
      data: {
        verificationId: ver.id,
        smsStatus,
        smsStatusMessage: smsResult.error,
        smsMessageId: smsResult.messageId,
        smsAttempts: attempt,
      },
      ...(smsResult.success
        ? {}
        : {
            error: {
              message: smsResult.skipped
                ? "SMS provider is not enabled on this deploy. Copy the link and share manually."
                : smsResult.error ?? "SMS resend failed",
            },
          }),
    },
  };
}
