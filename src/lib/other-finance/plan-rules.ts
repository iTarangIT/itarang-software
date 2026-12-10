/**
 * Other Finance — PURE plan / lifecycle rules (no I/O), unit-tested.
 * plan.ts and lifecycle.ts re-export them.
 */
import { type PlanCondition } from "./decision-rules";
import { INSTALMENTS_MAX, INSTALMENTS_MIN, buildDealerSchedule, customSchedule, defaultFirstDue, spanMonths, type Frequency, type InterestMethod, type Schedule } from "./schedule";

/** Quick picks only — the dealer may type any count from 1 to INSTALMENTS_MAX (365, for daily plans). */
export const TENURE_OPTIONS = [6, 9, 12, 18, 24] as const;
export const PAYMENT_MODES = ["cash", "upi", "bank_transfer", "cheque", "qr"] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];
export const PAYMENT_MODE_LABELS: Record<PaymentMode, string> = { cash: "Cash", upi: "UPI", bank_transfer: "Bank transfer", cheque: "Cheque", qr: "QR" };

export interface PlanInput {
  battery_serial: string;
  selling_price: number;
  down_payment: number;
  /** Number of instalments (monthly by default — the column keeps its old name). */
  tenure_months: number;
  interest_pct: number;
  /** YYYY-MM-DD; defaults to the same day next month. */
  first_due_date?: string | null;
  /** 9 Dec — the dealer's own plan. Defaults: reducing balance, monthly. */
  interest_method?: InterestMethod | null;
  frequency?: Frequency | null;
  /** A schedule typed row by row; when given it replaces the generated one. */
  custom_rows?: Array<{ due_date: string; amount: number }> | null;
}

/** How the dealer's plan was built — kept with the plan so dispatch writes exactly these rows. */
export interface DealerPlanSnapshot {
  method: InterestMethod;
  frequency: Frequency;
  custom: boolean;
  rows: Array<{ seq: number; due_date: string; amount: number; principal_part: number; interest_part: number }>;
}

export interface PlanPreview {
  loan: number;
  schedule: Schedule;
  violations: string[];
}

/** Pure: numbers + condition → schedule and any floor the plan breaks. */
export function previewPlan(input: Omit<PlanInput, "battery_serial">, condition: PlanCondition | null, today: string = new Date().toISOString().slice(0, 10)): PlanPreview {
  const price = Math.round(Number(input.selling_price) || 0);
  const down = Math.round(Number(input.down_payment) || 0);
  const count = Math.round(Number(input.tenure_months) || 0);
  const method: InterestMethod = input.interest_method ?? "reducing";
  const frequency: Frequency = input.frequency ?? "monthly";
  const rate = method === "none" ? 0 : Number(input.interest_pct);
  const custom = Array.isArray(input.custom_rows) && input.custom_rows.length > 0;
  const violations: string[] = [];
  if (price <= 0) violations.push("Selling price must be above zero");
  if (down < 0 || down >= price) violations.push("Down payment must be between ₹0 and the selling price");
  if (!custom && !(count >= INSTALMENTS_MIN && count <= INSTALMENTS_MAX)) violations.push(`Instalments must be ${INSTALMENTS_MIN}–${INSTALMENTS_MAX}`);
  if (!(rate >= 0 && rate <= 60)) violations.push("Interest must be 0–60 % per year");
  const loan = Math.max(0, price - down);
  if (condition) {
    if (condition.min_down_pct && price > 0 && (down / price) * 100 < condition.min_down_pct - 1e-9) {
      violations.push(`Condition: down payment must be at least ${condition.min_down_pct}% (₹${Math.ceil((price * condition.min_down_pct) / 100).toLocaleString("en-IN")})`);
    }
    if (condition.max_loan && loan > condition.max_loan) violations.push(`Condition: loan must be ₹${Math.round(condition.max_loan).toLocaleString("en-IN")} or less`);
  }
  const firstDue = input.first_due_date?.trim() || defaultFirstDue();
  let schedule: Schedule = emptySchedule();
  if (!violations.length) {
    try {
      if (custom) {
        const c = customSchedule(loan, input.custom_rows!, today);
        violations.push(...c.problems);
        if (c.schedule) schedule = c.schedule;
      } else {
        schedule = buildDealerSchedule({ loan, ratePct: rate, method, frequency, count, firstDue });
      }
    } catch (err) {
      violations.push(err instanceof Error ? err.message : String(err));
    }
  }
  // iTarang's "max tenure" condition is in months — measured on the real dates, whatever the frequency.
  if (condition?.max_tenure && schedule.rows.length && spanMonths(schedule.rows) > condition.max_tenure) {
    violations.push(`Condition: the plan must finish within ${condition.max_tenure} months`);
  }
  if (violations.length) schedule = emptySchedule();
  return { loan, schedule, violations };
}

/** What to keep with the plan: the method, frequency and the exact rows the customer confirms. */
export function dealerPlanSnapshot(input: Pick<PlanInput, "interest_method" | "frequency" | "custom_rows">, schedule: Schedule): DealerPlanSnapshot {
  return {
    method: input.interest_method ?? "reducing",
    frequency: input.frequency ?? "monthly",
    custom: Array.isArray(input.custom_rows) && input.custom_rows.length > 0,
    rows: schedule.rows.map((r) => ({ seq: r.seq, due_date: r.due_date, amount: r.amount, principal_part: r.principal_part, interest_part: r.interest_part })),
  };
}

const emptySchedule = (): Schedule => ({ emi: 0, rows: [], total_payable: 0, total_interest: 0 });


interface RefundablePlan {
  status: string;
  disbursed_at: Date | string | null;
  disbursal_charge_amount: string | number | null;
  refund_ledger_id: string | null;
}

/** Refund rule (pure): disbursal charge back when cancelled within the window after dispatch. */
export function refundDue(plan: RefundablePlan, refundDays: number, now: Date = new Date()): number {
  if (plan.refund_ledger_id) return 0;
  if (plan.status !== "active" || !plan.disbursed_at) return 0;
  const amount = Number(plan.disbursal_charge_amount ?? 0) || 0;
  if (amount <= 0) return 0;
  const days = (now.getTime() - new Date(plan.disbursed_at).getTime()) / 86_400_000;
  return days <= refundDays ? amount : 0;
}

/** Doc §4.5: after access_until the file is read-only for the dealer. */
export function hasFullAccess(plan: { access_until: Date | string | null; status: string }, now: Date = new Date()): boolean {
  if (!plan.access_until) return true; // not disbursed yet — nothing to expire
  return new Date(plan.access_until).getTime() >= now.getTime();
}
