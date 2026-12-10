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
  /** Upper tenure bound (default TENURE_MAX). A loan adopted from a Step 5 sale passes its real tenure. */
  maxMonths?: number;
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
  const minM = input.maxMonths ? 1 : TENURE_MIN;
  const maxM = input.maxMonths ?? TENURE_MAX;
  if (!(months >= minM && months <= maxM)) throw new Error(`Tenure must be ${minM}–${maxM} months`);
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

// ── The dealer's own plan (9 Dec) ────────────────────────────────────────────
// Other/Self Finance is the dealer's own lending — no NBFC product, so the
// dealer decides how it is repaid: interest method, how often, how many
// instalments, or a schedule typed row by row.

export const INTEREST_METHODS = ["reducing", "flat", "none"] as const;
export type InterestMethod = (typeof INTEREST_METHODS)[number];
export const FREQUENCIES = ["monthly", "fortnightly", "weekly", "daily"] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export const INSTALMENTS_MIN = 1;
/** 365 so a daily plan can run a full year; monthly plans are still capped by the iTarang max-tenure condition. */
export const INSTALMENTS_MAX = 365;
export const PERIODS_PER_YEAR: Record<Frequency, number> = { monthly: 12, fortnightly: 26, weekly: 52, daily: 365 };

function addDays(isoDate: string, days: number): string {
  const d = new Date(isoDate + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Due date of instalment i (0-based) for this frequency. */
export function dueDateFor(firstDue: string, frequency: Frequency, i: number): string {
  if (frequency === "daily") return addDays(firstDue, i);
  if (frequency === "weekly") return addDays(firstDue, 7 * i);
  if (frequency === "fortnightly") return addDays(firstDue, 14 * i);
  return addMonths(firstDue, i);
}

export interface DealerScheduleInput {
  loan: number;
  /** Yearly %; ignored for method "none". */
  ratePct: number;
  method: InterestMethod;
  frequency: Frequency;
  /** Number of instalments. */
  count: number;
  firstDue: string;
}

/** Split interest across hand-typed (or flat) amounts: interest in proportion to each amount; the last row absorbs rounding. */
function rowsFromAmounts(loan: number, items: Array<{ due_date: string; amount: number }>): Schedule {
  const total = items.reduce((a, x) => a + x.amount, 0);
  const interestTotal = r2(Math.max(0, total - loan));
  const rows: ScheduleRow[] = [];
  let balance = loan;
  let interestLeft = interestTotal;
  items.forEach((x, idx) => {
    const last = idx === items.length - 1;
    const interest = last ? r2(interestLeft) : r2(total > 0 ? (x.amount * interestTotal) / total : 0);
    const principal = last ? r2(balance) : r2(Math.min(balance, x.amount - interest));
    interestLeft = r2(interestLeft - interest);
    balance = r2(balance - principal);
    rows.push({ seq: idx + 1, due_date: x.due_date, amount: x.amount, interest_part: interest, principal_part: principal, balance_after: Math.max(0, balance) });
  });
  return { emi: items[0]?.amount ?? 0, rows, total_payable: r2(total), total_interest: interestTotal };
}

/** The dealer's chosen method/frequency/count → schedule. */
export function buildDealerSchedule(input: DealerScheduleInput): Schedule {
  const loan = Math.round(input.loan);
  const count = Math.round(input.count);
  if (!(loan > 0)) throw new Error("Loan amount must be above zero");
  if (!(count >= INSTALMENTS_MIN && count <= INSTALMENTS_MAX)) throw new Error(`Instalments must be ${INSTALMENTS_MIN}–${INSTALMENTS_MAX}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.firstDue)) throw new Error("First instalment date must be YYYY-MM-DD");
  const rate = input.method === "none" ? 0 : Number(input.ratePct);
  if (!(rate >= 0)) throw new Error("Interest % cannot be negative");

  if (input.method === "reducing" && input.frequency === "monthly") {
    return buildSchedule({ loan, ratePct: rate, months: count, firstDue: input.firstDue, maxMonths: INSTALMENTS_MAX });
  }
  const perYear = PERIODS_PER_YEAR[input.frequency];
  if (input.method === "reducing" && rate > 0) {
    const r = rate / perYear / 100;
    const pow = Math.pow(1 + r, count);
    const emi = Math.round((loan * r * pow) / (pow - 1));
    const rows: ScheduleRow[] = [];
    let balance = loan;
    for (let i = 1; i <= count; i++) {
      const interest = r2(balance * r);
      const last = i === count;
      const principal = last ? r2(balance) : r2(emi - interest);
      const amount = last ? Math.round(principal + interest) : emi;
      balance = r2(balance - principal);
      rows.push({ seq: i, due_date: dueDateFor(input.firstDue, input.frequency, i - 1), amount, interest_part: r2(amount - principal), principal_part: principal, balance_after: Math.max(0, balance) });
    }
    const total = rows.reduce((a, x) => a + x.amount, 0);
    return { emi, rows, total_payable: total, total_interest: r2(total - loan) };
  }
  // Flat (interest on the full loan for the whole term) or no interest: equal instalments.
  const years = count / perYear;
  const total = Math.round(loan + (input.method === "flat" ? (loan * rate * years) / 100 : 0));
  const each = Math.round(total / count);
  const items = Array.from({ length: count }, (_, i) => ({
    due_date: dueDateFor(input.firstDue, input.frequency, i),
    amount: i === count - 1 ? total - each * (count - 1) : each,
  }));
  return rowsFromAmounts(loan, items);
}

/** A schedule the dealer typed row by row. Returns the problems, or the schedule. */
export function customSchedule(loan: number, input: Array<{ due_date: string; amount: number }>, today: string): { schedule: Schedule | null; problems: string[] } {
  const problems: string[] = [];
  const items = input.map((x) => ({ due_date: String(x.due_date ?? "").slice(0, 10), amount: Math.round(Number(x.amount) || 0) }));
  if (items.length < INSTALMENTS_MIN || items.length > INSTALMENTS_MAX) problems.push(`The schedule needs ${INSTALMENTS_MIN}–${INSTALMENTS_MAX} instalments`);
  items.forEach((x, i) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(x.due_date)) problems.push(`Instalment ${i + 1}: pick a date`);
    else if (x.due_date < today) problems.push(`Instalment ${i + 1}: the date is in the past`);
    else if (i > 0 && x.due_date <= items[i - 1].due_date) problems.push(`Instalment ${i + 1}: the date must be after instalment ${i}`);
    if (!(x.amount > 0)) problems.push(`Instalment ${i + 1}: the amount must be above zero`);
  });
  const total = items.reduce((a, x) => a + x.amount, 0);
  if (loan > 0 && total < Math.round(loan)) problems.push(`The instalments add up to ₹${total.toLocaleString("en-IN")} — at least the loan (₹${Math.round(loan).toLocaleString("en-IN")}) must be repaid`);
  if (problems.length) return { schedule: null, problems };
  return { schedule: rowsFromAmounts(Math.round(loan), items), problems };
}

/** Whole months from the first to the last instalment, counting the first month. */
export function spanMonths(rows: Array<{ due_date: string }>): number {
  if (!rows.length) return 0;
  const [y1, m1] = rows[0].due_date.split("-").map(Number);
  const [y2, m2, d2] = rows[rows.length - 1].due_date.split("-").map(Number);
  const [, , d1] = rows[0].due_date.split("-").map(Number);
  return (y2 - y1) * 12 + (m2 - m1) + (d2 >= d1 ? 1 : 0);
}

/**
 * Yearly reducing-balance rate % that gives this EMI on this loan and tenure
 * (bisection, 0.01 % precision). Used when a sanctioned loan carries an EMI
 * but no ROI. 0 when the EMI does not cover the principal; null on bad input.
 */
export function solveRatePct(loan: number, emi: number, months: number): number | null {
  if (!(loan > 0) || !(emi > 0) || !(months > 0)) return null;
  if (emi * months <= loan) return 0;
  let lo = 0, hi = 200;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const r = mid / 12 / 100;
    const pow = Math.pow(1 + r, months);
    const e = (loan * r * pow) / (pow - 1);
    if (e > emi) hi = mid; else lo = mid;
  }
  return Math.round(((lo + hi) / 2) * 100) / 100;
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
