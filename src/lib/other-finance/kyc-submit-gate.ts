/**
 * Other/Self Finance — the wallet gate on the dealer's "Submit for
 * verification" (8 Dec 2026).
 *
 * Once the coupon is reserved on an Other Finance file, the dealer is told
 * "₹X will be deducted from your wallet for document verification" (X = the
 * dealer's effective processing charge). If the wallet cannot cover it the
 * submit is refused and the Recharge option is shown instead — the file would
 * otherwise sit in `waiting_wallet` after submit, which nobody wanted.
 *
 * Nothing is charged here: the charge itself is still posted when the credit
 * report succeeds (credit-report.ts). This only decides whether the dealer may
 * press Submit, and says why not.
 *
 * Never throws on the read path: with the Other Finance tables missing
 * (E-404 not applied) or any other failure the gate does not apply, so a
 * submit is never blocked by a broken check — the pre-existing `waiting_wallet`
 * stage still catches a short wallet after submit.
 */
import { isOtherFinance } from "@/lib/leads/payment-method";
import { checksAtSubmit, rupees } from "./rules";

export interface KycSubmitWalletGate {
  /** False for every file that is not Other/Self Finance — show nothing. */
  applies: boolean;
  /** The dealer's effective processing charge in rupees. */
  charge: number;
  balance: number;
  /** The processing charge was already taken on this file (re-submit). */
  alreadyCharged: boolean;
  /** May the dealer submit? */
  ok: boolean;
  /** Sentence for the notice / the refusal. */
  message: string;
  /** Where "Recharge" takes the dealer. */
  rechargeUrl: string;
}

const NOT_APPLICABLE: KycSubmitWalletGate = {
  applies: false,
  charge: 0,
  balance: 0,
  alreadyCharged: false,
  ok: true,
  message: "",
  rechargeUrl: "/dealer-portal/other-finance/wallet",
};

/** Pure: the decision + wording once the numbers are known. */
export function decideKycSubmitWalletGate(args: {
  paymentMethod: string | null | undefined;
  charge: number;
  balance: number;
  alreadyCharged: boolean;
  /** E-408 — 'full_file' changes the wording; default = the step-by-step wording. */
  mode?: "step" | "full_file";
  /** E-408 — step mode: itemised breakdown, e.g. "Aadhaar ₹20 · PAN ₹20 · …". */
  breakdown?: string;
  /** E-408 — step mode: what is still taken later, at dispatch. */
  laterCharge?: number;
}): KycSubmitWalletGate {
  if (!isOtherFinance(args.paymentMethod)) return NOT_APPLICABLE;
  const charge = Math.max(0, Math.round(args.charge));
  const balance = Math.max(0, args.balance);
  const base = { ...NOT_APPLICABLE, applies: true, charge, balance, alreadyCharged: args.alreadyCharged };
  const fullFile = args.mode === "full_file";
  if (args.alreadyCharged || charge === 0) {
    return {
      ...base,
      ok: true,
      message: fullFile
        ? "The one-time fee for this file is already paid from your wallet — nothing more will be deducted."
        : "The document verification charge for this file is already paid from your wallet.",
    };
  }
  if (balance >= charge) {
    const later = args.laterCharge && args.laterCharge > 0 ? ` and ${rupees(args.laterCharge)} at dispatch` : "";
    return {
      ...base,
      ok: true,
      message: fullFile
        ? `${rupees(charge)} will be deducted once from your wallet for the complete file — verification to disbursal (balance ${rupees(balance)}). No other charge on this file.`
        : args.breakdown
          ? `Up to ${rupees(charge)} will be deducted from your wallet as each check succeeds (${args.breakdown})${later} (balance ${rupees(balance)}).`
          : `${rupees(charge)} will be deducted from your wallet for document verification (balance ${rupees(balance)}).`,
    };
  }
  if (fullFile) {
    return {
      ...base,
      ok: false,
      message:
        `Your wallet balance ${rupees(balance)} is below the ${rupees(charge)} one-time file fee. ` +
        `Recharge the wallet to submit this file for verification.`,
    };
  }
  return {
    ...base,
    ok: false,
    message:
      `Your wallet balance ${rupees(balance)} is below the ${rupees(charge)} document verification charge. ` +
      `Recharge the wallet to submit this file for verification.`,
  };
}

/** Load the numbers for a lead and decide. */
export async function kycSubmitWalletGate(lead: {
  id: string;
  dealer_id: string | null;
  payment_method: string | null;
}): Promise<KycSubmitWalletGate> {
  if (!isOtherFinance(lead.payment_method) || !lead.dealer_id) return NOT_APPLICABLE;
  try {
    const [{ effectivePrices }, { getOrCreateDealerWallet, n }, { getPlanByLead }] = await Promise.all([
      import("./settings"),
      import("./wallet"),
      import("./files"),
    ]);
    const [prices, wallet, plan] = await Promise.all([
      effectivePrices(lead.dealer_id),
      getOrCreateDealerWallet(lead.dealer_id),
      getPlanByLead(lead.id),
    ]);
    const { paidChecks } = await import("./verification-charge");
    const { VERIFICATION_TYPES, VERIFICATION_LABELS } = await import("./rules");
    // The dealer's current setting applies while nothing is charged on the file yet.
    const paid = paidChecks(plan);
    const nothingCharged = !plan?.processing_charge_ledger_id && !plan?.full_file_charge_ledger_id && Object.keys(paid).length === 0;
    const mode = nothingCharged ? prices.charge_mode : plan?.charge_mode === "full_file" || plan?.full_file_charge_ledger_id ? "full_file" : "step";
    if (mode === "full_file") {
      return decideKycSubmitWalletGate({
        paymentMethod: lead.payment_method,
        mode,
        charge: prices.full_file_charge,
        balance: n(wallet.balance),
        alreadyCharged: !!plan?.full_file_charge_ledger_id,
      });
    }
    const checks = nothingCharged ? prices.checks : checksAtSubmit(plan, prices);
    const due = VERIFICATION_TYPES.filter((t) => checks.includes(t) && !paid[t] && prices.verification_prices[t] > 0);
    const parts = due.map((t) => `${VERIFICATION_LABELS[t]} ${rupees(prices.verification_prices[t])}`);
    const reportDue = checks.includes("credit_report") && !plan?.processing_charge_ledger_id && prices.processing_charge > 0;
    if (reportDue) parts.push(`Credit report ${rupees(prices.processing_charge)}`);
    const charge = due.reduce((a, t) => a + prices.verification_prices[t], 0) + (reportDue ? prices.processing_charge : 0);
    return decideKycSubmitWalletGate({
      paymentMethod: lead.payment_method,
      mode,
      charge,
      balance: n(wallet.balance),
      alreadyCharged: charge === 0,
      breakdown: parts.join(" · "),
      laterCharge: plan?.disbursal_charge_ledger_id ? 0 : prices.disbursal_charge,
    });
  } catch (err) {
    console.error(`[other-finance] wallet gate for lead ${lead.id} failed — not applied:`, err);
    return NOT_APPLICABLE;
  }
}
