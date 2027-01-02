/**
 * Other/Self Finance — per-check charges and the one-time full-file fee
 * (E-408, Kartik review 10 Dec 2026).
 *
 * The Sales Head sets a charge mode per dealer (E-409; the dealer cannot change it):
 *   - "step"      — Aadhaar / PAN / Bank / RC are each charged ONCE per file,
 *                   on the first SUCCESSFUL result (a failed check retries for
 *                   free); the credit report keeps the processing charge and
 *                   dispatch the disbursal charge.
 *   - "full_file" — ONE fee for the whole file, taken at KYC Submit, never
 *                   refunded; no other charge on that file afterwards.
 *
 * The mode is frozen on the file (`other_finance_plans.charge_mode`) at Submit,
 * so changing it later only affects files not yet submitted.
 *
 * "Already paid" markers: `verification_charges[type]` (ledger id) and
 * `full_file_charge_ledger_id`. Every charge locks the plan row first so two
 * concurrent results cannot both charge.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { leads, otherFinancePlans } from "@/lib/db/schema";
import { isOtherFinance } from "@/lib/leads/payment-method";
import { checksAtSubmit, isChargeMode, VERIFICATION_LABELS, VERIFICATION_TYPES, type ChargeMode, type EffectivePrices, type VerificationType } from "./rules";

type PlanModeFields = { charge_mode?: string | null };

/** The mode that applies to a file: frozen on the file, else the dealer's current setting. */
export function planChargeMode(plan: PlanModeFields | null | undefined, prices: Pick<EffectivePrices, "charge_mode">): ChargeMode {
  return isChargeMode(plan?.charge_mode) ? plan!.charge_mode as ChargeMode : prices.charge_mode;
}

export function paidChecks(plan: { verification_charges?: unknown } | null | undefined): Partial<Record<VerificationType, string>> {
  const v = plan?.verification_charges;
  return v && typeof v === "object" ? (v as Partial<Record<VerificationType, string>>) : {};
}

/** Map a kyc_verifications.verification_type to a priced check (null = not priced). */
export function priceKeyOf(verificationType: string | null | undefined): VerificationType | null {
  const t = String(verificationType ?? "").toLowerCase();
  if (t === "aadhaar" || t === "aadhaar_digilocker" || t === "digilocker") return "aadhaar";
  if (t === "pan") return "pan";
  if (t === "bank" || t === "bank_account" || t === "penny_drop") return "bank";
  if (t === "rc" || t === "vehicle_rc") return "rc";
  return (VERIFICATION_TYPES as readonly string[]).includes(t) ? (t as VerificationType) : null;
}

async function ofPlanForLead(leadId: string) {
  const [lead] = await db.select({ pm: leads.payment_method }).from(leads).where(eq(leads.id, leadId)).limit(1);
  if (!isOtherFinance(lead?.pm)) return null;
  const [plan] = await db.select().from(otherFinancePlans).where(eq(otherFinancePlans.lead_id, leadId)).limit(1);
  return plan ?? null;
}

async function logPending(leadId: string, action: string, detail: Record<string, unknown>) {
  try {
    const { recordKycEvent } = await import("@/lib/kyc/kycEventLog");
    await recordKycEvent({ leadId, action, actor: { id: null, name: "System", role: "system", type: "system" }, detail });
  } catch {}
}

/**
 * After a SUCCESSFUL check on an Other/Self Finance lead: charge it once
 * (step mode only). Returns the rupees charged. Never throws for a short
 * wallet (the check already ran) — it is logged on the KYC history instead.
 * Safe to call for any lead: does nothing outside Other/Self Finance.
 */
export async function chargeVerificationOnce(leadId: string, verificationType: string, by: string | null = null): Promise<number> {
  const type = priceKeyOf(verificationType);
  if (!type) return 0;
  try {
    const plan = await ofPlanForLead(leadId);
    if (!plan) return 0;
    const [{ effectivePrices }, { postDealerCharge, InsufficientFundsError }] = await Promise.all([import("./settings"), import("./wallet")]);
    const prices = await effectivePrices(plan.dealer_code);
    if (planChargeMode(plan, prices) === "full_file") return 0;
    // E-409 — a check this file does not need is never charged, even when run by hand.
    if (!checksAtSubmit(plan, prices).includes(type)) return 0;
    const amount = prices.verification_prices[type];
    if (!(amount > 0)) return 0;
    try {
      return await db.transaction(async (tx) => {
        const [locked] = await tx.select().from(otherFinancePlans).where(eq(otherFinancePlans.id, plan.id)).limit(1).for("update");
        const paid = paidChecks(locked);
        if (paid[type]) return 0;
        const line = await postDealerCharge({
          tx,
          dealerCode: plan.dealer_code,
          chargeType: "verification",
          amount,
          description: `Verification charge · ${VERIFICATION_LABELS[type]} · ${plan.file_no}`,
          planId: plan.id,
          leadId: plan.lead_id,
          postedBy: by,
          reason: type,
        });
        await tx
          .update(otherFinancePlans)
          .set({ verification_charges: { ...paid, [type]: line?.id ?? "charged" }, charge_mode: locked?.charge_mode ?? "step", updated_at: new Date() })
          .where(eq(otherFinancePlans.id, plan.id));
        return amount;
      });
    } catch (err) {
      if (!(err instanceof InsufficientFundsError)) throw err;
      await logPending(leadId, `Other/Self Finance · ${VERIFICATION_LABELS[type]} charge ₹${amount} pending — wallet did not cover it`, { plan_id: plan.id, file_no: plan.file_no, type });
      return 0;
    }
  } catch (err) {
    console.error(`[other-finance] verification charge (${verificationType}) for lead ${leadId} failed:`, err);
    return 0;
  }
}

export class FullFileChargeError extends Error {
  status = 402;
  constructor(message: string) { super(message); }
}

/**
 * At KYC Submit: freeze the dealer's charge mode and required checks on the file and, in
 * full-file mode, take the one-time fee (idempotent). Throws
 * FullFileChargeError (402) when the wallet cannot cover the fee.
 * Returns { mode, charged }.
 */
export async function freezeModeAndChargeAtSubmit(leadId: string, by: string | null): Promise<{ mode: ChargeMode | null; charged: number }> {
  const plan = await ofPlanForLead(leadId);
  if (!plan) return { mode: null, charged: 0 };
  const [{ effectivePrices }, { postDealerCharge, InsufficientFundsError, getOrCreateDealerWallet, n }, { insufficientFundsMessage }] = await Promise.all([
    import("./settings"),
    import("./wallet"),
    import("./rules"),
  ]);
  const prices = await effectivePrices(plan.dealer_code);
  // The dealer's current setting applies while nothing has been charged on the
  // file yet; once a step charge was taken the file stays step-by-step.
  const nothingCharged = !plan.processing_charge_ledger_id && !plan.full_file_charge_ledger_id && Object.keys(paidChecks(plan)).length === 0;
  const mode: ChargeMode = nothingCharged ? prices.charge_mode : planChargeMode(plan, prices);
  // E-409 — the required checks are frozen the same way; their presence also marks the file as submitted.
  const required_checks = nothingCharged || !Array.isArray(plan.required_checks) ? prices.checks : checksAtSubmit(plan, prices);
  if (mode !== "full_file") {
    await db.update(otherFinancePlans).set({ charge_mode: mode, required_checks, updated_at: new Date() }).where(eq(otherFinancePlans.id, plan.id));
    return { mode, charged: 0 };
  }
  const amount = prices.full_file_charge;
  try {
    const charged = await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(otherFinancePlans).where(eq(otherFinancePlans.id, plan.id)).limit(1).for("update");
      if (locked?.full_file_charge_ledger_id) return 0;
      const line = amount > 0
        ? await postDealerCharge({
            tx,
            dealerCode: plan.dealer_code,
            chargeType: "full_file",
            amount,
            description: `One-time file fee · ${plan.file_no} · verification to disbursal`,
            planId: plan.id,
            leadId: plan.lead_id,
            postedBy: by,
            reason: "full_file",
          })
        : null;
      await tx
        .update(otherFinancePlans)
        .set({ charge_mode: "full_file", required_checks, full_file_charge_ledger_id: line?.id ?? null, updated_at: new Date() })
        .where(eq(otherFinancePlans.id, plan.id));
      return amount > 0 ? amount : 0;
    });
    return { mode, charged };
  } catch (err) {
    if (err instanceof InsufficientFundsError) {
      const w = await getOrCreateDealerWallet(plan.dealer_code);
      throw new FullFileChargeError(insufficientFundsMessage(n(w.balance), amount));
    }
    throw err;
  }
}

/** KYC was submitted on this file (freezeModeAndChargeAtSubmit ran, or the E-409 migration stamped an older file). */
export function isSubmitted(plan: { required_checks?: unknown } | null | undefined): boolean {
  return Array.isArray(plan?.required_checks);
}

/** A full-file file whose one-time fee is still to be taken. A ₹0 fee is settled by submitting. */
export function fullFileFeeDue(
  plan: { charge_mode?: string | null; full_file_charge_ledger_id?: string | null; required_checks?: unknown },
  prices: Pick<EffectivePrices, "full_file_charge">,
): boolean {
  return isFullFilePlan(plan) && !plan.full_file_charge_ledger_id && !(prices.full_file_charge <= 0 && isSubmitted(plan));
}

/**
 * Full-file files pay nothing else: processing / disbursal / co-borrower
 * charges skip them. The mode is stamped on the file when it opens and
 * re-stamped at Submit; a file with no stamp (opened before E-408) is
 * step-by-step.
 */
export function isFullFilePlan(plan: { charge_mode?: string | null; full_file_charge_ledger_id?: string | null } | null | undefined): boolean {
  return !!plan && (plan.charge_mode === "full_file" || !!plan.full_file_charge_ledger_id);
}
