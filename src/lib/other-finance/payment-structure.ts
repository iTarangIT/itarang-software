/**
 * Other/Self Finance — how a dealer's payment plan reads on the wallet, the
 * statement and the Admin ledger (E-409). PURE, client-safe.
 */
import { CHECK_LABELS, checksAtSubmit, rupees, VERIFICATION_TYPES, type CheckKey, type EffectivePrices } from "./rules";

export const PAYMENT_PLAN_LABEL = { full_file: "One-time full payment", step: "Step-by-step payments" } as const;

/** What a ledger charge was for: "Full payment", "Step payment · PAN", … */
export function chargeLabel(line: { kind: string; charge_type: string | null; reason?: string | null }): string | null {
  switch (line.charge_type) {
    case "full_file": return "Full payment";
    case "verification": return `Step payment · ${CHECK_LABELS[(line.reason ?? "") as CheckKey] ?? "Check"}`;
    case "processing": return "Step payment · Credit report";
    case "disbursal": return "Step payment · Dispatch";
    case "renewal": return "Access renewal";
    default: return null;
  }
}

/** One sentence for the dealer: what is taken, and when. */
export function paymentPlanSentence(p: Pick<EffectivePrices, "charge_mode" | "full_file_charge" | "upfront" | "disbursal_charge" | "step_total">): string {
  return p.charge_mode === "full_file"
    ? `${rupees(p.full_file_charge)} is taken once when you submit the KYC. It covers the whole file, up to dispatch. Nothing else is charged on that file.`
    : `Up to ${rupees(p.step_total)} a file: ${rupees(p.upfront)} as the checks succeed, then ${rupees(p.disbursal_charge)} at dispatch. A failed check is not charged.`;
}

export interface FileChargeStep { label: string; amount: number; paid: boolean }
export interface FileCharge { plan_id: string; file_no: string; customer: string; mode: "step" | "full_file"; paid: number; total: number; steps: FileChargeStep[] }

type PlanBits = {
  id: string;
  file_no: string;
  status: string;
  charge_mode: string | null;
  required_checks?: unknown;
  verification_charges?: unknown;
  full_file_charge_ledger_id: string | null;
  processing_charge_ledger_id: string | null;
  disbursal_charge_ledger_id: string | null;
};
type LineBits = { id: string; plan_id: string | null; charge_type: string | null; amount: string | number };

/** What one file has paid and what it still has to pay, in its own payment plan. */
export function fileCharge(plan: PlanBits, customer: string, lines: LineBits[], prices: EffectivePrices): FileCharge {
  const own = lines.filter((l) => l.plan_id === plan.id && l.charge_type !== "renewal");
  // Refunds and reversals carry the charge they undo, so the sum is what was really paid.
  const paid = Math.max(0, -own.reduce((s, l) => s + Number(l.amount), 0));
  const amountOf = (ledgerId: string | null | undefined, price: number) => {
    const l = ledgerId ? own.find((x) => x.id === ledgerId) : undefined;
    return l ? Math.abs(Number(l.amount)) : price;
  };
  const stopped = ["rejected", "cancelled", "closed", "active"].includes(plan.status); // stopped, or already dispatched: nothing more is taken
  // Until Submit the dealer's current plan applies, not the one stamped when the file was opened.
  const submitted = Array.isArray(plan.required_checks);
  const full = !!plan.full_file_charge_ledger_id || (submitted ? plan.charge_mode : prices.charge_mode) === "full_file";
  let steps: FileChargeStep[];
  if (full) {
    steps = [{ label: "Full payment", amount: amountOf(plan.full_file_charge_ledger_id, prices.full_file_charge), paid: !!plan.full_file_charge_ledger_id }];
  } else {
    const checks = checksAtSubmit(plan, prices);
    const done = (plan.verification_charges && typeof plan.verification_charges === "object" ? plan.verification_charges : {}) as Partial<Record<string, string>>;
    steps = [
      ...VERIFICATION_TYPES.filter((t) => checks.includes(t) || done[t]).map((t) => ({ label: CHECK_LABELS[t], amount: amountOf(done[t], prices.verification_prices[t]), paid: !!done[t] })),
      ...(checks.includes("credit_report") || plan.processing_charge_ledger_id
        ? [{ label: CHECK_LABELS.credit_report, amount: amountOf(plan.processing_charge_ledger_id, prices.processing_charge), paid: !!plan.processing_charge_ledger_id }]
        : []),
      { label: "Dispatch", amount: amountOf(plan.disbursal_charge_ledger_id, prices.disbursal_charge), paid: !!plan.disbursal_charge_ledger_id },
    ].filter((s) => s.amount > 0 || s.paid);
  }
  const left = stopped ? 0 : steps.filter((s) => !s.paid).reduce((s, x) => s + x.amount, 0);
  return { plan_id: plan.id, file_no: plan.file_no, customer, mode: full ? "full_file" : "step", paid, total: paid + left, steps: stopped ? steps.filter((s) => s.paid) : steps };
}
