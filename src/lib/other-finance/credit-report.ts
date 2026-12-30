/**
 * Other Finance — the credit report (doc §3). Wraps the existing bureau pull
 * (`executeCibilScore`, provider-routed Equifax/CIBIL) with the three controls:
 *   1. per-dealer "Automatic credit report" switch (auto | manual)
 *   2. Admin / Sales Head "Run credit report" button (manual mode, re-runs)
 *   3. the wallet: the report NEVER runs when the balance is short
 * Charged on SUCCESS only, once per file: a failed / no-history pull costs
 * nothing, and a re-run or an ask-document re-check is free (doc §4.4).
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { kycVerifications, otherFinancePlans, otherFinanceVerifications } from "@/lib/db/schema";
import { isTransientAnswer } from "./check-rules";
import { OfError } from "./errors";
import { planChecks } from "./rules";
import { fullFileFeeDue } from "./verification-charge";
import { finishToDecision, getVerification, requirePlan, type PlanRow, type VerificationRow } from "./files";
import { effectivePrices, getDealerConfig, type DealerConfigRow, type EffectivePrices } from "./settings";
import { InsufficientFundsError, getOrCreateDealerWallet, n, postDealerCharge } from "./wallet";

export interface RunArgs {
  /** users.id of the person pressing the button; null for the automatic run. */
  by: string | null;
  byName?: string | null;
  mode: "auto" | "manual";
  /** Needed for a second run inside `report_rerun_days`. */
  reason?: string | null;
}

export type RunResult =
  | { ok: true; score: number | null; verificationId: string | null; charged: number }
  | { ok: false; error: string; code: string };

export interface Blocker {
  code: "status" | "not_required" | "consent" | "wallet" | "rerun_window" | "running";
  message: string;
}

/** "running" left behind by a process that stopped half way (deploy, crash). */
function staleRun(v: VerificationRow, now: Date): boolean {
  return now.getTime() - new Date(v.updated_at).getTime() > STALE_REPORT_MS;
}
// Longer than two tries of the score plus the report can take.
export const STALE_REPORT_MS = 5 * 60_000;

/** Why the "Run credit report" button is disabled (empty = may run). Pure once the inputs are loaded. */
export function creditReportBlockers(
  plan: PlanRow,
  v: VerificationRow,
  prices: EffectivePrices,
  walletBalance: number,
  consentDone: boolean,
  now: Date = new Date(),
): Blocker[] {
  const out: Blocker[] = [];
  if (["approved", "rejected", "active", "closed", "cancelled"].includes(plan.status)) {
    out.push({ code: "status", message: "The file is already decided." });
  }
  if (!planChecks(plan, prices).includes("credit_report")) {
    out.push({ code: "not_required", message: "The credit report is switched off for this dealer (dealer configuration › Checks)." });
  }
  if (!consentDone) out.push({ code: "consent", message: "Customer consent is not complete." });
  if (v.credit_report_status === "running" && !staleRun(v, now)) out.push({ code: "running", message: "A report is running right now." });
  const fullFile = plan.charge_mode === "full_file" || !!plan.full_file_charge_ledger_id;
  if (fullFileFeeDue(plan, prices)) {
    out.push({ code: "wallet", message: "The one-time file fee is taken at KYC Submit — submit the file first." });
  } else if (!fullFile && !plan.processing_charge_ledger_id && walletBalance < prices.processing_charge) {
    out.push({ code: "wallet", message: `Dealer wallet ₹${Math.round(walletBalance)} is below the ₹${prices.processing_charge} processing charge.` });
  }
  // Only a successful pull starts the re-run window — a failed / errored pull may be retried freely.
  if (v.credit_report_status === "done" && v.credit_report_run_at && v.credit_report_runs > 0) {
    const days = (now.getTime() - new Date(v.credit_report_run_at).getTime()) / 86_400_000;
    if (days < prices.report_rerun_days) {
      out.push({ code: "rerun_window", message: `Pulled ${Math.floor(days)} day(s) ago — a reason is needed to pull again within ${prices.report_rerun_days} days.` });
    }
  }
  return out;
}

export async function runCreditReport(planId: string, args: RunArgs): Promise<RunResult> {
  const plan = await requirePlan(planId);
  const v = await getVerification(planId);
  if (!v) return { ok: false, error: "Verification row missing", code: "no_verification" };
  const cfg: DealerConfigRow = await getDealerConfig(plan.dealer_code);
  const prices = await effectivePrices(plan.dealer_code, cfg);
  const wallet = await getOrCreateDealerWallet(plan.dealer_code);
  const { isConsentCompleted } = await import("@/lib/kyc/admin-workflow");
  const consentDone = await isConsentCompleted(plan.lead_id);

  const blockers = creditReportBlockers(plan, v, prices, n(wallet.balance), consentDone).filter(
    (b) => !(b.code === "rerun_window" && args.reason?.trim()),
  );
  if (blockers.length) {
    const b = blockers[0];
    return { ok: false, error: b.message, code: b.code };
  }

  const now = new Date();
  // Claimed in one step, so two callers at once cannot both pull (and pay the bureau twice).
  const claimed = await db
    .update(otherFinanceVerifications)
    .set({ credit_report_status: "running", credit_report_error: null, updated_at: now })
    .where(
      and(
        eq(otherFinanceVerifications.plan_id, planId),
        sql`(${otherFinanceVerifications.credit_report_status} IS DISTINCT FROM 'running' OR ${otherFinanceVerifications.updated_at} < ${new Date(now.getTime() - STALE_REPORT_MS).toISOString()}::timestamptz)`,
      ),
    )
    .returning({ id: otherFinanceVerifications.plan_id });
  if (!claimed.length) return { ok: false, error: "A report is running right now.", code: "running" };

  let score: number | null = null;
  let verificationId: string | null = null;
  let errorText: string | null = null;
  try {
    const { executeCibilReport, executeCibilScore } = await import("@/lib/kyc/cibil-verification");
    let r = await executeCibilScore(plan.lead_id, { applicant: "primary" });
    // The bureau did not answer (not "no score"): once more straight away.
    if (!r.success && (r.status === 500 || isTransientAnswer(r.data?.rawResponse))) r = await executeCibilScore(plan.lead_id, { applicant: "primary" });
    // No score from the quick call: the full report often still has one, or their loans.
    if (!r.success && r.status !== 400) {
      const full = await executeCibilReport(plan.lead_id, { applicant: "primary", afterScore: true });
      if (full.success && !full.data?.consumerNotFound) r = full;
    } else if (r.success) {
      // The full report follows on its own; the score is not held up for it.
      void executeCibilReport(plan.lead_id, { applicant: "primary", afterScore: true }).catch((err) => console.error(`[other-finance] full credit report for ${plan.lead_id} failed:`, err));
    }
    if (r.success) {
      const d = (r.data ?? {}) as Record<string, unknown>;
      score = typeof d.score === "number" ? d.score : Number(d.score) || null;
      verificationId = typeof d.verificationId === "string" ? d.verificationId : null;
    } else {
      errorText = r.error?.message || "The bureau did not return a score";
    }
  } catch (err) {
    errorText = err instanceof Error ? err.message : String(err);
  }

  if (errorText) {
    await db
      .update(otherFinanceVerifications)
      .set({
        credit_report_status: "failed",
        credit_report_error: errorText.slice(0, 500),
        credit_report_runs: v.credit_report_runs + 1,
        credit_report_run_at: now,
        credit_report_run_by: args.by,
        updated_at: now,
      })
      .where(eq(otherFinanceVerifications.plan_id, planId));
    // Leave it where Admin can press the button again (not charged).
    if (plan.status !== "report_pending" && plan.status !== "needs_decision") {
      await db.update(otherFinancePlans).set({ status: "report_pending", updated_at: now }).where(eq(otherFinancePlans.id, planId));
    }
    await logStep(plan, args, `Credit report failed — ${errorText}`);
    return { ok: false, error: errorText, code: "provider_failed" };
  }

  const charged = await recordReport(plan, v, cfg, prices, args, { score, verificationId, at: now });
  return { ok: true, score, verificationId, charged };
}

/**
 * The automatic pull failed and somebody then pulled the score by hand on the KYC
 * review page: use that result instead of leaving the file on "report pending".
 * Charged like any other successful pull. False = no newer successful result.
 */
export async function adoptManualReport(plan: PlanRow, v: VerificationRow, cfg: DealerConfigRow, prices: EffectivePrices): Promise<boolean> {
  if (v.credit_report_status !== "failed") return false;
  const [row] = await db
    .select({ id: kycVerifications.id, status: kycVerifications.status, score: kycVerifications.match_score, at: kycVerifications.completed_at })
    .from(kycVerifications)
    .where(and(eq(kycVerifications.lead_id, plan.lead_id), eq(kycVerifications.verification_type, "cibil"), sql`coalesce(${kycVerifications.applicant}, 'primary') = 'primary'`))
    .orderBy(desc(kycVerifications.updated_at))
    .limit(1);
  if (row?.status !== "success" || !row.at) return false;
  if (v.credit_report_run_at && new Date(row.at) <= new Date(v.credit_report_run_at)) return false;
  // Claim it, so two callers at once cannot both charge.
  const claimed = await db
    .update(otherFinanceVerifications)
    .set({ credit_report_status: "running", updated_at: new Date() })
    .where(and(eq(otherFinanceVerifications.plan_id, plan.id), eq(otherFinanceVerifications.credit_report_status, "failed")))
    .returning({ id: otherFinanceVerifications.plan_id });
  if (!claimed.length) return false;
  try {
    await recordReport(plan, v, cfg, prices, { by: null, byName: "System", mode: "manual" }, { score: Number(row.score) || null, verificationId: row.id, at: new Date(row.at) });
  } catch (err) {
    // Hand the claim back, or the file would say "running" for ever.
    await db
      .update(otherFinanceVerifications)
      .set({ credit_report_status: "failed" })
      .where(and(eq(otherFinanceVerifications.plan_id, plan.id), eq(otherFinanceVerifications.credit_report_status, "running")));
    throw err;
  }
  return true;
}

/** A successful pull: charge once per file, store the score, release the file. Returns the rupees charged. */
async function recordReport(
  plan: PlanRow,
  v: VerificationRow,
  cfg: DealerConfigRow,
  prices: EffectivePrices,
  args: RunArgs,
  report: { score: number | null; verificationId: string | null; at: Date },
): Promise<number> {
  const { score, verificationId } = report;
  const planId = plan.id;
  const now = new Date();
  let charged = 0;
  const coveredByFileFee = plan.charge_mode === "full_file" || !!plan.full_file_charge_ledger_id;
  if (!coveredByFileFee && !plan.processing_charge_ledger_id && prices.processing_charge > 0) {
    try {
      const line = await postDealerCharge({
        dealerCode: plan.dealer_code,
        chargeType: "processing",
        amount: prices.processing_charge,
        description: `Processing charge · ${plan.file_no} · credit report + checks`,
        planId: plan.id,
        leadId: plan.lead_id,
        postedBy: args.by,
      });
      if (line) {
        charged = prices.processing_charge;
        await db
          .update(otherFinancePlans)
          .set({ processing_charge_ledger_id: line.id, processing_charge_amount: String(prices.processing_charge), updated_at: now })
          .where(eq(otherFinancePlans.id, planId));
      }
    } catch (err) {
      // Raced with another debit — the report ran, so keep the result but say so.
      if (err instanceof InsufficientFundsError) {
        console.warn("[other-finance] report ran but the wallet could not be charged:", plan.id);
      } else throw err;
    }
  }

  await db
    .update(otherFinanceVerifications)
    .set({
      credit_report_status: "done",
      credit_score: score,
      credit_verification_id: verificationId,
      credit_report_runs: v.credit_report_runs + 1,
      credit_report_run_at: report.at,
      credit_report_run_by: args.by,
      credit_report_error: null,
      updated_at: now,
    })
    .where(eq(otherFinanceVerifications.plan_id, planId));

  await logStep(plan, args, score != null ? `Credit report pulled — score ${score}` : "Credit report pulled — no score returned");

  const fresh = await requirePlan(planId);
  const freshV = (await getVerification(planId))!;
  if (["checks_pending", "waiting_wallet", "report_pending"].includes(fresh.status)) {
    await finishToDecision(fresh, freshV, cfg, prices);
  }
  return charged;
}

async function logStep(plan: PlanRow, args: RunArgs, line: string) {
  try {
    const { recordKycEvent } = await import("@/lib/kyc/kycEventLog");
    await recordKycEvent({
      leadId: plan.lead_id,
      action: `Other/Self Finance · ${line}`,
      actor: { id: args.by, name: args.byName ?? (args.by ? null : "System"), role: args.by ? null : "system", type: args.by ? "itarang" : "system" },
      detail: { plan_id: plan.id, file_no: plan.file_no, mode: args.mode },
    });
  } catch (err) {
    console.warn("[other-finance] KYC history line failed:", err instanceof Error ? err.message : err);
  }
}

export { OfError };
