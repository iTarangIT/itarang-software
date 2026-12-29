/**
 * Other Finance — monthly statement maths (doc §13 Phase 3 "Monthly statements
 * with GST, revenue report for Admin"). PURE.
 *
 * The wallet is prepaid, so the statement is a USAGE statement: the month's
 * charge lines (processing · disbursal · renewal) less refunds. Every price
 * INCLUDES GST (user, 29 Dec 2026), so the total is what left the wallet and the
 * GST is worked out of it. Recharges are listed for reconciliation.
 */
export interface LedgerLineLike {
  id: string;
  kind: string; // charge | refund | topup | manual_credit | reversal | adjustment
  charge_type: string | null;
  description: string;
  amount: number | string;
  created_at: Date | string;
  plan_id?: string | null;
  lead_id?: string | null;
}

export interface StatementLine {
  id: string;
  date: string;
  kind: string;
  charge_type: string | null;
  description: string;
  /** Signed: charges negative, credits positive (as in the ledger). */
  amount: number;
  plan_id: string | null;
}

export interface StatementTotals {
  by_type: Record<string, { count: number; amount: number }>;
  charges: number; // gross charges (positive)
  refunds: number; // positive
  taxable: number; // the total without its GST
  gst_pct: number;
  gst_amount: number;
  total: number; // charges − refunds, never below 0; GST included
  recharges: number; // topups paid by the dealer
  credits: number; // manual credits by iTarang
  files_charged: number;
}

export const r2 = (v: number) => Math.round(v * 100) / 100;

/** The GST inside an amount that already includes it. The two parts always add up to the amount. */
export function splitGst(amount: number, gstPct: number): { taxable: number; gst: number } {
  const taxable = r2(amount / (1 + Math.max(0, gstPct) / 100));
  return { taxable, gst: r2(amount - taxable) };
}

const num = (v: number | string) => (typeof v === "number" ? v : Number(v)) || 0;

export function statementLines(rows: LedgerLineLike[]): StatementLine[] {
  return rows
    .map((r) => ({
      id: r.id,
      date: new Date(r.created_at).toISOString().slice(0, 10),
      kind: r.kind,
      charge_type: r.charge_type ?? null,
      description: r.description,
      amount: r2(num(r.amount)),
      plan_id: r.plan_id ?? null,
    }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

export function statementTotals(lines: StatementLine[], gstPct: number): StatementTotals {
  const by_type: StatementTotals["by_type"] = {};
  let charges = 0;
  let refunds = 0;
  let recharges = 0;
  let credits = 0;
  const files = new Set<string>();
  for (const l of lines) {
    if (l.kind === "charge") {
      const t = l.charge_type ?? "other";
      by_type[t] = { count: (by_type[t]?.count ?? 0) + 1, amount: r2((by_type[t]?.amount ?? 0) + Math.abs(l.amount)) };
      charges += Math.abs(l.amount);
      if (l.plan_id) files.add(l.plan_id);
    } else if (l.kind === "refund") {
      refunds += Math.abs(l.amount);
    } else if (l.kind === "reversal" || l.kind === "adjustment") {
      // A reversal of a charge is a credit back (counts against charges); a reversal of a credit is a debit.
      if (l.amount > 0) refunds += l.amount;
      else charges += Math.abs(l.amount);
    } else if (l.kind === "topup") {
      recharges += Math.max(0, l.amount);
    } else {
      credits += Math.max(0, l.amount);
    }
  }
  const total = r2(Math.max(0, charges - refunds));
  const { taxable, gst: gst_amount } = splitGst(total, gstPct);
  return {
    by_type,
    charges: r2(charges),
    refunds: r2(refunds),
    taxable,
    gst_pct: gstPct,
    gst_amount,
    total,
    recharges: r2(recharges),
    credits: r2(credits),
    files_charged: files.size,
  };
}

/** YYYY-MM of a date, IST-agnostic (UTC month). */
export function monthOf(d: Date): string {
  return d.toISOString().slice(0, 7);
}

/** The month before `month` (YYYY-MM). */
export function previousMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 7);
}

export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
}

export const isMonth = (s: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
