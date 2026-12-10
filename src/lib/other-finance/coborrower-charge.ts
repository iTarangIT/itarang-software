/**
 * Other/Self Finance — the optional co-borrower (9 Dec 2026).
 *
 * The dealer may add a co-borrower to an Other/Self Finance file at any time
 * (even after iTarang approved the customer). Its document checks cost the
 * dealer the same processing charge as the customer's, the same way:
 *   - Step 3 "Submit for verification" tells the dealer "₹X will be deducted…"
 *     and is refused while the wallet cannot cover it (coBorrowerWalletGate);
 *   - iTarang's co-borrower credit report does not run while the wallet is
 *     short, and the charge is taken once, on the first SUCCESSFUL co-borrower
 *     pull (chargeCoBorrowerOnce) — a failed pull costs nothing.
 *
 * Recorded as an ordinary `processing` charge line (so statements and the
 * monthly GST totals count it) whose description starts with
 * CO_BORROWER_CHARGE_PREFIX; that line is the "already charged" marker — no
 * schema change. The plan's own processing_charge_ledger_id stays the
 * customer's.
 */
import { and, eq, like } from "drizzle-orm";
import { db } from "@/lib/db";
import { dealerWalletLedger, leads, otherFinancePlans } from "@/lib/db/schema";
import { isOtherFinance } from "@/lib/leads/payment-method";

import { CO_BORROWER_CHARGE_PREFIX, decideCoBorrowerWalletGate, type CoBorrowerWalletGate } from "./coborrower-charge-rules";

export { CO_BORROWER_CHARGE_PREFIX, decideCoBorrowerWalletGate, type CoBorrowerWalletGate } from "./coborrower-charge-rules";

const NOT_APPLICABLE: CoBorrowerWalletGate = {
  applies: false,
  charge: 0,
  balance: 0,
  alreadyCharged: false,
  ok: true,
  message: "",
  rechargeUrl: "/dealer-portal/other-finance/wallet",
};

type PlanLite = { id: string; dealer_code: string; file_no: string; lead_id: string; full_file: boolean };

async function planForLead(leadId: string): Promise<{ paymentMethod: string | null; plan: PlanLite | null }> {
  const [lead] = await db.select({ pm: leads.payment_method }).from(leads).where(eq(leads.id, leadId)).limit(1);
  if (!isOtherFinance(lead?.pm)) return { paymentMethod: lead?.pm ?? null, plan: null };
  const [plan] = await db
    .select({ id: otherFinancePlans.id, dealer_code: otherFinancePlans.dealer_code, file_no: otherFinancePlans.file_no, lead_id: otherFinancePlans.lead_id, charge_mode: otherFinancePlans.charge_mode, ff: otherFinancePlans.full_file_charge_ledger_id })
    .from(otherFinancePlans)
    .where(eq(otherFinancePlans.lead_id, leadId))
    .limit(1);
  if (!plan) return { paymentMethod: lead?.pm ?? null, plan: null };
  return { paymentMethod: lead?.pm ?? null, plan: { id: plan.id, dealer_code: plan.dealer_code, file_no: plan.file_no, lead_id: plan.lead_id, full_file: plan.charge_mode === "full_file" || !!plan.ff } };
}

async function chargeLine(planId: string, tx: Pick<typeof db, "select"> = db) {
  const [line] = await tx
    .select({ id: dealerWalletLedger.id })
    .from(dealerWalletLedger)
    .where(
      and(
        eq(dealerWalletLedger.plan_id, planId),
        eq(dealerWalletLedger.kind, "charge"),
        eq(dealerWalletLedger.charge_type, "processing"),
        like(dealerWalletLedger.description, `${CO_BORROWER_CHARGE_PREFIX}%`),
      ),
    )
    .limit(1);
  return line ?? null;
}

/** Load the numbers for a lead and decide. Never throws: on any failure the gate does not apply. */
export async function coBorrowerWalletGate(leadId: string): Promise<CoBorrowerWalletGate> {
  try {
    const { paymentMethod, plan } = await planForLead(leadId);
    if (!plan) return NOT_APPLICABLE;
    const [{ effectivePrices }, { getOrCreateDealerWallet, n }] = await Promise.all([import("./settings"), import("./wallet")]);
    const [prices, wallet, line] = await Promise.all([
      effectivePrices(plan.dealer_code),
      getOrCreateDealerWallet(plan.dealer_code),
      chargeLine(plan.id),
    ]);
    return decideCoBorrowerWalletGate({
      paymentMethod,
      hasPlan: true,
      charge: plan.full_file ? 0 : prices.processing_charge,
      balance: n(wallet.balance),
      alreadyCharged: !!line || plan.full_file,
    });
  } catch (err) {
    console.error(`[other-finance] co-borrower wallet gate for lead ${leadId} failed — not applied:`, err);
    return NOT_APPLICABLE;
  }
}

/**
 * After a SUCCESSFUL co-borrower credit report: take the charge once per file.
 * Serialised on the plan row so two concurrent pulls cannot both charge.
 * Returns the rupees charged (0 when not applicable / already charged).
 * A short wallet is logged on the file's KYC history, never thrown — the
 * report already ran.
 */
export async function chargeCoBorrowerOnce(leadId: string, by: string | null): Promise<number> {
  const { plan } = await planForLead(leadId);
  if (!plan) return 0;
  if (plan.full_file) return 0; // E-408: the one-time file fee covers the co-borrower too
  const [{ effectivePrices }, { postDealerCharge, InsufficientFundsError }] = await Promise.all([import("./settings"), import("./wallet")]);
  const prices = await effectivePrices(plan.dealer_code);
  if (!(prices.processing_charge > 0)) return 0;
  try {
    return await db.transaction(async (tx) => {
      await tx.select({ id: otherFinancePlans.id }).from(otherFinancePlans).where(eq(otherFinancePlans.id, plan.id)).limit(1).for("update");
      if (await chargeLine(plan.id, tx)) return 0;
      await postDealerCharge({
        tx,
        dealerCode: plan.dealer_code,
        chargeType: "processing",
        amount: prices.processing_charge,
        description: `${CO_BORROWER_CHARGE_PREFIX} · ${plan.file_no} · co-borrower credit report + checks`,
        planId: plan.id,
        leadId: plan.lead_id,
        postedBy: by,
        reason: "co_borrower",
      });
      return prices.processing_charge;
    });
  } catch (err) {
    if (!(err instanceof InsufficientFundsError)) throw err;
    try {
      const { recordKycEvent } = await import("@/lib/kyc/kycEventLog");
      await recordKycEvent({
        leadId,
        action: `Other/Self Finance · Co-borrower charge ₹${prices.processing_charge} pending — wallet did not cover it`,
        actor: { id: null, name: "System", role: "system", type: "system" },
        detail: { plan_id: plan.id, file_no: plan.file_no },
      });
    } catch {}
    return 0;
  }
}
