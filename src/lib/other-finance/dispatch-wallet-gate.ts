/**
 * Other/Self Finance — the wallet gate on Step 5 dispatch (9 Dec 2026).
 *
 * On an Other/Self Finance lead the dealer is told at Step 5
 * "₹X will be deducted from your wallet for dispatch" (X = the dealer's
 * effective disbursal charge). When the wallet cannot cover it, sending the
 * dispatch OTP and confirming the dispatch are refused and Recharge is shown —
 * before this the battery went out anyway and the charge was only logged as
 * pending (adopt-dispatch.ts).
 *
 * Nothing is charged here: adoptDispatchedSale still posts the charge after
 * the dispatch. This only decides whether the dealer may go ahead.
 *
 * Never throws on the read path: with the Other Finance tables missing or any
 * other failure the gate does not apply, so a dispatch is never blocked by a
 * broken check (the old "charge pending" path still catches it).
 */
import { isOtherFinance } from "@/lib/leads/payment-method";
import { rupees } from "./rules";

export interface DispatchWalletGate {
  /** False for every lead that is not Other/Self Finance — show nothing. */
  applies: boolean;
  /** The dealer's effective disbursal charge in rupees. */
  charge: number;
  balance: number;
  /** The disbursal charge was already taken on this file. */
  alreadyCharged: boolean;
  /** May the dealer dispatch? */
  ok: boolean;
  /** Sentence for the notice / the refusal. */
  message: string;
  rechargeUrl: string;
}

const NOT_APPLICABLE: DispatchWalletGate = {
  applies: false,
  charge: 0,
  balance: 0,
  alreadyCharged: false,
  ok: true,
  message: "",
  rechargeUrl: "/dealer-portal/other-finance/wallet",
};

/** Pure: the decision + wording once the numbers are known. */
export function decideDispatchWalletGate(args: {
  paymentMethod: string | null | undefined;
  charge: number;
  balance: number;
  alreadyCharged: boolean;
}): DispatchWalletGate {
  if (!isOtherFinance(args.paymentMethod)) return NOT_APPLICABLE;
  const charge = Math.max(0, Math.round(args.charge));
  const balance = Math.max(0, args.balance);
  const base = { ...NOT_APPLICABLE, applies: true, charge, balance, alreadyCharged: args.alreadyCharged };
  if (args.alreadyCharged || charge === 0) {
    return { ...base, ok: true, message: "The dispatch charge for this file is already paid from your wallet." };
  }
  if (balance >= charge) {
    return {
      ...base,
      ok: true,
      message: `${rupees(charge)} will be deducted from your wallet for dispatch (balance ${rupees(balance)}).`,
    };
  }
  return {
    ...base,
    ok: false,
    message:
      `Your wallet balance ${rupees(balance)} is below the ${rupees(charge)} dispatch charge. ` +
      `Recharge the wallet to dispatch this battery.`,
  };
}

/** Load the numbers for a lead and decide. */
export async function dispatchWalletGate(lead: {
  id: string;
  dealer_id: string | null;
  payment_method: string | null;
}): Promise<DispatchWalletGate> {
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
    // E-408: a full-file file paid everything at KYC Submit.
    if (plan && (plan.charge_mode === "full_file" || plan.full_file_charge_ledger_id)) {
      return { ...decideDispatchWalletGate({ paymentMethod: lead.payment_method, charge: 0, balance: n(wallet.balance), alreadyCharged: true }), message: "Dispatch is covered by the one-time file fee already paid — nothing more will be deducted." };
    }
    return decideDispatchWalletGate({
      paymentMethod: lead.payment_method,
      charge: prices.disbursal_charge,
      balance: n(wallet.balance),
      alreadyCharged: !!plan?.disbursal_charge_ledger_id,
    });
  } catch (err) {
    console.error(`[other-finance] dispatch wallet gate for lead ${lead.id} failed — not applied:`, err);
    return NOT_APPLICABLE;
  }
}
