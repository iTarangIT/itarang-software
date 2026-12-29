/**
 * Other/Self Finance — what a dealer payment receipt says (E-414). PURE.
 *
 * Two kinds of ledger line are a payment by the dealer:
 *   topup   money received by iTarang (wallet recharge)
 *   charge  a file payment taken from the wallet: one-time or step by step
 * A credit by iTarang, a refund or a reversal is not a payment: no receipt.
 */
import { ITARANG_COMPANY } from "@/lib/brand/company";
import { ITARANG_LOGO_PNG_BASE64 } from "@/lib/brand/itarang-logo";
import { amountInWords } from "@/lib/leads/quote-pdf/amount-in-words";
import { chargeLabel } from "./payment-structure";
import { splitGst } from "./statement-rules";

export interface ReceiptLine {
  id: string;
  kind: string;
  charge_type: string | null;
  reason: string | null;
  description: string;
  amount: string | number;
  balance_after: string | number;
  provider_event_id: string | null;
  created_at: Date;
}

export interface ReceiptContext {
  dealerCode: string;
  dealerName: string;
  /** The owner, when that is not simply the business name again. */
  ownerName?: string | null;
  gstin: string | null;
  fileNo: string | null;
  customer: string | null;
  /** GST % included in the amount. */
  gstPct: number;
}

export interface Receipt extends ReceiptContext {
  no: string;
  received: boolean;
  title: string;
  purpose: string;
  description: string;
  /** What was paid = taxable + gst. */
  amount: number;
  taxable: number;
  gst: number;
  balance: number;
  paymentRef: string | null;
  at: string;
  /** A sample from the configuration page: every channel says no payment was made. */
  test?: boolean;
}

export const isPaymentLine = (kind: string) => kind === "topup" || kind === "charge";

/** Paise are shown only when there are some. */
export const money = (v: number) => "₹" + v.toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 });

const rupees2 = (v: number) => "₹" + v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Same ledger line, same number, however often it is built. */
export function receiptNo(line: Pick<ReceiptLine, "id" | "created_at">): string {
  const day = new Date(line.created_at.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
  return `OFR-${day}-${line.id.replace(/-/g, "").slice(0, 10).toUpperCase()}`;
}

export function buildReceipt(line: ReceiptLine, ctx: ReceiptContext): Receipt {
  const received = line.kind === "topup";
  const amount = Math.abs(Number(line.amount));
  const { taxable, gst } = splitGst(amount, ctx.gstPct);
  return {
    ...ctx,
    no: receiptNo(line),
    received,
    title: received ? "Payment received" : "Payment receipt",
    purpose: received ? "Wallet recharge" : (chargeLabel(line) ?? "File charge"),
    description: line.description,
    amount,
    taxable,
    gst,
    balance: Number(line.balance_after),
    paymentRef: received ? line.provider_event_id : null,
    at: line.created_at.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }),
  };
}

/** The sample the "Test receipt" card sends. */
export function testReceipt(ctx: Pick<ReceiptContext, "dealerCode" | "dealerName" | "ownerName" | "gstin" | "gstPct">, now: Date = new Date()): Receipt {
  const r = buildReceipt(
    { id: "test", kind: "topup", charge_type: null, reason: null, description: "Sample only. No payment was made.", amount: 1, balance_after: 0, provider_event_id: null, created_at: now },
    { ...ctx, fileNo: null, customer: null },
  );
  return { ...r, no: r.no.replace("OFR-", "TEST-"), title: "TEST receipt", purpose: "TEST, no payment made", test: true };
}

const ownerOf = (r: Receipt): string | null => {
  const o = r.ownerName?.trim();
  return o && o.toLowerCase() !== r.dealerName.trim().toLowerCase() ? o : null;
};
/** "Sample Motors (Ram Kumar)" */
const receivedFrom = (r: Receipt): string => (ownerOf(r) ? `${r.dealerName} (${ownerOf(r)})` : r.dealerName);

const rowsOf = (r: Receipt): Array<[string, string]> =>
  ([
    ["Receipt no.", r.no],
    ["Date", r.at],
    ["Dealer code", r.dealerCode],
    ["Dealer GSTIN", r.gstin],
    ["Paid for", r.purpose],
    ["File", r.fileNo],
    ["Customer", r.customer],
    ["Details", r.description],
    ["Paid by", r.test ? null : r.received ? "Online payment" : "iTarang wallet"],
    ["Payment ID", r.paymentRef],
  ] as Array<[string, string | null]>).filter((x): x is [string, string] => !!x[1]);

export function receiptWhatsApp(r: Receipt): string {
  if (r.test) return `🧪 *TEST receipt: ${money(r.amount)}*\n\nThis is a test from iTarang. No payment was made and your wallet has not changed.\n\nReceived from: *${receivedFrom(r)}*\nReceipt no: ${r.no}\nDate: ${r.at}`;
  const lead = r.received
    ? `✅ *Payment received: ${money(r.amount)}*\n\nThank you, ${r.dealerName}. The money is in your iTarang wallet.`
    : `🧾 *Payment receipt: ${money(r.amount)}*\n\n${r.purpose}${r.fileNo ? `\nFile: ${r.fileNo}` : ""}${r.customer ? `\nCustomer: ${r.customer}` : ""}`;
  return `${lead}${r.gst > 0 ? `\nIncludes GST ${r.gstPct}%: ${money(r.gst)}` : ""}\n\nReceived from: *${receivedFrom(r)}*\nReceipt no: ${r.no}\nDate: ${r.at}\nWallet balance: *${money(r.balance)}*`;
}

/** Same order as WA_TEMPLATES.of_payment_receipt.params. */
export const receiptTemplateParams = (r: Receipt): string[] => [money(r.amount), r.fileNo ? `${r.purpose} (${r.fileNo})` : r.purpose, r.no, money(r.balance)];

/** Variables of the MSG91 Flow. DLT caps a variable at 30 characters; "Rs" because ₹ is not GSM text. */
export const receiptSmsVars = (r: Receipt): Record<string, string> => ({
  amount: money(r.amount).replace("₹", ""),
  purpose: r.purpose.replace(/ · /g, " ").slice(0, 30),
  receipt: r.no,
  balance: money(r.balance).replace("₹", ""),
});

export const receiptSubject = (r: Receipt) => `${r.title}: ${money(r.amount)} · ${r.purpose} · ${r.no}`;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

const LOGO_URL = "https://crm.itarang.com/itarang-logo.png";
const LOGO_INLINE = `data:image/png;base64,${ITARANG_LOGO_PNG_BASE64}`;

/**
 * One layout for the email body and the PDF (tables and inline styles, for mail
 * apps). The PDF carries the logo inside it; mail apps block inlined images, so
 * the email links to it.
 */
export function receiptHtml(r: Receipt, target: "email" | "pdf" = "pdf"): string {
  const c = ITARANG_COMPANY;
  const muted = "color:#64748b;font-size:12px";
  const rows = rowsOf(r)
    .map(([k, v]) => `<tr><td style="padding:7px 16px 7px 0;color:#64748b;border-bottom:1px solid #f1f5f9;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:7px 0;border-bottom:1px solid #f1f5f9">${esc(v)}</td></tr>`)
    .join("");
  const sum = (label: string, v: number, strong = false) =>
    `<tr><td style="padding:9px 12px;${strong ? "font-weight:700;background:#0047AB;color:#ffffff" : "border-top:1px solid #e2e8f0"}">${esc(label)}</td><td style="padding:9px 12px;text-align:right;white-space:nowrap;${strong ? "font-weight:700;background:#0047AB;color:#ffffff" : "border-top:1px solid #e2e8f0"}">${esc(rupees2(v))}</td></tr>`;
  const status = r.test ? "This is a test. No payment was made." : r.received ? "Payment received. Thank you." : "Paid from your iTarang wallet. GST is included, nothing extra is due.";
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(r.no)}</title></head><body style="font-family:Arial,Helvetica,sans-serif;color:#111827;font-size:13px;line-height:1.4;margin:0">
<div style="max-width:700px;margin:0 auto;padding:16px">
<table style="border-collapse:collapse;width:100%"><tr>
<td style="vertical-align:top;padding-bottom:14px"><img src="${target === "pdf" ? LOGO_INLINE : LOGO_URL}" alt="iTarang" width="150" style="display:block;width:150px;height:auto"></td>
<td style="vertical-align:top;text-align:right;padding-bottom:14px"><b style="font-size:15px">${esc(c.name)}</b><div style="${muted}">${c.address.map(esc).join("<br>")}<br>GSTIN: <b style="color:#111827">${esc(c.gstin)}</b><br>${esc(c.email)}</div></td>
</tr></table>
<div style="border-top:3px solid #0047AB;padding-top:14px"><b style="font-size:18px;color:#0047AB;letter-spacing:.5px">${r.test ? "TEST RECEIPT" : "PAYMENT RECEIPT"}</b><div style="margin-top:2px;color:${r.test ? "#b45309" : "#047857"};font-weight:700">${status}</div>
<div style="margin-top:12px;color:#64748b">Received from</div><div style="font-size:17px;font-weight:700">${esc(receivedFrom(r))}</div></div>
<table style="border-collapse:collapse;width:100%;margin-top:12px">${rows}</table>
<table style="border-collapse:collapse;width:100%;margin-top:18px;border:1px solid #e2e8f0">
<tr><td style="padding:9px 12px;background:#f8fafc;color:#475569;font-weight:700">Particulars</td><td style="padding:9px 12px;background:#f8fafc;color:#475569;font-weight:700;text-align:right">Amount</td></tr>
${r.gst > 0 ? sum(`${r.purpose} (value without GST)`, r.taxable) + sum(`GST @ ${r.gstPct}%`, r.gst) : sum(r.purpose, r.amount)}
${sum(r.test ? "Sample amount" : r.received ? "Amount paid" : "Amount paid from wallet", r.amount, true)}
</table>
<p style="margin:10px 0 0"><span style="color:#64748b">Amount in words:</span> ${esc(amountInWords(r.amount))}</p>
${r.test ? "" : `<p style="margin:4px 0 0"><span style="color:#64748b">Wallet balance after this payment:</span> <b>${esc(rupees2(r.balance))}</b></p>`}
<p style="${muted};margin-top:22px;border-top:1px solid #e2e8f0;padding-top:10px">${r.test ? "Sample receipt sent by iTarang to check delivery." : "This is a payment receipt, not a tax invoice. It is computer generated and needs no signature."} Questions: ${esc(c.email)}</p>
</div></body></html>`;
}
