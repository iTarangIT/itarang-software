/**
 * Other Finance — monthly statement with GST + Admin revenue report (doc §13
 * Phase 3). The wallet is prepaid, so the statement is a usage statement of the
 * month's charge lines (charges − refunds); the prices include GST.
 * Mirrors monthlyStatement() in src/lib/nbfc/charging.ts, keyed by dealer.
 */
import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { dealerWalletLedger, dealerWallets, dealers, otherFinancePlans, otherFinanceStatements } from "@/lib/db/schema";
import { ITARANG_COMPANY } from "@/lib/brand/company";
import { OfError } from "./errors";
import { getOtherFinancePrices } from "./settings";
import { isMonth, monthLabel, monthOf, previousMonth, statementLines, statementTotals, type StatementLine, type StatementTotals } from "./statement-rules";
import { n } from "./wallet";

export { isMonth, monthLabel, monthOf, previousMonth };

export interface Statement {
  dealer_code: string;
  dealer: { name: string; gstin: string | null; phone: string | null; email: string | null };
  month: string;
  label: string;
  lines: StatementLine[];
  totals: StatementTotals;
  opening_balance: number;
  closing_balance: number;
  generated_at: Date;
  pdf_key: string | null;
}

async function dealerRow(code: string) {
  const [d] = await db.select({ company: dealers.company_name, owner: dealers.owner_name, gst: dealers.gst_number, phone: dealers.owner_phone, email: dealers.owner_email }).from(dealers).where(eq(dealers.dealer_id, code)).limit(1);
  return { name: (d?.company || d?.owner || code).trim(), gstin: d?.gst ?? null, phone: d?.phone ?? null, email: d?.email ?? null };
}

/** Build (and store) the statement for one dealer-month. Re-running refreshes the stored row. */
export async function buildStatement(dealerCode: string, month: string, by: string | null = null): Promise<Statement> {
  if (!isMonth(month)) throw new OfError("month must be YYYY-MM", 400, "bad_month");
  const prices = await getOtherFinancePrices();
  const rows = await db
    .select()
    .from(dealerWalletLedger)
    .where(and(eq(dealerWalletLedger.dealer_code, dealerCode), eq(dealerWalletLedger.month, month)))
    .orderBy(asc(dealerWalletLedger.created_at));
  const lines = statementLines(rows);
  const totals = statementTotals(lines, prices.gst_pct);
  const [before] = await db
    .select({ balance_after: dealerWalletLedger.balance_after })
    .from(dealerWalletLedger)
    .where(and(eq(dealerWalletLedger.dealer_code, dealerCode), lt(dealerWalletLedger.month, month)))
    .orderBy(desc(dealerWalletLedger.created_at))
    .limit(1);
  const opening = n(before?.balance_after);
  const closing = rows.length ? n(rows[rows.length - 1].balance_after) : opening;
  const now = new Date();
  const [stored] = await db
    .insert(otherFinanceStatements)
    .values({
      dealer_code: dealerCode,
      month,
      lines,
      charges: String(totals.taxable),
      gst_pct: String(totals.gst_pct),
      gst_amount: String(totals.gst_amount),
      total: String(totals.total),
      recharges: String(totals.recharges),
      opening_balance: String(opening),
      closing_balance: String(closing),
      generated_at: now,
      generated_by: by,
    })
    .onConflictDoUpdate({
      target: [otherFinanceStatements.dealer_code, otherFinanceStatements.month],
      set: { lines, charges: String(totals.taxable), gst_pct: String(totals.gst_pct), gst_amount: String(totals.gst_amount), total: String(totals.total), recharges: String(totals.recharges), opening_balance: String(opening), closing_balance: String(closing), generated_at: now, generated_by: by },
    })
    .returning({ pdf_key: otherFinanceStatements.pdf_key });
  return { dealer_code: dealerCode, dealer: await dealerRow(dealerCode), month, label: monthLabel(month), lines, totals, opening_balance: opening, closing_balance: closing, generated_at: now, pdf_key: stored?.pdf_key ?? null };
}

/** Months that have ledger lines for this dealer, newest first. */
export async function statementMonths(dealerCode: string): Promise<Array<{ month: string; label: string; lines: number }>> {
  const rows = await db
    .select({ month: dealerWalletLedger.month, lines: sql<number>`count(*)::int` })
    .from(dealerWalletLedger)
    .where(eq(dealerWalletLedger.dealer_code, dealerCode))
    .groupBy(dealerWalletLedger.month)
    .orderBy(desc(dealerWalletLedger.month));
  return rows.map((r) => ({ month: r.month, label: monthLabel(r.month), lines: Number(r.lines) }));
}

const inr = (v: number) => "₹" + v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
const TYPE_LABEL: Record<string, string> = { processing: "Processing charge (credit report + checks)", disbursal: "Disbursal charge (tracking, EMI book, access period)", renewal: "Access renewal", other: "Other charge" };
const KIND_LABEL: Record<string, string> = { charge: "Charge", refund: "Refund", topup: "Recharge", manual_credit: "Credit by iTarang", reversal: "Reversal", adjustment: "Adjustment" };

/** Self-contained A4 HTML (no external assets) — rendered by renderPdfFromHtml. */
export function statementHtml(s: Statement): string {
  const rows = s.lines
    .map(
      (l) => `<tr><td>${esc(new Date(l.date + "T00:00:00Z").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }))}</td><td>${esc(KIND_LABEL[l.kind] ?? l.kind)}${l.charge_type ? ` · ${esc(l.charge_type)}` : ""}</td><td>${esc(l.description)}</td><td class="r ${l.amount < 0 ? "neg" : "pos"}">${l.amount < 0 ? "−" : "+"}${inr(Math.abs(l.amount))}</td></tr>`,
    )
    .join("");
  const byType = Object.entries(s.totals.by_type)
    .map(([t, v]) => `<tr><td>${esc(TYPE_LABEL[t] ?? t)}</td><td class="r">${v.count}</td><td class="r">${inr(v.amount)}</td></tr>`)
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Other/Self Finance statement ${esc(s.month)}</title>
<style>
  @page { size: A4; margin: 12mm; }
  body { font-family: Arial, Helvetica, sans-serif; color: #111827; font-size: 11px; margin: 0; }
  h1 { font-size: 20px; margin: 0; color: #0047AB; } h2 { font-size: 13px; margin: 18px 0 6px; }
  .head { display: flex; justify-content: space-between; border-bottom: 3px solid #0047AB; padding-bottom: 10px; }
  .muted { color: #6b7280; } .box { border: 1px solid #e5e7eb; border-radius: 8px; padding: 10px 12px; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 12px; }
  table { width: 100%; border-collapse: collapse; } th, td { padding: 6px 8px; border-bottom: 1px solid #f1f5f9; text-align: left; vertical-align: top; }
  th { background: #f8fafc; font-size: 10px; text-transform: uppercase; letter-spacing: .04em; color: #475569; }
  .r { text-align: right; white-space: nowrap; } .neg { color: #b91c1c; } .pos { color: #047857; }
  .totals td { border: 0; padding: 4px 8px; } .totals .grand td { border-top: 2px solid #0047AB; font-weight: 700; font-size: 13px; }
  .tiles { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-top: 12px; }
  .tile { border: 1px solid #e5e7eb; border-radius: 8px; padding: 8px 10px; } .tile b { display: block; font-size: 15px; margin-top: 2px; }
  .foot { margin-top: 18px; font-size: 9.5px; color: #6b7280; border-top: 1px solid #e5e7eb; padding-top: 8px; }
</style></head><body>
<div class="head">
  <div><h1>iTarang · Other/Self Finance</h1><div class="muted">Wallet usage statement · ${esc(s.label)}</div><div class="muted">${esc(ITARANG_COMPANY.name)} · GSTIN ${esc(ITARANG_COMPANY.gstin)}</div></div>
  <div style="text-align:right"><div><b>${esc(s.dealer.name)}</b></div><div class="muted">${esc(s.dealer_code)}${s.dealer.gstin ? ` · GSTIN ${esc(s.dealer.gstin)}` : ""}</div><div class="muted">Generated ${esc(s.generated_at.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }))}</div></div>
</div>
<div class="tiles">
  <div class="tile"><span class="muted">Opening balance</span><b>${inr(s.opening_balance)}</b></div>
  <div class="tile"><span class="muted">Recharges</span><b>${inr(s.totals.recharges)}</b></div>
  <div class="tile"><span class="muted">Charges (net of refunds)</span><b>${inr(s.totals.total)}</b></div>
  <div class="tile"><span class="muted">Closing balance</span><b>${inr(s.closing_balance)}</b></div>
</div>
<div class="grid">
  <div class="box"><h2 style="margin-top:0">Charges by type</h2><table><tr><th>Type</th><th class="r">Lines</th><th class="r">Amount</th></tr>${byType || `<tr><td colspan="3" class="muted">No charges this month.</td></tr>`}</table></div>
  <div class="box"><h2 style="margin-top:0">GST summary</h2><table class="totals">
    <tr><td>Taxable value</td><td class="r">${inr(s.totals.taxable)}</td></tr>
    <tr><td>GST @ ${s.totals.gst_pct}%</td><td class="r">${inr(s.totals.gst_amount)}</td></tr>
    <tr class="grand"><td>Charges less refunds (GST included)</td><td class="r">${inr(s.totals.total)}</td></tr>
    <tr><td class="muted">Files charged</td><td class="r muted">${s.totals.files_charged}</td></tr>
  </table></div>
</div>
<h2>Ledger · ${s.lines.length} line${s.lines.length === 1 ? "" : "s"}</h2>
<table><tr><th>Date</th><th>Kind</th><th>Description</th><th class="r">Amount</th></tr>${rows || `<tr><td colspan="4" class="muted">No wallet activity this month.</td></tr>`}</table>
<div class="foot">The wallet is prepaid: this statement shows the GST included in the month's charges. Prices per Settings › Other/Self Finance at the time of each charge. Questions: it@itarang.com.</div>
</body></html>`;
}

/** PDF bytes for a dealer-month (stored under other-finance-statements/<dealer>/<month>.pdf when S3 is on). */
export async function statementPdf(dealerCode: string, month: string, by: string | null = null): Promise<{ statement: Statement; pdf: Buffer }> {
  const statement = await buildStatement(dealerCode, month, by);
  const { renderPdfFromHtml } = await import("@/lib/pdf/render-html");
  const pdf = await renderPdfFromHtml(statementHtml(statement));
  try {
    const { isS3Backend, putObject } = await import("@/lib/storage/s3");
    if (isS3Backend) {
      const key = `${dealerCode}/${month}.pdf`;
      await putObject("other-finance-statements", key, pdf, "application/pdf");
      await db.update(otherFinanceStatements).set({ pdf_key: key }).where(and(eq(otherFinanceStatements.dealer_code, dealerCode), eq(otherFinanceStatements.month, month)));
      statement.pdf_key = key;
    }
  } catch (err) {
    console.warn("[other-finance/statement] PDF store skipped:", err instanceof Error ? err.message : err);
  }
  return { statement, pdf };
}

export interface RevenueRow {
  dealer_code: string;
  dealer_name: string;
  lines: number;
  processing: number;
  disbursal: number;
  renewal: number;
  refunds: number;
  taxable: number;
  gst_amount: number;
  total: number;
  recharges: number;
  files_charged: number;
  balance: number;
  active_files: number;
}

/** Admin revenue report for a month: every dealer's charges, GST and recharges. */
export async function revenueReport(month: string) {
  if (!isMonth(month)) throw new OfError("month must be YYYY-MM", 400, "bad_month");
  const prices = await getOtherFinancePrices();
  const rows = await db.select().from(dealerWalletLedger).where(eq(dealerWalletLedger.month, month)).orderBy(asc(dealerWalletLedger.created_at));
  const codes = [...new Set(rows.map((r) => r.dealer_code))];
  const [dealerRows, walletRows, activeRows] = await Promise.all([
    codes.length ? db.select({ dealer_id: dealers.dealer_id, company: dealers.company_name, owner: dealers.owner_name }).from(dealers).where(inArray(dealers.dealer_id, codes)) : Promise.resolve([]),
    codes.length ? db.select({ dealer_code: dealerWallets.dealer_code, balance: dealerWallets.balance }).from(dealerWallets).where(inArray(dealerWallets.dealer_code, codes)) : Promise.resolve([]),
    codes.length
      ? db.select({ dealer_code: otherFinancePlans.dealer_code, n: sql<number>`count(*)::int` }).from(otherFinancePlans).where(and(inArray(otherFinancePlans.dealer_code, codes), eq(otherFinancePlans.status, "active"))).groupBy(otherFinancePlans.dealer_code)
      : Promise.resolve([]),
  ]);
  const out: RevenueRow[] = codes.map((code) => {
    const lines = statementLines(rows.filter((r) => r.dealer_code === code));
    const t = statementTotals(lines, prices.gst_pct);
    const d = dealerRows.find((x) => x.dealer_id === code);
    return {
      dealer_code: code,
      dealer_name: (d?.company || d?.owner || code).trim(),
      lines: lines.length,
      processing: t.by_type.processing?.amount ?? 0,
      disbursal: t.by_type.disbursal?.amount ?? 0,
      renewal: t.by_type.renewal?.amount ?? 0,
      refunds: t.refunds,
      taxable: t.taxable,
      gst_amount: t.gst_amount,
      total: t.total,
      recharges: t.recharges,
      files_charged: t.files_charged,
      balance: n(walletRows.find((w) => w.dealer_code === code)?.balance),
      active_files: Number(activeRows.find((a) => a.dealer_code === code)?.n ?? 0),
    };
  });
  out.sort((a, b) => b.taxable - a.taxable);
  const sum = (k: keyof RevenueRow) => Math.round(out.reduce((s, r) => s + Number(r[k]), 0) * 100) / 100;
  return {
    month,
    label: monthLabel(month),
    gst_pct: prices.gst_pct,
    rows: out,
    totals: { dealers: out.length, processing: sum("processing"), disbursal: sum("disbursal"), renewal: sum("renewal"), refunds: sum("refunds"), taxable: sum("taxable"), gst_amount: sum("gst_amount"), total: sum("total"), recharges: sum("recharges"), files_charged: sum("files_charged") },
  };
}

/** Cron (1st–3rd of the month): previous month's statement for every dealer with lines; tells the dealer. */
export async function runMonthlyStatements(now: Date = new Date()) {
  const month = previousMonth(monthOf(now));
  const codes = await db.selectDistinct({ dealer_code: dealerWalletLedger.dealer_code }).from(dealerWalletLedger).where(eq(dealerWalletLedger.month, month));
  const existing = await db.select({ dealer_code: otherFinanceStatements.dealer_code }).from(otherFinanceStatements).where(eq(otherFinanceStatements.month, month));
  const have = new Set(existing.map((e) => e.dealer_code));
  let built = 0;
  for (const c of codes) {
    if (have.has(c.dealer_code)) continue;
    const st = await buildStatement(c.dealer_code, month, null);
    built++;
    const { notifyStatementReady } = await import("./notify");
    void notifyStatementReady(c.dealer_code, st.month, st.label, st.totals.total);
  }
  return { month, dealers: codes.length, built };
}
