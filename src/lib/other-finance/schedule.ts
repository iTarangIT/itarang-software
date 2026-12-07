/**
 * Other Finance — the EMI schedule and instalment ageing (doc §5). Pure, no
 * I/O, unit-tested. The dealer sets price, down payment, tenure and interest;
 * the CRM computes a reducing-balance EMI with the existing `computeEmi`, the
 * last instalment absorbs the rounding so the principal adds up exactly.
 */
import { computeEmi } from "@/lib/nbfc/emi";

export interface ScheduleInput {
  /** Loan = selling price − down payment, rupees. */
  loan: number;
  /** Yearly interest %, 0 allowed. */
  ratePct: number;
  months: number;
  /** YYYY-MM-DD of instalment 1. */
  firstDue: string;
}

export interface ScheduleRow {
  seq: number;
  due_date: string;
  amount: number;
  interest_part: number;
  principal_part: number;
  balance_after: number;
}

export interface Schedule {
  emi: number;
  rows: ScheduleRow[];
  total_payable: number;
  total_interest: number;
}

export const TENURE_MIN = 3;
export const TENURE_MAX = 24;

const r2 = (x: number) => Math.round(x * 100) / 100;

/** Same calendar day each month; clamps 31 → 30/28 like a bank would. */
export function addMonths(isoDate: string, months: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

/** Default first EMI date: the same day next month (doc §5). */
export function defaultFirstDue(today: Date = new Date()): string {
  const iso = today.toISOString().slice(0, 10);
  return addMonths(iso, 1);
}

export function buildSchedule(input: ScheduleInput): Schedule {
  const loan = Math.round(input.loan);
  const months = Math.round(input.months);
  if (!(loan > 0)) throw new Error("Loan amount must be above zero");
  if (!(months >= TENURE_MIN && months <= TENURE_MAX)) throw new Error(`Tenure must be ${TENURE_MIN}–${TENURE_MAX} months`);
  if (!(input.ratePct >= 0)) throw new Error("Interest % cannot be negative");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.firstDue)) throw new Error("First EMI date must be YYYY-MM-DD");

  const emi = computeEmi(loan, input.ratePct, months);
  const r = input.ratePct / 12 / 100;
  const rows: ScheduleRow[] = [];
  let balance = loan;
  let totalInterest = 0;
  for (let i = 1; i <= months; i++) {
    const interest = r2(balance * r);
    let amount = emi;
    let principal = r2(emi - interest);
    if (i === months) {
      // Last instalment clears whatever is left — absorbs the rounding.
      principal = r2(balance);
      amount = Math.round(principal + interest);
    }
    balance = r2(balance - principal);
    totalInterest = r2(totalInterest + (amount - principal));
    rows.push({
      seq: i,
      due_date: addMonths(input.firstDue, i - 1),
      amount,
      interest_part: r2(amount - principal),
      principal_part: principal,
      balance_after: Math.max(0, balance),
    });
  }
  const total = rows.reduce((s, x) => s + x.amount, 0);
  return { emi, rows, total_payable: total, total_interest: r2(total - loan) };
}

// ── Ageing ───────────────────────────────────────────────────────────────────

export type AgedStatus =
  | "scheduled"
  | "due_soon"
  | "due_today"
  | "overdue"
  | "partial"
  | "paid"
  | "paid_late"
  | "missed";

export interface AgedInstallment {
  status: AgedStatus;
  /** Days past due (0 when not overdue). */
  overdue_days: number;
  /** ≥ N overdue days → the switch-off request may be offered (Phase 2). */
  switch_off_eligible: boolean;
  remaining: number;
  label: string;
}

export interface InstallmentLike {
  due_date: string | Date;
  amount: number | string;
  amount_paid: number | string;
  status: string; // scheduled | partial | paid
  paid_at?: Date | string | null;
}

const toIso = (d: string | Date) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const dayDiff = (a: string, b: string) => Math.round((Date.parse(a + "T00:00:00Z") - Date.parse(b + "T00:00:00Z")) / 86_400_000);

/**
 * Where an instalment stands today. `nextAlsoDue` = the following instalment is
 * already due as well → "missed" (doc §5: "Next EMI also due; shown on digests").
 */
export function ageInstallment(
  row: InstallmentLike,
  today: Date | string = new Date(),
  overdueDaysN = 15,
  nextAlsoDue = false,
): AgedInstallment {
  const due = toIso(row.due_date);
  const todayIso = toIso(today);
  const amount = Number(row.amount) || 0;
  const paid = Number(row.amount_paid) || 0;
  const remaining = Math.max(0, Math.round((amount - paid) * 100) / 100);
  const daysPast = dayDiff(todayIso, due);

  if (row.status === "paid" || remaining <= 0) {
    const paidOn = row.paid_at ? toIso(row.paid_at) : todayIso;
    const late = dayDiff(paidOn, due) > 0;
    return { status: late ? "paid_late" : "paid", overdue_days: 0, switch_off_eligible: false, remaining: 0, label: late ? "Paid late" : "Paid" };
  }
  if (daysPast > 0) {
    const eligible = daysPast >= overdueDaysN;
    if (nextAlsoDue) return { status: "missed", overdue_days: daysPast, switch_off_eligible: eligible, remaining, label: `Missed · ${daysPast} d` };
    if (paid > 0) return { status: "partial", overdue_days: daysPast, switch_off_eligible: eligible, remaining, label: `Partial · ${fmt(remaining)} left · ${daysPast} d` };
    return { status: "overdue", overdue_days: daysPast, switch_off_eligible: eligible, remaining, label: `Overdue ${daysPast} d` };
  }
  if (paid > 0) return { status: "partial", overdue_days: 0, switch_off_eligible: false, remaining, label: `Partial · ${fmt(remaining)} left` };
  if (daysPast === 0) return { status: "due_today", overdue_days: 0, switch_off_eligible: false, remaining, label: "Due today" };
  if (daysPast >= -3) return { status: "due_soon", overdue_days: 0, switch_off_eligible: false, remaining, label: `Due in ${-daysPast} d` };
  return { status: "scheduled", overdue_days: 0, switch_off_eligible: false, remaining, label: `Due in ${-daysPast} d` };
}

export function fmt(v: number): string {
  return "₹" + Math.round(v).toLocaleString("en-IN");
}

/** Access period: dispatch + N months (doc §4.5). */
export function accessUntil(disbursedAt: Date, months: number): Date {
  const d = new Date(disbursedAt);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}
