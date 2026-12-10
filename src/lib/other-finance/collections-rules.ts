/**
 * Other Finance — collection report date rules (Kartik review, 10 Dec). PURE.
 * All dates are IST calendar days as YYYY-MM-DD.
 */

const IST_OFFSET_MS = 5.5 * 3_600_000;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Today's (or this instant's) calendar date in India. */
export function istDate(d: Date = new Date()): string {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function isIsoDate(v: unknown): v is string {
  return typeof v === "string" && ISO.test(v) && !Number.isNaN(Date.parse(v + "T00:00:00Z"));
}

export function addDaysIso(iso: string, days: number): string {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Monday → Sunday week that contains this date. */
export function weekWindow(iso: string): { from: string; to: string } {
  const dow = new Date(iso + "T00:00:00Z").getUTCDay(); // 0 = Sunday
  const from = addDaysIso(iso, dow === 0 ? -6 : 1 - dow);
  return { from, to: addDaysIso(from, 6) };
}

/** Last calendar day of the month of this date (fixes the old "YYYY-MM-31" compare). */
export function monthEnd(iso: string): string {
  const [y, m] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** Every date from → to inclusive (capped so a bad range can't run away). */
export function daysIn(from: string, to: string, max = 92): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < max; d = addDaysIso(d, 1)) out.push(d);
  return out;
}

/** A from/to pair from the query string, or this IST week; to is never before from, and at most 92 days long. */
export function resolveRange(from: string | null | undefined, to: string | null | undefined, today: string): { from: string; to: string } {
  if (isIsoDate(from) && isIsoDate(to) && from <= to) {
    const capped = daysIn(from, to);
    return { from, to: capped[capped.length - 1] };
  }
  if (isIsoDate(from)) return weekWindow(from);
  return weekWindow(today);
}

export interface WindowInstallment {
  due_date: string;
  amount: number;
  remaining: number;
}

export interface WindowPayment {
  paid_on: string;
  amount: number;
  kind?: string | null;
  reversed?: boolean;
}

export interface CollectionSummary {
  from: string;
  to: string;
  /** EMIs falling due inside the window (₹ and count). */
  due: number;
  due_count: number;
  /** Money actually received inside the window (live EMI payments by paid date). */
  collected: number;
  /** Still unpaid on the EMIs that fall due inside the window. */
  pending: number;
  /** Still unpaid on EMIs that fell due before the window started. */
  overdue_before: number;
  days: Array<{ date: string; due: number; collected: number; pending: number }>;
}

export function summarizeWindow(insts: WindowInstallment[], payments: WindowPayment[], from: string, to: string): CollectionSummary {
  const days = daysIn(from, to).map((date) => ({ date, due: 0, collected: 0, pending: 0 }));
  const byDay = new Map(days.map((d) => [d.date, d]));
  let due = 0, dueCount = 0, pending = 0, overdueBefore = 0, collected = 0;
  for (const i of insts) {
    const d = String(i.due_date).slice(0, 10);
    if (d < from) {
      overdueBefore += Math.max(0, i.remaining);
      continue;
    }
    if (d > to) continue;
    due += i.amount;
    dueCount++;
    pending += Math.max(0, i.remaining);
    const day = byDay.get(d);
    if (day) {
      day.due += i.amount;
      day.pending += Math.max(0, i.remaining);
    }
  }
  for (const p of payments) {
    if (p.reversed || (p.kind && p.kind !== "emi")) continue;
    const d = String(p.paid_on).slice(0, 10);
    if (d < from || d > to) continue;
    collected += p.amount;
    const day = byDay.get(d);
    if (day) day.collected += p.amount;
  }
  return { from, to, due, due_count: dueCount, collected, pending, overdue_before: overdueBefore, days };
}
