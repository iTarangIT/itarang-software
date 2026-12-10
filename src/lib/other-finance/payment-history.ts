/**
 * Other Finance — payment history helpers (Kartik review, 10 Dec). PURE, no I/O,
 * so the dealer pages can import them too.
 *
 *   paymentsByInstallment  every transaction that paid into each instalment
 *                          (a ₹5,000 EMI paid as ₹2,000 + ₹3,000 shows both)
 *   balancesAfter          what was still owed on the file after each payment
 *   findDuplicate          an earlier live payment that looks like the same money
 */

export interface HistoryAllocation {
  installment_id: string;
  seq: number;
  amount: number;
  after?: string;
  remaining_after?: number;
}

export interface HistoryPayment {
  id: string;
  kind?: string | null;
  amount: string | number;
  mode: string;
  reference: string | null;
  paid_on: string;
  recorded_at: string | Date;
  recorded_by_name?: string | null;
  channel?: string | null;
  reversed_at: string | Date | null;
  allocations?: HistoryAllocation[] | null;
}

const num = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};
const ts = (v: string | Date) => (v instanceof Date ? v.getTime() : Date.parse(v) || 0);

/** Live payments oldest first: by paid date, then by when they were recorded. */
export function chronological<T extends HistoryPayment>(payments: T[]): T[] {
  return payments
    .filter((p) => !p.reversed_at)
    .slice()
    .sort((a, b) => (String(a.paid_on) < String(b.paid_on) ? -1 : String(a.paid_on) > String(b.paid_on) ? 1 : ts(a.recorded_at) - ts(b.recorded_at)));
}

export interface InstallmentTxn {
  payment_id: string;
  paid_on: string;
  amount: number;
  payment_amount: number;
  mode: string;
  reference: string | null;
  recorded_by_name: string | null;
  channel: string | null;
  remaining_after: number | null;
}

/** installment_id → the transactions (oldest first) that paid into it. Reversed payments are left out. */
export function paymentsByInstallment(payments: HistoryPayment[]): Map<string, InstallmentTxn[]> {
  const out = new Map<string, InstallmentTxn[]>();
  for (const p of chronological(payments)) {
    for (const a of p.allocations ?? []) {
      if (!a?.installment_id || !(num(a.amount) > 0)) continue;
      const list = out.get(a.installment_id) ?? [];
      list.push({
        payment_id: p.id,
        paid_on: String(p.paid_on).slice(0, 10),
        amount: num(a.amount),
        payment_amount: num(p.amount),
        mode: p.mode,
        reference: p.reference,
        recorded_by_name: p.recorded_by_name ?? null,
        channel: p.channel ?? null,
        remaining_after: a.remaining_after === undefined || a.remaining_after === null ? null : num(a.remaining_after),
      });
      out.set(a.installment_id, list);
    }
  }
  return out;
}

/**
 * payment_id → the file balance still owed right after that payment.
 * `scheduleTotal` is the sum of all instalment amounts. Only EMI payments
 * count (the down payment is not part of the schedule); reversed payments
 * get no balance.
 */
export function balancesAfter(payments: HistoryPayment[], scheduleTotal: number): Map<string, number> {
  const out = new Map<string, number>();
  let owed = Math.max(0, num(scheduleTotal));
  for (const p of chronological(payments)) {
    if (p.kind && p.kind !== "emi") continue;
    owed = Math.max(0, owed - num(p.amount));
    out.set(p.id, Math.round(owed * 100) / 100);
  }
  return out;
}

export interface DuplicateProbe {
  amount: number;
  paid_on: string;
  reference?: string | null;
}

const normRef = (r: string | null | undefined) => (r ?? "").replace(/\s+/g, "").toUpperCase();

/**
 * An earlier live payment that looks like the same money: the same non-empty
 * reference (UTR / cheque no.), or the same amount on the same date.
 */
export function findDuplicate<T extends HistoryPayment>(payments: T[], probe: DuplicateProbe, ignoreId?: string | null): T | null {
  const ref = normRef(probe.reference);
  const amount = Math.round(num(probe.amount));
  const day = String(probe.paid_on).slice(0, 10);
  for (const p of payments) {
    if (p.reversed_at || (ignoreId && p.id === ignoreId)) continue;
    if (ref && normRef(p.reference) === ref) return p;
    if (Math.round(num(p.amount)) === amount && String(p.paid_on).slice(0, 10) === day) return p;
  }
  return null;
}

/** payment ids that look like a duplicate of an EARLIER live payment (for the "Possible duplicate" badge). */
export function duplicateIds(payments: HistoryPayment[]): Set<string> {
  const seen: HistoryPayment[] = [];
  const out = new Set<string>();
  for (const p of chronological(payments)) {
    if (findDuplicate(seen, { amount: num(p.amount), paid_on: String(p.paid_on), reference: p.reference })) out.add(p.id);
    seen.push(p);
  }
  return out;
}
