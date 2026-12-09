/**
 * Other/Self Finance — optional co-borrower wallet gate: the PURE decision
 * (no I/O, unit-tested). Loading + charging live in coborrower-charge.ts.
 */
import { isOtherFinance } from "@/lib/leads/payment-method";
import { rupees } from "./rules";

export const CO_BORROWER_CHARGE_PREFIX = "Co-borrower processing charge";

export interface CoBorrowerWalletGate {
  /** False when the lead is not Other/Self Finance (or has no file yet) — show nothing, block nothing. */
  applies: boolean;
  charge: number;
  balance: number;
  alreadyCharged: boolean;
  ok: boolean;
  message: string;
  rechargeUrl: string;
}

const NOT_APPLICABLE: CoBorrowerWalletGate = {
  applies: false,
  charge: 0,
  balance: 0,
  alreadyCharged: false,
  ok: true,
  message: "",
  rechargeUrl: "/dealer-portal/other-finance/wallet",
};

/** Pure: the decision + wording once the numbers are known. */
export function decideCoBorrowerWalletGate(args: {
  paymentMethod: string | null | undefined;
  hasPlan: boolean;
  charge: number;
  balance: number;
  alreadyCharged: boolean;
}): CoBorrowerWalletGate {
  if (!isOtherFinance(args.paymentMethod) || !args.hasPlan) return NOT_APPLICABLE;
  const charge = Math.max(0, Math.round(args.charge));
  const balance = Math.max(0, args.balance);
  const base = { ...NOT_APPLICABLE, applies: true, charge, balance, alreadyCharged: args.alreadyCharged };
  if (args.alreadyCharged || charge === 0) {
    return { ...base, ok: true, message: "The co-borrower document verification charge for this file is already paid from your wallet." };
  }
  if (balance >= charge) {
    return {
      ...base,
      ok: true,
      message: `${rupees(charge)} will be deducted from your wallet for the co-borrower's document verification (balance ${rupees(balance)}).`,
    };
  }
  return {
    ...base,
    ok: false,
    message:
      `Your wallet balance ${rupees(balance)} is below the ${rupees(charge)} co-borrower document verification charge. ` +
      `Recharge the wallet to submit the co-borrower for verification.`,
  };
}
