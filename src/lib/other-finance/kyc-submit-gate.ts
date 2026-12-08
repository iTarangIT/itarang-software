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
import { rupees } from "./rules";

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
}): KycSubmitWalletGate {
  if (!isOtherFinance(args.paymentMethod)) return NOT_APPLICABLE;
  const charge = Math.max(0, Math.round(args.charge));
  const balance = Math.max(0, args.balance);
  const base = { ...NOT_APPLICABLE, applies: true, charge, balance, alreadyCharged: args.alreadyCharged };
  if (args.alreadyCharged || charge === 0) {
    return { ...base, ok: true, message: "The document verification charge for this file is already paid from your wallet." };
  }
  if (balance >= charge) {
    return {
      ...base,
      ok: true,
      message: `${rupees(charge)} will be deducted from your wallet for document verification (balance ${rupees(balance)}).`,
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
    return decideKycSubmitWalletGate({
      paymentMethod: lead.payment_method,
      charge: prices.processing_charge,
      balance: n(wallet.balance),
      alreadyCharged: !!plan?.processing_charge_ledger_id,
    });
  } catch (err) {
    console.error(`[other-finance] wallet gate for lead ${lead.id} failed — not applied:`, err);
    return NOT_APPLICABLE;
  }
}
