import { and, eq, isNull, or } from "drizzle-orm";

import { db } from "@/lib/db";
import { kycVerifications } from "@/lib/db/schema";
import { verifyBankAccount } from "@/lib/decentro";
import { bankAccountIsValid, bankHolderName } from "@/lib/kyc/bank-outcome";

export type BankVerificationInput = {
  accountNumber: string;
  ifsc: string;
  name?: string;
  performNameMatch?: boolean;
  validationType?: 'penniless' | 'pennydrop' | 'hybrid';
};

export type BankVerificationResult = {
  success: boolean;
  responseStatus?: string;
  message?: string;
  data: (Record<string, unknown> & { verificationId?: string }) | null;
};

export type BankVerificationError = {
  success: false;
  status: number;
  error: string | { message: string; code?: string };
};

export async function executeBankVerification(
  leadId: string,
  input: BankVerificationInput,
): Promise<BankVerificationResult | BankVerificationError> {
  const { accountNumber, ifsc, validationType } = input;
  const name = bankHolderName(input.name);
  // Decentro refuses a name match without a name.
  const performNameMatch = !!input.performNameMatch && !!name;

  if (!accountNumber || !ifsc) {
    return {
      success: false,
      status: 400,
      error: "account_number and ifsc are required",
    };
  }

  const decentroRes = await verifyBankAccount({
    account_number: accountNumber,
    ifsc: ifsc.toUpperCase().trim(),
    name: name ?? undefined,
    perform_name_match: performNameMatch,
    validation_type: validationType,
  });

  console.log("[Decentro Bank V2] Response:", JSON.stringify(decentroRes));

  // Decentro client signals missing env vars via an explicit "must be set"
  // message. Translate that into a 503 with a stable error code so the UI
  // can render a configuration banner (instead of exposing env var names).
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

  const success = bankAccountIsValid(decentroRes);

  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10).replace(/-/g, "");
  const seq = Math.floor(Math.random() * 10000)
    .toString()
    .padStart(4, "0");

  // Filter by applicant so a co-borrower bank row doesn't get hijacked by
  // primary's update — see the matching CIBIL fix in
  // src/app/api/admin/kyc/[leadId]/cibil/score/route.ts. The previous
  // unfiltered upsert produced rows with primary's data tagged co_borrower,
  // and the Final Decision validator wouldn't find a primary verification.
  const existing = await db
    .select({ id: kycVerifications.id })
    .from(kycVerifications)
    .where(
      and(
        eq(kycVerifications.lead_id, leadId),
        eq(kycVerifications.verification_type, "bank"),
        or(
          eq(kycVerifications.applicant, "primary"),
          isNull(kycVerifications.applicant),
        ),
      ),
    )
    .limit(1);

  const verificationId = existing[0]?.id || `KYCVER-${dateStr}-${seq}`;

  const verData = {
    status: success ? ("success" as const) : ("failed" as const),
    api_provider: "decentro",
    api_request: {
      account_number: accountNumber,
      ifsc,
      perform_name_match: performNameMatch,
      validation_type: validationType,
      name_sent: !!name,
    },
    api_response: decentroRes,
    failed_reason: success
      ? null
      : (decentroRes.message as string | undefined) || "Bank verification failed",
    completed_at: now,
    updated_at: now,
  };

  if (existing.length > 0) {
    await db
      .update(kycVerifications)
      .set(verData)
      .where(eq(kycVerifications.id, existing[0].id));
  } else {
    await db.insert(kycVerifications).values({
      id: verificationId,
      lead_id: leadId,
      verification_type: "bank",
      applicant: "primary",
      submitted_at: now,
      created_at: now,
      ...verData,
    });
  }

  // Decentro v2 /core_banking returns fields at the top level (no `data` envelope).
  // Pass the whole response through so the UI can read accountStatus, beneficiaryName,
  // bankReferenceNumber, etc. directly.
  const nested = (decentroRes.data || null) as Record<string, unknown> | null;
  const data: Record<string, unknown> = { ...decentroRes, ...(nested || {}), verificationId };

  return {
    success,
    responseStatus: decentroRes.responseStatus,
    message: decentroRes.message as string | undefined,
    data,
  };
}
