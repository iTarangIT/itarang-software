/**
 * Other/Self Finance — verification runs on its own when the dealer submits
 * KYC (Kartik review, 10 Dec 2026). The dealer never presses "Run".
 *
 *   - Aadhaar: a DigiLocker link is created and sent to the customer by SMS;
 *     the dealer sees the same link on screen and can share it on WhatsApp or
 *     by email. The result is fetched by polling (dealer screen + cron).
 *   - PAN / Bank / RC: run straight away from the numbers already captured
 *     (skipped, not failed, when a number is missing).
 *   - Credit report: the existing advanceFile path.
 *
 * Every SUCCESSFUL check is charged once (step mode) through
 * chargeVerificationOnce; a check that already succeeded is never re-run.
 * All best-effort: nothing here throws back into the Submit request.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { digilockerTransactions, kycVerifications, leads } from "@/lib/db/schema";
import { isOtherFinance } from "@/lib/leads/payment-method";
import { chargeVerificationOnce } from "./verification-charge";

const LIVE_DIGI = ["initiated", "link_sent", "link_opened", "consent_given"];

async function primaryRows(leadId: string) {
  return db
    .select({ type: kycVerifications.verification_type, status: kycVerifications.status, applicant: kycVerifications.applicant })
    .from(kycVerifications)
    .where(eq(kycVerifications.lead_id, leadId));
}

const succeeded = (rows: Awaited<ReturnType<typeof primaryRows>>, type: string) =>
  rows.some((r) => r.type === type && (r.applicant ?? "primary") === "primary" && r.status === "success");

async function log(leadId: string, action: string, detail: Record<string, unknown> = {}) {
  try {
    const { recordKycEvent } = await import("@/lib/kyc/kycEventLog");
    await recordKycEvent({ leadId, action, actor: { id: null, name: "System", role: "system", type: "system" }, detail });
  } catch {}
}

/** The newest DigiLocker session for the customer that can still be used. */
export async function liveDigilocker(leadId: string) {
  const [txn] = await db
    .select()
    .from(digilockerTransactions)
    .where(and(eq(digilockerTransactions.lead_id, leadId), inArray(digilockerTransactions.status, LIVE_DIGI)))
    .orderBy(desc(digilockerTransactions.created_at))
    .limit(1);
  if (!txn) return null;
  if (txn.expires_at && new Date(txn.expires_at).getTime() < Date.now()) return null;
  return txn;
}

export interface AutoVerifyResult {
  ran: string[];
  skipped: Array<{ type: string; reason: string }>;
  digilocker: { url: string | null; transactionId: string | null } | null;
}

/** Start every check that has not succeeded yet. Safe to call again. */
export async function runAutoVerification(leadId: string, opts: { callbackBase: string | null }): Promise<AutoVerifyResult> {
  const out: AutoVerifyResult = { ran: [], skipped: [], digilocker: null };
  const [lead] = await db.select({ pm: leads.payment_method }).from(leads).where(eq(leads.id, leadId)).limit(1);
  if (!isOtherFinance(lead?.pm)) return out;
  const rows = await primaryRows(leadId);

  // Aadhaar — DigiLocker link to the customer (no second session while one is live).
  if (succeeded(rows, "aadhaar")) {
    out.skipped.push({ type: "aadhaar", reason: "already verified" });
  } else {
    const live = await liveDigilocker(leadId);
    if (live) {
      out.digilocker = { url: live.short_url || live.digilocker_url, transactionId: live.id };
      out.skipped.push({ type: "aadhaar", reason: "link already sent" });
    } else if (!opts.callbackBase) {
      out.skipped.push({ type: "aadhaar", reason: "no public callback URL configured" });
    } else {
      try {
        const { executeDigilockerInitiate } = await import("@/lib/kyc/digilocker");
        const r = await executeDigilockerInitiate(leadId, { callbackBase: opts.callbackBase, notificationChannel: "sms", linkValidityHours: 48, stampCoupon: false });
        if (r.status < 300) {
          const fresh = await liveDigilocker(leadId);
          out.digilocker = { url: fresh?.short_url || fresh?.digilocker_url || null, transactionId: fresh?.id ?? null };
          out.ran.push("aadhaar");
        } else {
          const msg = (r.body?.error as { message?: string } | undefined)?.message ?? `HTTP ${r.status}`;
          out.skipped.push({ type: "aadhaar", reason: msg });
        }
      } catch (err) {
        out.skipped.push({ type: "aadhaar", reason: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  // PAN / Bank / RC — straight from the captured numbers.
  const { runNbfcDocVerification } = await import("@/lib/nbfc/run-verification");
  for (const docKey of ["pan", "bank", "rc"] as const) {
    if (succeeded(rows, docKey)) {
      out.skipped.push({ type: docKey, reason: "already verified" });
      continue;
    }
    try {
      const r = await runNbfcDocVerification({ leadId, docKey, docFor: "primary" });
      if ("status" in r && r.status === 400) {
        out.skipped.push({ type: docKey, reason: typeof r.error === "string" ? r.error : r.error.message });
        continue;
      }
      out.ran.push(docKey);
    } catch (err) {
      out.skipped.push({ type: docKey, reason: err instanceof Error ? err.message : String(err) });
    }
  }

  await chargeSucceededChecks(leadId);

  // Credit report (and the file's own state machine).
  try {
    const { afterConsentOrSubmit } = await import("./hooks");
    await afterConsentOrSubmit(leadId, "document");
  } catch {}

  await log(
    leadId,
    `Other/Self Finance · Verification started automatically on Submit (${out.ran.join(", ") || "nothing new"})`,
    { ran: out.ran, skipped: out.skipped },
  );
  return out;
}

/** Charge every primary check that has succeeded and is not paid yet (idempotent; step mode only). */
export async function chargeSucceededChecks(leadId: string): Promise<number> {
  let total = 0;
  try {
    const rows = await primaryRows(leadId);
    for (const t of ["aadhaar", "pan", "bank", "rc"]) {
      if (succeeded(rows, t)) total += await chargeVerificationOnce(leadId, t);
    }
  } catch (err) {
    console.error(`[other-finance] charging succeeded checks for ${leadId} failed:`, err);
  }
  return total;
}

/**
 * Fetch the Aadhaar result if the customer finished DigiLocker. Called by the
 * dealer's link card (every few seconds while open) and by the maintenance
 * cron. On a result: charge it, refresh the file.
 */
export async function pollDigilockerResult(leadId: string): Promise<{ status: string | null; aadhaar: string | null }> {
  const live = await liveDigilocker(leadId);
  if (live) {
    try {
      const { executeDigilockerStatus } = await import("@/lib/kyc/digilocker");
      await executeDigilockerStatus(leadId, live.id);
    } catch (err) {
      console.error(`[other-finance] DigiLocker poll for ${leadId} failed:`, err);
    }
  }
  const rows = await primaryRows(leadId);
  const aadhaar = rows.find((r) => r.type === "aadhaar" && (r.applicant ?? "primary") === "primary")?.status ?? null;
  if (aadhaar === "success") {
    await chargeSucceededChecks(leadId);
    try {
      const { refreshByLead } = await import("./files");
      await refreshByLead(leadId);
    } catch {}
  }
  const [latest] = await db
    .select({ status: digilockerTransactions.status })
    .from(digilockerTransactions)
    .where(eq(digilockerTransactions.lead_id, leadId))
    .orderBy(desc(digilockerTransactions.created_at))
    .limit(1);
  return { status: latest?.status ?? null, aadhaar };
}

/** Cron task: every Other/Self Finance lead with a live DigiLocker session (≤ 48 h old). */
export async function pollPendingDigilockers(limit = 50): Promise<{ polled: number }> {
  const since = new Date(Date.now() - 48 * 3_600_000);
  const txns = await db
    .select({ lead_id: digilockerTransactions.lead_id, created_at: digilockerTransactions.created_at, pm: leads.payment_method })
    .from(digilockerTransactions)
    .innerJoin(leads, eq(leads.id, digilockerTransactions.lead_id))
    .where(inArray(digilockerTransactions.status, LIVE_DIGI))
    .orderBy(desc(digilockerTransactions.created_at))
    .limit(limit * 4);
  const leadIds = [...new Set(txns.filter((t) => isOtherFinance(t.pm) && t.created_at >= since).map((t) => t.lead_id))].slice(0, limit);
  for (const id of leadIds) await pollDigilockerResult(id);
  return { polled: leadIds.length };
}
