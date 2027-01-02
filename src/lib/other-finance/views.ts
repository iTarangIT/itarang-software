/**
 * Other Finance — read models shared by the dealer and Admin APIs: one file
 * row with progress, the dealer home summary, the full file detail.
 */
import { and, asc, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { dealerWalletLedger, leads, otherFinanceInstallments, otherFinancePayments, otherFinancePlans, otherFinanceVerifications } from "@/lib/db/schema";
import { creditReportBlockers } from "./credit-report";
import { computeDocResults, getVerification, requirePlan, type DocResult, type PlanRow, type VerificationRow } from "./files";
import { fileDocuments, forViewer, type FileDocument, type VerificationCardView } from "./file-documents";
import { fileCharge, type FileCharge } from "./payment-structure";
import { hasFullAccess } from "./plan-rules";
import type { FileUser } from "@/lib/storage/fileAuthz";
import { ageRows, progressOf, type AgedRow, type FileProgress, type InstallmentRow, type PaymentRow } from "./payments";
import { accessState, type AccessState } from "./access-rules";
import { identityOfLeads } from "./identity";
import { planWaitsFor } from "./identity-rules";
import { effectivePrices, getDealerConfig, planChecks, type CheckKey, type EffectivePrices } from "./settings";
import { getOrCreateDealerWallet, n, walletSummary, type WalletSummary } from "./wallet";

export const STATUS_LABELS: Record<string, string> = {
  checks_pending: "Checks pending",
  waiting_wallet: "Waiting for recharge",
  report_pending: "Credit report pending",
  needs_decision: "With iTarang",
  document_requested: "Document needed",
  approved: "Approved — enter plan",
  rejected: "Not approved",
  active: "Active",
  closed: "Completed",
  cancelled: "Cancelled",
};

export interface FileRowView {
  id: string;
  file_no: string;
  lead_id: string;
  dealer_code: string;
  status: string;
  status_label: string;
  channel: string;
  customer: string;
  phone: string | null;
  city: string | null;
  battery: string | null;
  battery_serial: string | null;
  plan: { price: number; down: number; loan: number; emi: number; months: number; rate: number; first_due: string | null } | null;
  progress: FileProgress | null;
  credit_score: number | null;
  credit_report_status: string | null;
  decision: string | null;
  condition_text: string | null;
  access_until: Date | null;
  full_access: boolean;
  created_at: Date;
  updated_at: Date;
  disbursed_at: Date | null;
  results_ready_at: Date | null;
  otp_verified: boolean;
  /** "PAN", "Aadhaar and PAN": not verified yet, so the plan cannot be entered. Null = nothing. */
  plan_waits_for: string | null;
}

function planOf(p: PlanRow): FileRowView["plan"] {
  if (!p.selling_price || !p.tenure_months) return null;
  return {
    price: n(p.selling_price),
    down: n(p.down_payment),
    loan: n(p.loan_amount),
    emi: n(p.emi),
    months: p.tenure_months,
    rate: n(p.interest_pct),
    first_due: p.first_due_date ? String(p.first_due_date) : null,
  };
}

/** Rows for a set of plans (dealer home, Admin tab). */
export async function fileRows(plans: PlanRow[]): Promise<FileRowView[]> {
  if (plans.length === 0) return [];
  const ids = plans.map((p) => p.id);
  const leadIds = [...new Set(plans.map((p) => p.lead_id))];
  const waiting = plans.filter((p) => p.status === "needs_decision" || p.status === "approved").map((p) => p.lead_id);
  const [identity, verifs, insts, leadRows] = await Promise.all([
    identityOfLeads([...new Set(waiting)]),
    db.select().from(otherFinanceVerifications).where(inArray(otherFinanceVerifications.plan_id, ids)),
    db.select().from(otherFinanceInstallments).where(inArray(otherFinanceInstallments.plan_id, ids)).orderBy(asc(otherFinanceInstallments.seq)),
    db.select({ id: leads.id, full_name: leads.full_name, owner_name: leads.owner_name, phone: leads.phone, mobile: leads.mobile, city: leads.city }).from(leads).where(inArray(leads.id, leadIds)),
  ]);
  const vByPlan = new Map(verifs.map((v) => [v.plan_id, v]));
  const leadById = new Map(leadRows.map((l) => [l.id, l]));
  const instByPlan = new Map<string, InstallmentRow[]>();
  for (const i of insts) instByPlan.set(i.plan_id, [...(instByPlan.get(i.plan_id) ?? []), i]);
  const overdueDays = new Map<string, number>();
  for (const code of new Set(plans.map((p) => p.dealer_code))) overdueDays.set(code, (await effectivePrices(code)).overdue_days);

  return plans.map((p) => {
    const v = vByPlan.get(p.id);
    const lead = leadById.get(p.lead_id);
    const list = instByPlan.get(p.id) ?? [];
    const progress = list.length ? progressOf(ageRows(list, overdueDays.get(p.dealer_code) ?? 15)) : null;
    const cond = (p.condition as { text?: string } | null)?.text ?? null;
    const known = identity.get(p.lead_id);
    // After iTarang asked for a document the file waits for iTarang, not for the customer.
    const waitsFor = known && !(p.status === "needs_decision" && v?.decision) ? planWaitsFor(p, known) : null;
    return {
      id: p.id,
      file_no: p.file_no,
      lead_id: p.lead_id,
      dealer_code: p.dealer_code,
      status: p.status,
      status_label: waitsFor ? `Waiting for ${waitsFor}` : STATUS_LABELS[p.status] ?? p.status,
      plan_waits_for: waitsFor,
      channel: p.channel,
      customer: (lead?.full_name || lead?.owner_name || "Customer").trim(),
      phone: lead?.phone || lead?.mobile || null,
      city: lead?.city ?? null,
      battery: p.battery_model ?? null,
      battery_serial: p.battery_serial ?? null,
      plan: planOf(p),
      progress,
      credit_score: v?.credit_score ?? null,
      credit_report_status: v?.credit_report_status ?? null,
      decision: v?.decision ?? null,
      condition_text: cond,
      access_until: p.access_until,
      full_access: hasFullAccess(p),
      created_at: p.created_at,
      updated_at: p.updated_at,
      disbursed_at: p.disbursed_at,
      results_ready_at: v?.results_ready_at ?? null,
      otp_verified: !!p.otp_verified_at,
    };
  });
}

export interface DealerSummary {
  wallet: WalletSummary;
  enabled: boolean;
  tiles: { active: number; with_itarang: number; waiting_wallet: number; approved: number; due_week: number; due_week_amount: number; overdue: number; overdue_amount: number; collected_month: number };
  files: FileRowView[];
}

export async function dealerSummary(dealerCode: string): Promise<DealerSummary> {
  const [wallet, cfg, plans] = await Promise.all([
    walletSummary(dealerCode),
    getDealerConfig(dealerCode),
    db.select().from(otherFinancePlans).where(eq(otherFinancePlans.dealer_code, dealerCode)).orderBy(desc(otherFinancePlans.updated_at)),
  ]);
  const files = await fileRows(plans);
  const today = new Date();
  const weekEnd = new Date(today); weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);
  const weekIso = weekEnd.toISOString().slice(0, 10);
  const monthKey = today.toISOString().slice(0, 7);
  let due_week = 0, due_week_amount = 0, overdue = 0, overdue_amount = 0;
  for (const f of files) {
    if (!f.progress) continue;
    if (f.progress.next_due && f.progress.next_due.due_date <= weekIso) { due_week += 1; due_week_amount += f.progress.next_due.remaining; }
    if (f.progress.overdue_count > 0) { overdue += 1; overdue_amount += f.progress.overdue_amount; }
  }
  const activeIds = plans.filter((p) => ["active", "closed"].includes(p.status)).map((p) => p.id);
  let collected_month = 0;
  if (activeIds.length) {
    const pays = await db
      .select({ amount: otherFinancePayments.amount, paid_on: otherFinancePayments.paid_on, reversed_at: otherFinancePayments.reversed_at })
      .from(otherFinancePayments)
      .where(inArray(otherFinancePayments.plan_id, activeIds));
    collected_month = pays.filter((p) => !p.reversed_at && String(p.paid_on).startsWith(monthKey)).reduce((s, p) => s + n(p.amount), 0);
  }
  return {
    wallet,
    enabled: cfg.enabled,
    tiles: {
      active: files.filter((f) => f.status === "active").length,
      with_itarang: files.filter((f) => ["checks_pending", "report_pending", "needs_decision"].includes(f.status)).length,
      waiting_wallet: files.filter((f) => f.status === "waiting_wallet").length,
      approved: files.filter((f) => f.status === "approved" && !f.plan_waits_for).length,
      due_week, due_week_amount, overdue, overdue_amount, collected_month,
    },
    files,
  };
}

/** E-409 — the newest files that were submitted or charged: what each paid, and what is left. */
export async function walletFileCharges(dealerCode: string, prices: EffectivePrices, limit = 25): Promise<FileCharge[]> {
  const plans = await db
    .select()
    .from(otherFinancePlans)
    .where(and(eq(otherFinancePlans.dealer_code, dealerCode), or(isNotNull(otherFinancePlans.required_checks), sql`EXISTS (SELECT 1 FROM dealer_wallet_ledger l WHERE l.plan_id = ${otherFinancePlans}.id)`)))
    .orderBy(desc(otherFinancePlans.created_at))
    .limit(limit);
  if (!plans.length) return [];
  const [lines, names] = await Promise.all([
    db
      .select({ id: dealerWalletLedger.id, plan_id: dealerWalletLedger.plan_id, charge_type: dealerWalletLedger.charge_type, amount: dealerWalletLedger.amount })
      .from(dealerWalletLedger)
      .where(inArray(dealerWalletLedger.plan_id, plans.map((p) => p.id))),
    db.select({ id: leads.id, full_name: leads.full_name, owner_name: leads.owner_name }).from(leads).where(inArray(leads.id, plans.map((p) => p.lead_id))),
  ]);
  const nameOf = new Map(names.map((l) => [l.id, (l.full_name || l.owner_name || "Customer").trim()]));
  return plans.map((p) => fileCharge(p, nameOf.get(p.lead_id) ?? "Customer", lines, prices));
}

export interface FileDetail {
  file: FileRowView;
  plan: PlanRow;
  verification: VerificationRow | null;
  doc_results: DocResult[];
  schedule: AgedRow[];
  payments: PaymentRow[];
  ledger: Array<typeof dealerWalletLedger.$inferSelect>;
  prices: EffectivePrices;
  wallet_balance: number;
  blockers: Array<{ code: string; message: string }>;
  condition: { text: string; min_down_pct?: number | null; max_tenure?: number | null; max_loan?: number | null } | null;
  /** E-405 — access period state (read-only after 12 months) and the open device request, if any. */
  access: AccessState;
  open_device_request: { id: string; type: string; status: string; expires_at: Date; created_at: Date } | null;
  immobilised: boolean;
  /** Every uploaded document (download links) + each verification card result. */
  documents: FileDocument[];
  cards: VerificationCardView[];
  credit_report_download: boolean;
  /** E-409 — the checks this file needs (frozen at Submit). */
  checks: CheckKey[];
}

export async function fileDetail(planId: string, viewer: FileUser | null = null): Promise<FileDetail> {
  let plan = await requirePlan(planId);
  // Documents are a live view, not the snapshot from when the report ran: a
  // file waiting on a decision re-checks (and auto-approves once clean); an
  // earlier file just re-reads the list. No wallet / report side effects here.
  let liveDocs: DocResult[] | null = null;
  try {
    // Battery already went out through the lead's Step 5 → make the file active first.
    if (!["active", "closed", "cancelled", "rejected"].includes(plan.status)) {
      const { adoptDispatchedSale } = await import("./adopt-dispatch");
      const r = await adoptDispatchedSale(plan.lead_id);
      if (r.plan) plan = r.plan;
    }
    if (plan.status === "needs_decision") {
      const { advanceFile } = await import("./files");
      await advanceFile(planId, { trigger: "poll" });
      plan = await requirePlan(planId);
    }
    // 9 Dec 2026: the Documents card always shows what is on the lead now —
    // every status, not the snapshot saved when the credit report ran (which
    // read "missing" for documents uploaded a moment later).
    liveDocs = await computeDocResults(plan.lead_id, await getDealerConfig(plan.dealer_code), planChecks(plan, await effectivePrices(plan.dealer_code)));
  } catch (err) {
    console.warn("[other-finance] live document check failed:", err instanceof Error ? err.message : err);
  }
  const [verification, [file], schedule, payments, ledger, prices, wallet, kyc] = await Promise.all([
    getVerification(planId),
    fileRows([plan]),
    db.select().from(otherFinanceInstallments).where(eq(otherFinanceInstallments.plan_id, planId)).orderBy(asc(otherFinanceInstallments.seq)),
    db.select().from(otherFinancePayments).where(eq(otherFinancePayments.plan_id, planId)).orderBy(desc(otherFinancePayments.recorded_at)),
    db.select().from(dealerWalletLedger).where(and(eq(dealerWalletLedger.plan_id, planId))).orderBy(desc(dealerWalletLedger.created_at)),
    effectivePrices(plan.dealer_code),
    getOrCreateDealerWallet(plan.dealer_code),
    fileDocuments(plan.lead_id).catch((err) => {
      console.warn("[other-finance] file documents failed:", err instanceof Error ? err.message : err);
      return { documents: [] as FileDocument[], cards: [] as VerificationCardView[] };
    }),
  ]);
  const openReq = ["active", "closed"].includes(plan.status)
    ? await import("./device-requests").then((m) => m.openRequestFor(planId)).catch(() => null)
    : null;
  let blockers: Array<{ code: string; message: string }> = [];
  if (verification && !["approved", "rejected", "active", "closed", "cancelled"].includes(plan.status)) {
    const { isConsentCompleted } = await import("@/lib/kyc/admin-workflow");
    blockers = creditReportBlockers(plan, verification, prices, n(wallet.balance), await isConsentCompleted(plan.lead_id));
  }
  return {
    file,
    plan,
    verification,
    doc_results: liveDocs ?? ((verification?.doc_results as DocResult[] | null) ?? []),
    schedule: ageRows(schedule, prices.overdue_days),
    payments,
    ledger,
    prices,
    wallet_balance: n(wallet.balance),
    blockers,
    condition: (plan.condition as FileDetail["condition"]) ?? null,
    access: accessState(plan),
    open_device_request: openReq ? { id: openReq.id, type: openReq.type, status: openReq.status, expires_at: openReq.expires_at, created_at: openReq.created_at } : null,
    immobilised: !!(plan.immobilised_at && (!plan.mobilised_at || plan.immobilised_at > plan.mobilised_at)),
    documents: await forViewer(plan.lead_id, kyc.documents, viewer),
    cards: kyc.cards,
    credit_report_download: verification?.credit_report_status === "done",
    checks: planChecks(plan, prices),
  };
}
