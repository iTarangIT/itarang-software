/**
 * Other/Self Finance — what a dealer payment receipt says (E-414). PURE.
 *
 * Two kinds of ledger line are a payment by the dealer:
 *   topup   money received by iTarang (wallet recharge)
 *   charge  a file payment taken from the wallet: one-time or step by step
 * A credit by iTarang, a refund or a reversal is not a payment: no receipt.
 */
import { chargeLabel } from "./payment-structure";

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
  gstin: string | null;
  fileNo: string | null;
  customer: string | null;
}

export interface Receipt extends ReceiptContext {
  no: string;
  received: boolean;
  title: string;
  purpose: string;
  description: string;
  amount: number;
  balance: number;
  paymentRef: string | null;
  at: string;
}

export const isPaymentLine = (kind: string) => kind === "topup" || kind === "charge";

/** Paise are shown only when there are some. */
export const money = (v: number) => "₹" + v.toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 });

/** Same ledger line, same number, however often it is built. */
export function receiptNo(line: Pick<ReceiptLine, "id" | "created_at">): string {
  const day = new Date(line.created_at.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
  return `OFR-${day}-${line.id.replace(/-/g, "").slice(0, 10).toUpperCase()}`;
}

export function buildReceipt(line: ReceiptLine, ctx: ReceiptContext): Receipt {
  const received = line.kind === "topup";
  return {
    ...ctx,
    no: receiptNo(line),
    received,
    title: received ? "Payment received" : "Payment receipt",
    purpose: received ? "Wallet recharge" : (chargeLabel(line) ?? "File charge"),
    description: line.description,
    amount: Math.abs(Number(line.amount)),
    balance: Number(line.balance_after),
    paymentRef: received ? line.provider_event_id : null,
    at: line.created_at.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }),
  };
}

const rowsOf = (r: Receipt): Array<[string, string]> =>
  ([
    ["Receipt no.", r.no],
    ["Date", r.at],
    ["Dealer", `${r.dealerName} (${r.dealerCode})`],
    ["GSTIN", r.gstin],
    ["Paid for", r.purpose],
    ["File", r.fileNo],
    ["Customer", r.customer],
    ["Details", r.description],
    ["Paid by", r.received ? "Online payment" : "iTarang wallet"],
    ["Payment ID", r.paymentRef],
    ["Wallet balance after", money(r.balance)],
  ] as Array<[string, string | null]>).filter((x): x is [string, string] => !!x[1]);

export function receiptWhatsApp(r: Receipt): string {
  const lead = r.received
    ? `✅ *Payment received: ${money(r.amount)}*\n\nThank you, ${r.dealerName}. The money is in your iTarang wallet.`
    : `🧾 *Payment receipt: ${money(r.amount)}*\n\n${r.purpose}${r.fileNo ? `\nFile: ${r.fileNo}` : ""}${r.customer ? `\nCustomer: ${r.customer}` : ""}`;
  return `${lead}\n\nReceipt no: ${r.no}\nDate: ${r.at}\nWallet balance: *${money(r.balance)}*`;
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

/** Self-contained; used as both the email body and the PDF. */
export function receiptHtml(r: Receipt): string {
  const rows = rowsOf(r)
    .map(([k, v]) => `<tr><td style="padding:8px 16px 8px 0;color:#64748b;border-bottom:1px solid #f1f5f9;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:8px 0;border-bottom:1px solid #f1f5f9">${esc(v)}</td></tr>`)
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(r.no)}</title></head><body style="font-family:Arial,Helvetica,sans-serif;color:#111827;font-size:14px;margin:0">
<div style="max-width:640px;padding:16px">
<div style="border-bottom:3px solid #0047AB;padding-bottom:10px"><b style="font-size:20px;color:#0047AB">iTarang</b><div style="color:#64748b">Other/Self Finance · ${esc(r.title)}</div></div>
<p style="font-size:28px;font-weight:700;margin:20px 0 4px">${esc(money(r.amount))}</p>
<p style="margin:0 0 16px;color:#047857;font-weight:700">${r.received ? "Received. Thank you." : "Paid from your iTarang wallet"}</p>
<table style="border-collapse:collapse;width:100%">${rows}</table>
<p style="color:#64748b;font-size:12px;margin-top:20px">This is a payment receipt, not a tax invoice. GST is shown on your monthly statement. Questions: it@itarang.com.</p>
</div></body></html>`;
}
