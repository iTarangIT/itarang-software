/**
 * Other/Self Finance — the receipt a CUSTOMER gets from the DEALER for an EMI
 * payment. PURE.
 *
 * The dealer is the one who took the money, so the dealer's name, address and
 * contact head the receipt; iTarang is not on it. (The dealer's own receipts
 * from iTarang are in receipt-rules.ts.)
 */
import { amountInWords } from "@/lib/leads/quote-pdf/amount-in-words";
import { PAYMENT_MODE_LABELS } from "./plan-rules";
import { esc, money, receiptNo } from "./receipt-rules";

/** reversal_reason when a dealer corrects an amount: the old payment is reversed and recorded again. */
export const EDIT_REVERSAL_REASON = "Edited by the dealer within 48 h";

export interface EmiReceiptPayment {
  id: string;
  kind: string;
  amount: string | number;
  mode: string;
  reference: string | null;
  paid_on: string;
  recorded_at: Date;
  reversed_at: Date | null;
  reversal_reason: string | null;
  allocations: unknown;
}
export interface EmiReceiptInstallment {
  id: string;
  seq: number;
  due_date: string;
  amount: string | number;
  amount_paid: string | number;
}
export interface EmiReceiptDealer {
  name: string;
  owner?: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
}

export interface EmiReceipt {
  no: string;
  /** The number of the receipt this one corrects. */
  replaces: string | null;
  dealer: EmiReceiptDealer;
  customer: string;
  fileNo: string;
  paidOn: string;
  mode: string;
  reference: string | null;
  amount: number;
  emis: Array<{ seq: number; due: string; amount: number; left: number }>;
  emisPaid: number;
  emisTotal: number;
  /** Still to pay on the whole file after this payment. */
  pending: number;
  next: { seq: number; due: string; amount: number } | null;
  test?: boolean;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 2026-12-29 → 29 Dec 2026 */
export const longDay = (iso: string): string => {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d} ${MONTHS[Number(m) - 1] ?? m} ${y}`;
};

const round2 = (v: number) => Math.round(v * 100) / 100;
const allocsOf = (p: EmiReceiptPayment) => (Array.isArray(p.allocations) ? (p.allocations as Array<{ installment_id: string; seq: number; amount: number; remaining_after?: number }>) : []);

export const emiReceiptNo = (p: Pick<EmiReceiptPayment, "id" | "recorded_at">): string => receiptNo({ id: p.id, created_at: p.recorded_at }).replace("OFR-", "EMI-");

/**
 * What the file looked like right after `payment`: money recorded later is taken
 * out again, so sending an old receipt again shows the same pending amount.
 */
export function buildEmiReceipt(a: {
  payment: EmiReceiptPayment;
  payments: readonly EmiReceiptPayment[];
  installments: readonly EmiReceiptInstallment[];
  dealer: EmiReceiptDealer;
  customer: string;
  fileNo: string;
}): EmiReceipt {
  const { payment } = a;
  const laterPaid = new Map<string, number>();
  for (const p of a.payments) {
    if (p.id === payment.id || p.kind !== "emi" || p.reversed_at || p.recorded_at <= payment.recorded_at) continue;
    for (const x of allocsOf(p)) laterPaid.set(x.installment_id, (laterPaid.get(x.installment_id) ?? 0) + Number(x.amount));
  }
  const rows = [...a.installments]
    .sort((x, y) => x.seq - y.seq)
    .map((i) => ({ id: i.id, seq: i.seq, due: longDay(i.due_date), left: round2(Math.max(0, Number(i.amount) - Number(i.amount_paid) + (laterPaid.get(i.id) ?? 0))) }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const next = rows.find((r) => r.left > 0) ?? null;
  const corrected = a.payments.find((p) => {
    const gap = p.reversed_at ? payment.recorded_at.getTime() - p.reversed_at.getTime() : -1;
    return p.id !== payment.id && p.reversal_reason === EDIT_REVERSAL_REASON && gap >= 0 && gap < 60_000;
  });
  return {
    no: emiReceiptNo(payment),
    replaces: corrected ? emiReceiptNo(corrected) : null,
    dealer: a.dealer,
    customer: a.customer,
    fileNo: a.fileNo,
    paidOn: longDay(payment.paid_on),
    mode: PAYMENT_MODE_LABELS[payment.mode as keyof typeof PAYMENT_MODE_LABELS] ?? payment.mode,
    reference: payment.reference,
    amount: Number(payment.amount),
    emis: allocsOf(payment).map((x) => ({ seq: x.seq, due: byId.get(x.installment_id)?.due ?? "", amount: Number(x.amount), left: Number(x.remaining_after ?? 0) })),
    emisPaid: rows.filter((r) => r.left <= 0).length,
    emisTotal: rows.length,
    pending: round2(rows.reduce((s, r) => s + r.left, 0)),
    next: next ? { seq: next.seq, due: next.due, amount: next.left } : null,
  };
}

/** The sample the "Test receipt" card and the template test send: a real-looking receipt, marked TEST. */
export function testEmiReceipt(dealer: EmiReceiptDealer = { name: "Sample dealer", address: null, phone: null, email: null }, now: Date = new Date()): EmiReceipt {
  const day = (plus: number) => longDay(new Date(now.getTime() + 5.5 * 3600_000 + plus * 86_400_000).toISOString());
  return {
    no: "TEST-RECEIPT", replaces: null, dealer, customer: "Sample Customer", fileNo: "OF-TEST", paidOn: day(0), mode: "UPI", reference: null, amount: 6000,
    emis: [{ seq: 3, due: day(0), amount: 4250, left: 0 }, { seq: 4, due: day(30), amount: 1750, left: 2500 }],
    emisPaid: 3, emisTotal: 12, pending: 36500, next: { seq: 4, due: day(30), amount: 2500 }, test: true,
  };
}

const ownerOf = (d: EmiReceiptDealer) => (d.owner?.trim() && d.owner.trim().toLowerCase() !== d.name.trim().toLowerCase() ? d.owner.trim() : null);

/** "EMI 3, due 15 Dec 2026"; a lump sum over many EMIs is one line. */
const emiText = (r: EmiReceipt): string => {
  const [first] = r.emis;
  if (!first) return "";
  if (r.emis.length === 1) return `EMI ${first.seq}, due ${first.due}`;
  return `EMI ${first.seq} to ${r.emis[r.emis.length - 1].seq}`;
};

export const emiReceiptSubject = (r: EmiReceipt): string => `${r.test ? "TEST: " : ""}EMI receipt from ${r.dealer.name}: ${money(r.amount)}`;

export function emiReceiptWhatsApp(r: EmiReceipt): string {
  const d = r.dealer;
  return [
    r.test ? "🧪 *TEST receipt. No payment was made.*\n" : null,
    `🧾 *EMI receipt from ${d.name}*`,
    "",
    `Hello ${r.customer}, we have received your EMI payment. Thank you.`,
    "",
    `Amount paid: *${money(r.amount)}*`,
    `Paid on: ${r.paidOn} (${r.mode})`,
    emiText(r) ? `For: ${emiText(r)}` : null,
    `Pending amount: *${r.pending > 0 ? money(r.pending) : "Nothing. All EMIs are paid."}*`,
    r.next ? `Next EMI: ${money(r.next.amount)}, due ${r.next.due}` : null,
    "",
    `Receipt no: ${r.no}`,
    r.replaces ? `This replaces receipt ${r.replaces}.` : null,
    "",
    `*${d.name}*`,
    d.address,
    d.phone ? `Phone: ${d.phone}` : null,
    d.email ? `Email: ${d.email}` : null,
  ]
    .filter((l): l is string => l !== null)
    .join("\n");
}

/** Same order as WA_TEMPLATES.of_emi_receipt.params. */
export const emiReceiptTemplateParams = (r: EmiReceipt): string[] => [r.test ? `${r.customer} (TEST, no payment made)` : r.customer, money(r.amount), r.paidOn, money(r.pending), r.dealer.name, r.no];

/** A daily plan can settle dozens of EMIs at once; beyond this they become one line. */
const MAX_EMI_ROWS = 12;

export function emiReceiptHtml(r: EmiReceipt): string {
  const d = r.dealer;
  const grey = "color:#64748b";
  const cell = "padding:8px 12px;border-top:1px solid #e2e8f0";
  const head = "padding:8px 12px;background:#f1f5f9;color:#475569;font-weight:700;text-align:left";
  const right = ";text-align:right;white-space:nowrap";
  const facts = ([
    ["Receipt no.", r.no],
    ["Replaces receipt", r.replaces],
    ["Received from", r.customer],
    ["File no.", r.fileNo],
    ["Paid on", r.paidOn],
    ["Paid by", r.mode],
    ["Reference", r.reference],
  ] as Array<[string, string | null]>)
    .filter((x): x is [string, string] => !!x[1])
    .map(([k, v]) => `<tr><td style="padding:7px 16px 7px 0;${grey};border-bottom:1px solid #f1f5f9;white-space:nowrap;vertical-align:top">${esc(k)}</td><td style="padding:7px 0;border-bottom:1px solid #f1f5f9${k === "Received from" ? ";font-weight:700;font-size:15px" : ""}">${esc(v)}</td></tr>`)
    .join("");
  const line = (what: string, due: string, amount: number, state: string) => `<tr><td style="${cell}">${esc(what)}</td><td style="${cell}">${esc(due)}</td><td style="${cell}">${esc(state)}</td><td style="${cell}${right}">${esc(money(amount))}</td></tr>`;
  const last = r.emis[r.emis.length - 1];
  const emis =
    r.emis.length > MAX_EMI_ROWS
      ? line(`EMI ${r.emis[0].seq} to ${last.seq}`, `${r.emis[0].due} to ${last.due}`, r.amount, last.left > 0 ? `${money(last.left)} left on EMI ${last.seq}` : "Paid")
      : r.emis.map((e) => line(`EMI ${e.seq}`, e.due, e.amount, e.left > 0 ? `Part paid, ${money(e.left)} left` : "Paid")).join("");
  const contact = [d.address ? esc(d.address) : null, [d.phone ? `Phone: <b style="color:#111827">${esc(d.phone)}</b>` : null, d.email ? `Email: ${esc(d.email)}` : null].filter(Boolean).join(" &nbsp; ") || null].filter(Boolean).join("<br>");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(r.no)}</title></head><body style="font-family:Arial,Helvetica,sans-serif;color:#111827;font-size:13px;line-height:1.45;margin:0">
<div style="max-width:700px;margin:0 auto;padding:16px">
<div style="border-bottom:3px solid #0f766e;padding-bottom:12px"><b style="font-size:22px">${esc(d.name)}</b>${ownerOf(d) ? `<div>${esc(ownerOf(d) as string)}</div>` : ""}<div style="${grey};margin-top:4px;max-width:480px">${contact}</div></div>
<div style="margin-top:14px"><b style="font-size:17px;color:#0f766e;letter-spacing:.5px">${r.test ? "TEST RECEIPT" : "EMI PAYMENT RECEIPT"}</b><div style="${grey}">${r.test ? "This is a test. No payment was made." : "We have received your payment. Thank you."}</div></div>
<table style="border-collapse:collapse;width:100%;margin-top:10px">${facts}</table>
<table style="border-collapse:collapse;width:100%;margin-top:18px;border:1px solid #e2e8f0">
<tr><td style="${head}">EMI</td><td style="${head}">EMI date</td><td style="${head}">Status</td><td style="${head}${right}">Paid now</td></tr>
${emis}
<tr style="font-weight:700;background:#0f766e;color:#ffffff"><td colspan="3" style="padding:9px 12px">Amount paid</td><td style="padding:9px 12px${right}">${esc(money(r.amount))}</td></tr>
</table>
<p style="margin:8px 0 0"><span style="${grey}">In words:</span> ${esc(amountInWords(r.amount))}</p>
<table style="border-collapse:collapse;width:100%;margin-top:18px;border:1px solid #e2e8f0">
<tr><td style="padding:10px 12px;font-weight:700">Pending amount</td><td style="padding:10px 12px;font-weight:700;font-size:16px${right}">${esc(money(r.pending))}</td></tr>
<tr><td style="${cell}">EMIs fully paid</td><td style="${cell}${right}">${r.emisPaid} of ${r.emisTotal}</td></tr>
<tr><td style="${cell}">Next EMI</td><td style="${cell}${right}">${r.next ? esc(`${money(r.next.amount)}, due ${r.next.due}`) : "None. All EMIs are paid."}</td></tr>
</table>
<p style="${grey};font-size:12px;margin-top:22px;border-top:1px solid #e2e8f0;padding-top:10px">Issued by ${esc(d.name)}. This receipt is computer generated and needs no signature.${d.phone ? ` Questions: call ${esc(d.phone)}.` : ""}</p>
</div></body></html>`;
}
