/**
 * Other Finance — oldest-first allocation of a payment over the open
 * instalments (doc §5: "a partial or lump sum settles the oldest due instalment
 * first"). Wraps the NBFC FIFO helper; pure, unit-tested; payments.ts does the
 * writes.
 */
import { allocateFifo, type OpenEmi } from "@/lib/nbfc/servicing/fifo";

export interface OpenInstallment {
  id: string;
  seq: number;
  due_date: string;
  amount: number;
  amount_paid: number;
}

export interface Allocation {
  installment_id: string;
  seq: number;
  amount: number;
  /** Status the instalment reaches after this allocation. */
  after: "paid" | "partial";
  remaining_after: number;
}

export interface AllocationPlan {
  allocations: Allocation[];
  /** Money beyond every open instalment — refused (the dealer must not over-collect). */
  leftover: number;
  outstanding_after: number;
  summary: string;
}

const toPaise = (r: number) => Math.round(r * 100);
const toRupees = (p: number) => Math.round(p) / 100;

export function allocatePayment(open: readonly OpenInstallment[], amount: number): AllocationPlan {
  const openEmis: OpenEmi[] = open
    .filter((i) => i.amount - i.amount_paid > 0)
    .map((i) => ({ id: i.id, dueDate: i.due_date, remainingPaise: toPaise(i.amount - i.amount_paid) }));
  const { allocations, leftoverPaise } = allocateFifo(openEmis, toPaise(amount));
  const byId = new Map(open.map((i) => [i.id, i]));
  const out: Allocation[] = allocations.map((a) => {
    const inst = byId.get(a.id)!;
    const remainingBefore = toPaise(inst.amount - inst.amount_paid);
    const remainingAfter = toRupees(remainingBefore - a.paise);
    return {
      installment_id: a.id,
      seq: inst.seq,
      amount: toRupees(a.paise),
      after: remainingAfter <= 0 ? "paid" : "partial",
      remaining_after: Math.max(0, remainingAfter),
    };
  });
  const outstandingBefore = open.reduce((s, i) => s + Math.max(0, i.amount - i.amount_paid), 0);
  const outstandingAfter = Math.max(0, outstandingBefore - (amount - toRupees(leftoverPaise)));
  return {
    allocations: out,
    leftover: toRupees(leftoverPaise),
    outstanding_after: Math.round(outstandingAfter * 100) / 100,
    summary: describe(out, outstandingAfter),
  };
}

function describe(allocs: Allocation[], outstandingAfter: number): string {
  if (allocs.length === 0) return "Nothing is due on this file.";
  const parts = allocs.map((a) =>
    a.after === "paid" ? `EMI ${a.seq} → Paid (${fmt(a.amount)})` : `EMI ${a.seq} → Partial ${fmt(a.amount)} (${fmt(a.remaining_after)} left)`,
  );
  return `${parts.join(" · ")} · Outstanding after: ${fmt(outstandingAfter)}`;
}

function fmt(v: number): string {
  return "₹" + Math.round(v).toLocaleString("en-IN");
}
