/**
 * Other Finance — the EMI book (doc §2 rows 13–15, §5, §7.3, §9.5).
 *   recordPayment  oldest-first allocation, in one transaction
 *   updatePayment  the dealer may correct amount / mode / reference within 48 h
 *   reversePayment Admin only, with a reason — re-opens the instalments it paid
 *   collections    This week / This month / Overdue / Paid for one dealer
 *   emiBook        Admin, read-only, across dealers
 * Recording money is NEVER blocked by the wallet (doc §4.3).
 */
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { leads, otherFinanceInstallments, otherFinancePayments, otherFinancePlans } from "@/lib/db/schema";
import { allocatePayment, type Allocation, type OpenInstallment } from "./allocate";
import { EDIT_REVERSAL_REASON } from "./emi-receipt-rules";
import { OfError, conflict, notFound } from "./errors";
import { requirePlan, type PlanRow } from "./files";
import { notifyPaymentRecorded, notifyPaymentReversed } from "./notify";
import { type PaymentMode, PAYMENT_MODES } from "./plan-rules";
import { addDaysIso, istDate, monthEnd, summarizeWindow, weekWindow } from "./collections-rules";
import { findDuplicate, paymentsByInstallment, type HistoryAllocation } from "./payment-history";
import { ageInstallment, type AgedInstallment } from "./schedule";
import { effectivePrices } from "./settings";
import { n } from "./wallet";

export type InstallmentRow = typeof otherFinanceInstallments.$inferSelect;
export type PaymentRow = typeof otherFinancePayments.$inferSelect;

export const EDIT_WINDOW_MS = 48 * 60 * 60 * 1000;

export async function listInstallments(planId: string): Promise<InstallmentRow[]> {
  return db.select().from(otherFinanceInstallments).where(eq(otherFinanceInstallments.plan_id, planId)).orderBy(asc(otherFinanceInstallments.seq));
}

export async function listPayments(planId: string): Promise<PaymentRow[]> {
  return db.select().from(otherFinancePayments).where(eq(otherFinancePayments.plan_id, planId)).orderBy(desc(otherFinancePayments.recorded_at));
}

const openOf = (rows: InstallmentRow[]): OpenInstallment[] =>
  rows
    .filter((r) => r.status !== "paid" && n(r.amount) - n(r.amount_paid) > 0)
    .map((r) => ({ id: r.id, seq: r.seq, due_date: String(r.due_date), amount: n(r.amount), amount_paid: n(r.amount_paid) }));

/** Preview for the Record payment modal (doc §7.3). */
export async function previewAllocation(planId: string, amount: number) {
  const rows = await listInstallments(planId);
  return allocatePayment(openOf(rows), amount);
}

export interface RecordArgs {
  amount: number;
  mode: PaymentMode;
  reference?: string | null;
  /** YYYY-MM-DD; today when omitted. */
  paidOn?: string | null;
  receiptUrl?: string | null;
  note?: string | null;
  by: string | null;
  byName?: string | null;
  channel: "web" | "whatsapp";
  /** The dealer saw the "possible duplicate" warning and wants it recorded anyway. */
  confirmDuplicate?: boolean;
}

export async function recordPayment(planId: string, args: RecordArgs) {
  const plan = await requirePlan(planId);
  if (plan.status !== "active") throw conflict(plan.status === "closed" ? "This file is closed." : "The plan is not active yet.");
  const amount = Math.round(Number(args.amount) || 0);
  if (amount <= 0) throw new OfError("Amount must be above zero", 400, "amount_invalid");
  if (!(PAYMENT_MODES as readonly string[]).includes(args.mode)) throw new OfError("Pick a payment mode", 400, "mode_invalid");
  const paidOn = args.paidOn?.trim() || istDate(new Date());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) throw new OfError("Date must be YYYY-MM-DD", 400, "date_invalid");

  // Same reference, or same amount on the same day, as a live payment → ask first (Kartik review).
  if (!args.confirmDuplicate) {
    const earlier = findDuplicate(
      (await listPayments(planId)).map((p) => ({ ...p, paid_on: String(p.paid_on), recorded_at: p.recorded_at, allocations: null })),
      { amount, paid_on: paidOn, reference: args.reference },
    );
    if (earlier) {
      const sameRef = !!args.reference?.trim() && (earlier.reference ?? "").replace(/\s+/g, "").toUpperCase() === args.reference.replace(/\s+/g, "").toUpperCase();
      throw new OfError(
        sameRef
          ? `A payment with reference ${earlier.reference} is already recorded (₹${Number(earlier.amount).toLocaleString("en-IN")} on ${earlier.paid_on}). Record it again only if this is a different payment.`
          : `₹${amount.toLocaleString("en-IN")} paid on ${paidOn} is already recorded on this file. Record it again only if the customer really paid twice.`,
        409,
        "possible_duplicate",
        { duplicate_of: { id: earlier.id, amount: Number(earlier.amount), paid_on: earlier.paid_on, mode: earlier.mode, reference: earlier.reference, recorded_by_name: earlier.recorded_by_name, channel: earlier.channel } },
      );
    }
  }

  const result = await db.transaction(async (tx) => {
    const rows = await tx.select().from(otherFinanceInstallments).where(eq(otherFinanceInstallments.plan_id, planId)).orderBy(asc(otherFinanceInstallments.seq)).for("update");
    const alloc = allocatePayment(openOf(rows), amount);
    if (alloc.leftover > 0) {
      throw new OfError(
        `₹${amount.toLocaleString("en-IN")} is more than the ₹${(amount - alloc.leftover).toLocaleString("en-IN")} outstanding on this file.`,
        400,
        "over_payment",
        { outstanding: amount - alloc.leftover },
      );
    }
    const now = new Date();
    const paidAt = new Date(`${paidOn}T00:00:00Z`);
    for (const a of alloc.allocations) {
      const row = rows.find((r) => r.id === a.installment_id)!;
      const newPaid = n(row.amount_paid) + a.amount;
      await tx
        .update(otherFinanceInstallments)
        .set({ amount_paid: String(newPaid), status: a.after, paid_at: a.after === "paid" ? (paidAt > now ? now : paidAt) : row.paid_at })
        .where(eq(otherFinanceInstallments.id, row.id));
    }
    const [payment] = await tx
      .insert(otherFinancePayments)
      .values({
        plan_id: planId,
        kind: "emi",
        amount: String(amount),
        mode: args.mode,
        reference: args.reference?.trim() || null,
        paid_on: paidOn,
        receipt_url: args.receiptUrl?.trim() || null,
        allocations: alloc.allocations,
        note: args.note?.trim() || null,
        recorded_by: args.by,
        recorded_by_name: args.byName ?? null,
        channel: args.channel,
      })
      .returning();
    await tx.update(otherFinancePlans).set({ updated_at: now }).where(eq(otherFinancePlans.id, planId));
    return { payment, alloc };
  });

  void notifyPaymentRecorded(plan, { amount, summary: result.alloc.summary, channel: args.channel });
  void import("./reminders").then((m) => m.sendReceivedForPayment(plan, result.payment.id)).catch(() => undefined);
  void import("./emi-receipts").then((m) => m.sendEmiReceipt(plan, result.payment.id)).catch((err) => console.warn("[other-finance/emi-receipts] not sent:", err instanceof Error ? err.message : err));
  const { closeIfPaid } = await import("./lifecycle");
  const closed = await closeIfPaid(planId);
  return { payment: result.payment, allocation: result.alloc, closed };
}

/** Within 48 h the dealer may fix the mode / reference / receipt / date; the amount only if nothing else was recorded after it. */
export async function updatePayment(planId: string, paymentId: string, patch: { mode?: PaymentMode; reference?: string | null; paidOn?: string | null; receiptUrl?: string | null; note?: string | null; amount?: number }, by: string | null) {
  const [p] = await db.select().from(otherFinancePayments).where(and(eq(otherFinancePayments.id, paymentId), eq(otherFinancePayments.plan_id, planId))).limit(1);
  if (!p) throw notFound("Payment");
  if (p.reversed_at) throw conflict("This payment was reversed.");
  if (Date.now() - new Date(p.recorded_at).getTime() > EDIT_WINDOW_MS) throw conflict("Payments can be edited for 48 hours only. Ask Admin to reverse it.");
  const set: Partial<PaymentRow> = {};
  if (patch.mode) {
    if (!(PAYMENT_MODES as readonly string[]).includes(patch.mode)) throw new OfError("Pick a payment mode", 400, "mode_invalid");
    set.mode = patch.mode;
  }
  if (patch.reference !== undefined) set.reference = patch.reference?.trim() || null;
  if (patch.receiptUrl !== undefined) set.receipt_url = patch.receiptUrl?.trim() || null;
  if (patch.note !== undefined) set.note = patch.note?.trim() || null;
  if (patch.paidOn) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(patch.paidOn)) throw new OfError("Date must be YYYY-MM-DD", 400, "date_invalid");
    set.paid_on = patch.paidOn;
  }
  if (patch.amount !== undefined && Math.round(patch.amount) !== n(p.amount)) {
    // Simplest correct path: reverse + re-record, so the allocation stays true.
    await reversePayment(planId, paymentId, { by, byName: null, reason: EDIT_REVERSAL_REASON, silent: true });
    const re = await recordPayment(planId, {
      amount: Math.round(patch.amount),
      mode: (set.mode ?? p.mode) as PaymentMode,
      reference: set.reference ?? p.reference,
      paidOn: set.paid_on ?? String(p.paid_on),
      receiptUrl: set.receipt_url ?? p.receipt_url,
      note: set.note ?? p.note,
      by,
      byName: p.recorded_by_name,
      channel: (p.channel as "web" | "whatsapp") ?? "web",
      // The old row is reversed just above — the corrected one is not a duplicate.
      confirmDuplicate: true,
    });
    return re.payment;
  }
  if (Object.keys(set).length === 0) return p;
  const [updated] = await db.update(otherFinancePayments).set(set).where(eq(otherFinancePayments.id, paymentId)).returning();
  return updated;
}

/** Admin: undo a recorded payment (doc §9.5). Re-opens exactly the instalments it paid. */
export async function reversePayment(planId: string, paymentId: string, args: { by: string | null; byName?: string | null; reason: string; silent?: boolean }) {
  if (!args.reason?.trim()) throw new OfError("A reason is needed to reverse a payment", 400, "reason_required");
  const plan = await requirePlan(planId);
  const result = await db.transaction(async (tx) => {
    const [p] = await tx.select().from(otherFinancePayments).where(and(eq(otherFinancePayments.id, paymentId), eq(otherFinancePayments.plan_id, planId))).limit(1).for("update");
    if (!p) throw notFound("Payment");
    if (p.reversed_at) throw conflict("Already reversed.");
    const allocs = (p.allocations as Allocation[] | null) ?? [];
    for (const a of allocs) {
      const [row] = await tx.select().from(otherFinanceInstallments).where(eq(otherFinanceInstallments.id, a.installment_id)).limit(1).for("update");
      if (!row) continue;
      const newPaid = Math.max(0, n(row.amount_paid) - a.amount);
      await tx
        .update(otherFinanceInstallments)
        .set({ amount_paid: String(newPaid), status: newPaid <= 0 ? "scheduled" : newPaid >= n(row.amount) ? "paid" : "partial", paid_at: newPaid >= n(row.amount) ? row.paid_at : null })
        .where(eq(otherFinanceInstallments.id, row.id));
    }
    const now = new Date();
    await tx.update(otherFinancePayments).set({ reversed_at: now, reversed_by: args.by, reversal_reason: args.reason.trim() }).where(eq(otherFinancePayments.id, paymentId));
    // A closed file re-opens when a payment is undone.
    if (plan.status === "closed") await tx.update(otherFinancePlans).set({ status: "active", closed_at: null, close_reason: null, updated_at: now }).where(eq(otherFinancePlans.id, planId));
    return p;
  });
  if (!args.silent) void notifyPaymentReversed(plan, { amount: n(result.amount), reason: args.reason.trim() });
  return result;
}

// ── Views ────────────────────────────────────────────────────────────────────

export interface AgedRow extends InstallmentRow {
  aged: AgedInstallment;
  amount_num: number;
  paid_num: number;
}

export function ageRows(rows: InstallmentRow[], overdueDays: number, today: Date = new Date()): AgedRow[] {
  const todayIso = today.toISOString().slice(0, 10);
  return rows.map((r, i) => {
    const next = rows[i + 1];
    const nextAlsoDue = !!next && String(next.due_date) <= todayIso && next.status !== "paid";
    return { ...r, aged: ageInstallment({ ...r, due_date: String(r.due_date) }, today, overdueDays, nextAlsoDue), amount_num: n(r.amount), paid_num: n(r.amount_paid) };
  });
}

export interface FileProgress {
  total: number;
  paid: number;
  outstanding: number;
  paid_count: number;
  total_count: number;
  overdue_count: number;
  overdue_amount: number;
  next_due: { seq: number; due_date: string; amount: number; remaining: number } | null;
  max_overdue_days: number;
}

export function progressOf(aged: AgedRow[]): FileProgress {
  const total = aged.reduce((s, r) => s + r.amount_num, 0);
  const paid = aged.reduce((s, r) => s + r.paid_num, 0);
  const overdue = aged.filter((r) => ["overdue", "missed"].includes(r.aged.status) || (r.aged.status === "partial" && r.aged.overdue_days > 0));
  const next = aged.find((r) => r.aged.remaining > 0) ?? null;
  return {
    total,
    paid,
    outstanding: Math.max(0, total - paid),
    paid_count: aged.filter((r) => r.status === "paid").length,
    total_count: aged.length,
    overdue_count: overdue.length,
    overdue_amount: overdue.reduce((s, r) => s + r.aged.remaining, 0),
    next_due: next ? { seq: next.seq, due_date: String(next.due_date), amount: next.amount_num, remaining: next.aged.remaining } : null,
    max_overdue_days: aged.reduce((m, r) => Math.max(m, r.aged.overdue_days), 0),
  };
}

export type CollectionsView = "week" | "month" | "overdue" | "paid";

export interface CollectionRow {
  installment_id: string; plan_id: string; file_no: string; lead_id: string; customer: string; phone: string | null;
  seq: number; total_seq: number; due_date: string; amount: number; paid: number; remaining: number; status: string; label: string; overdue_days: number; paid_at: Date | null;
  /** Number of separate transactions that paid into this EMI, and the latest one. */
  payments_count: number;
  last_payment: { paid_on: string; amount: number; mode: string; reference: string | null } | null;
}

/**
 * Collections due (doc §7.4) for one dealer.
 *
 * Without `range` the views keep their old meaning (the WhatsApp digest relies
 * on it): week = unpaid and due within the next 7 days (overdue included),
 * month = unpaid and due by month end, overdue, paid.
 *
 * With `range` (Kartik review, 10 Dec — the web page's Mon–Sun week picker):
 * week/month = EVERY EMI due inside the window, paid or not, so collected vs
 * pending shows; paid = EMIs fully paid inside the window. `summary` is always
 * for the window (this IST week when no range): due · collected · pending.
 */
export async function collections(dealerCode: string, view: CollectionsView, today: Date = new Date(), range?: { from: string; to: string } | null) {
  const todayIso = istDate(today);
  const win = range ?? weekWindow(todayIso);
  const emptySummary = summarizeWindow([], [], win.from, win.to);
  const prices = await effectivePrices(dealerCode);
  const plans = await db
    .select()
    .from(otherFinancePlans)
    .where(and(eq(otherFinancePlans.dealer_code, dealerCode), inArray(otherFinancePlans.status, ["active", "closed"])));
  if (plans.length === 0) return { rows: [] as CollectionRow[], totals: { count: 0, amount: 0 }, summary: emptySummary, range: range ?? null };
  const planIds = plans.map((p) => p.id);
  const [insts, leadRows, pays] = await Promise.all([
    db.select().from(otherFinanceInstallments).where(inArray(otherFinanceInstallments.plan_id, planIds)).orderBy(asc(otherFinanceInstallments.plan_id), asc(otherFinanceInstallments.seq)),
    db.select({ id: leads.id, full_name: leads.full_name, owner_name: leads.owner_name, phone: leads.phone, mobile: leads.mobile }).from(leads).where(inArray(leads.id, plans.map((p) => p.lead_id))),
    db.select().from(otherFinancePayments).where(inArray(otherFinancePayments.plan_id, planIds)),
  ]);
  const leadById = new Map(leadRows.map((l) => [l.id, l]));
  const planById = new Map(plans.map((p) => [p.id, p]));
  const byPlan = new Map<string, InstallmentRow[]>();
  for (const i of insts) byPlan.set(i.plan_id, [...(byPlan.get(i.plan_id) ?? []), i]);
  const txnsByInst = paymentsByInstallment(pays.map((p) => ({ ...p, paid_on: String(p.paid_on), allocations: (p.allocations as HistoryAllocation[] | null) ?? null })));

  // Age against the IST day (the server clock is UTC).
  const ageAt = new Date(`${todayIso}T12:00:00Z`);
  const weekEnd = addDaysIso(todayIso, 7);
  const monthLast = monthEnd(todayIso);
  const rows: CollectionRow[] = [];
  const windowInsts: Array<{ due_date: string; amount: number; remaining: number }> = [];
  for (const [planId, list] of byPlan) {
    const plan = planById.get(planId)!;
    const lead = leadById.get(plan.lead_id);
    const aged = ageRows(list, prices.overdue_days, ageAt);
    for (const r of aged) {
      const due = String(r.due_date);
      windowInsts.push({ due_date: due, amount: r.amount_num, remaining: r.aged.remaining });
      const isPaid = r.aged.status === "paid" || r.aged.status === "paid_late";
      const txns = txnsByInst.get(r.id) ?? [];
      const last = txns[txns.length - 1] ?? null;
      const paidDay = last?.paid_on ?? (r.paid_at ? istDate(new Date(r.paid_at)) : null);
      let include: boolean;
      if (range) {
        include =
          view === "paid"
            ? isPaid && !!paidDay && paidDay >= range.from && paidDay <= range.to
            : view === "overdue"
              ? r.aged.overdue_days > 0 && r.aged.remaining > 0
              : due >= range.from && due <= range.to;
      } else {
        include =
          view === "paid"
            ? isPaid
            : view === "overdue"
              ? r.aged.overdue_days > 0 && r.aged.remaining > 0
              : view === "week"
                ? r.aged.remaining > 0 && due <= weekEnd
                : r.aged.remaining > 0 && due <= monthLast;
      }
      if (!include) continue;
      rows.push({
        installment_id: r.id, plan_id: planId, file_no: plan.file_no, lead_id: plan.lead_id,
        customer: (lead?.full_name || lead?.owner_name || "Customer").trim(), phone: lead?.phone || lead?.mobile || null,
        seq: r.seq, total_seq: list.length, due_date: due, amount: r.amount_num, paid: r.paid_num, remaining: r.aged.remaining, status: r.aged.status, label: r.aged.label, overdue_days: r.aged.overdue_days, paid_at: r.paid_at,
        payments_count: txns.length,
        last_payment: last ? { paid_on: last.paid_on, amount: last.amount, mode: last.mode, reference: last.reference } : null,
      });
    }
  }
  rows.sort((a, b) => (a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : a.customer.localeCompare(b.customer)));
  const amount = rows.reduce((s, r) => s + (view === "paid" ? r.amount : r.remaining), 0);
  const summary = summarizeWindow(
    windowInsts,
    pays.map((p) => ({ paid_on: String(p.paid_on), amount: n(p.amount), kind: p.kind, reversed: !!p.reversed_at })),
    win.from,
    win.to,
  );
  return { rows, totals: { count: rows.length, amount }, summary, range: range ?? null };
}

/** Admin EMI book (doc §9.5): every active/closed file with progress; filters optional. */
export async function emiBook(filter: { dealerCode?: string | null; status?: "active" | "closed" | null; overdueOnly?: boolean } = {}) {
  const where = [inArray(otherFinancePlans.status, filter.status ? [filter.status] : ["active", "closed"])];
  if (filter.dealerCode) where.push(eq(otherFinancePlans.dealer_code, filter.dealerCode));
  const plans = await db.select().from(otherFinancePlans).where(and(...where)).orderBy(desc(otherFinancePlans.disbursed_at));
  if (plans.length === 0) return [];
  const planIds = plans.map((p) => p.id);
  const [insts, leadRows] = await Promise.all([
    db.select().from(otherFinanceInstallments).where(inArray(otherFinanceInstallments.plan_id, planIds)).orderBy(asc(otherFinanceInstallments.seq)),
    db.select({ id: leads.id, full_name: leads.full_name, owner_name: leads.owner_name, phone: leads.phone, mobile: leads.mobile, city: leads.city }).from(leads).where(inArray(leads.id, plans.map((p) => p.lead_id))),
  ]);
  const leadById = new Map(leadRows.map((l) => [l.id, l]));
  const byPlan = new Map<string, InstallmentRow[]>();
  for (const i of insts) byPlan.set(i.plan_id, [...(byPlan.get(i.plan_id) ?? []), i]);
  const priceCache = new Map<string, number>();
  const out = [];
  for (const p of plans) {
    if (!priceCache.has(p.dealer_code)) priceCache.set(p.dealer_code, (await effectivePrices(p.dealer_code)).overdue_days);
    const aged = ageRows(byPlan.get(p.id) ?? [], priceCache.get(p.dealer_code)!);
    const progress = progressOf(aged);
    if (filter.overdueOnly && progress.overdue_count === 0) continue;
    const lead = leadById.get(p.lead_id);
    out.push({
      plan: p,
      customer: (lead?.full_name || lead?.owner_name || "Customer").trim(),
      phone: lead?.phone || lead?.mobile || null,
      city: lead?.city ?? null,
      progress,
    });
  }
  return out;
}

/** Due-today / overdue digest for the cron (doc §11 "Collections digest"). */
export async function dueDigest(dealerCode: string, today: Date = new Date()) {
  const [week, overdue] = await Promise.all([collections(dealerCode, "week", today), collections(dealerCode, "overdue", today)]);
  const todayIso = istDate(today);
  return {
    due_today: week.rows.filter((r) => r.due_date === todayIso),
    due_week: week.rows,
    overdue: overdue.rows,
  };
}

export { gte, lte, isNull, sql, type PlanRow };
