/**
 * Other/Self Finance — a receipt to the dealer for every payment (E-414):
 * email with the PDF, WhatsApp and SMS.
 *
 * wallet.ts calls queueReceipt() for each payment line it writes. The line is
 * often written inside a caller's transaction, so the send waits until another
 * connection can see it: a charge that rolled back never gets a receipt.
 * runReceipts() (maintenance cron) picks up whatever a restart or a provider
 * failure left behind. Best-effort: a receipt never affects the payment.
 */
import { and, asc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { dealerWalletLedger, dealers, leads, otherFinancePlans, otherFinanceReceipts, users } from "@/lib/db/schema";
import { isMissingTable } from "./errors";
import { buildReceipt, isPaymentLine, receiptHtml, receiptNo, receiptSmsVars, receiptSubject, receiptTemplateParams, receiptWhatsApp, type Receipt } from "./receipt-rules";
import { waEventOn, waTemplateFor } from "./wa-config";

type LedgerRow = typeof dealerWalletLedger.$inferSelect;
type ReceiptRow = typeof otherFinanceReceipts.$inferSelect;
export type Outcome = { status: "sent" | "skipped" | "failed"; error: string | null; messageId?: string | null; viaTemplate?: boolean };

const MAX_ATTEMPTS = 3;
const VISIBLE_AFTER_MS = [1_500, 5_000, 20_000, 60_000];
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 500);

/** Send the receipt for this ledger line once its transaction has committed. */
export function queueReceipt(ledgerId: string, attempt = 0): void {
  const timer = setTimeout(async () => {
    try {
      const [line] = await db.select().from(dealerWalletLedger).where(eq(dealerWalletLedger.id, ledgerId)).limit(1);
      if (line) await sendReceipt(line);
      else if (attempt + 1 < VISIBLE_AFTER_MS.length) queueReceipt(ledgerId, attempt + 1);
    } catch (err) {
      console.warn(`[other-finance/receipts] ${ledgerId}:`, isMissingTable(err) ? "E-414 is not applied here, no receipt sent" : errText(err));
    }
  }, VISIBLE_AFTER_MS[attempt]);
  timer.unref?.();
}

/** Claim the line (unique ledger_id), then send. A second call for the same line does nothing. */
async function sendReceipt(line: LedgerRow): Promise<boolean> {
  if (!isPaymentLine(line.kind)) return false;
  const [row] = await db
    .insert(otherFinanceReceipts)
    .values({ receipt_no: receiptNo(line), ledger_id: line.id, dealer_code: line.dealer_code })
    .onConflictDoNothing({ target: otherFinanceReceipts.ledger_id })
    .returning();
  if (!row) return false;
  await deliver(row, line);
  return true;
}

export async function dealerContact(code: string) {
  const [[d], [u]] = await Promise.all([
    db.select({ company: dealers.company_name, owner: dealers.owner_name, gst: dealers.gst_number, phone: dealers.owner_phone, email: dealers.owner_email }).from(dealers).where(eq(dealers.dealer_id, code)).limit(1),
    db.select({ name: users.name, phone: users.phone, email: users.email }).from(users).where(and(eq(users.dealer_id, code), eq(users.is_active, true))).orderBy(asc(users.created_at)).limit(1),
  ]);
  return {
    name: (d?.company || d?.owner || u?.name || code).trim(),
    owner: d?.owner || u?.name || null,
    gstin: d?.gst || null,
    phone: d?.phone || u?.phone || null,
    email: d?.email || u?.email || null,
  };
}

async function fileBits(line: LedgerRow) {
  if (!line.plan_id) return { fileNo: null, customer: null };
  const [p] = await db
    .select({ file_no: otherFinancePlans.file_no, full_name: leads.full_name, owner_name: leads.owner_name })
    .from(otherFinancePlans)
    .leftJoin(leads, eq(leads.id, otherFinancePlans.lead_id))
    .where(eq(otherFinancePlans.id, line.plan_id))
    .limit(1);
  return { fileNo: p?.file_no ?? null, customer: p?.full_name || p?.owner_name || null };
}

/** Null when it cannot be made, after a second try. */
export async function receiptPdf(r: Receipt): Promise<Buffer | null> {
  for (let i = 0; i < 2; i++) {
    try {
      const { renderPdfFromHtml } = await import("@/lib/pdf/render-html");
      return await renderPdfFromHtml(receiptHtml(r, "pdf"));
    } catch (err) {
      console.warn(`[other-finance/receipts] PDF for ${r.no} failed:`, errText(err));
    }
  }
  return null;
}

/** GST % inside every Other Finance price. */
export async function receiptGstPct(): Promise<number> {
  const { getOtherFinancePrices } = await import("./settings");
  return (await getOtherFinancePrices()).gst_pct;
}

/** Send every channel that has not gone out yet and store each outcome as it lands. */
async function deliver(row: ReceiptRow, line: LedgerRow): Promise<void> {
  const [contact, file, gstPct] = await Promise.all([dealerContact(line.dealer_code), fileBits(line), receiptGstPct()]);
  const receipt = buildReceipt(line, { dealerCode: line.dealer_code, dealerName: contact.name, ownerName: contact.owner, gstin: contact.gstin, gstPct, ...file });
  const due = (status: string) => status === "pending" || status === "failed";

  const pdf = due(row.email_status) || due(row.whatsapp_status) ? await receiptPdf(receipt) : null;
  // A receipt goes with its PDF: without one, wait for the cron. Only the last try goes without.
  const waitForPdf = !pdf && row.attempts < MAX_ATTEMPTS - 1;
  const withPdf = (send: () => Promise<Outcome>) => async (): Promise<Outcome> => (waitForPdf ? { status: "failed", error: "the PDF could not be made, will be tried again" } : await send());

  const run = async (channel: "email" | "whatsapp" | "sms", send: () => Promise<Outcome>) => {
    if (!due(row[`${channel}_status`])) return;
    const o = await send().catch((err): Outcome => ({ status: "failed", error: errText(err) }));
    await db
      .update(otherFinanceReceipts)
      .set({ [`${channel}_status`]: o.status, [`${channel}_error`]: o.error, updated_at: new Date() })
      .where(eq(otherFinanceReceipts.id, row.id));
  };
  await Promise.all([
    run("email", withPdf(() => emailReceipt(receipt, contact.email, pdf))),
    run("whatsapp", withPdf(() => whatsAppReceipt(receipt, pdf))),
    run("sms", () => smsReceipt(receipt, contact.phone)),
  ]);
}

export async function emailReceipt(r: Receipt, to: string | null, pdf: Buffer | null): Promise<Outcome> {
  if (!to) return { status: "skipped", error: "no email on the dealer" };
  const { suppressJobSend } = await import("@/lib/runtime/liveSite");
  if (suppressJobSend("email")) return { status: "skipped", error: "not the live site" };
  const { sendEmail } = await import("@/lib/email/mailer");
  const res = await sendEmail({
    from: process.env.MAIL_FROM || process.env.SMTP_USER,
    to,
    subject: receiptSubject(r),
    html: receiptHtml(r, "email"),
    attachments: pdf ? [{ filename: `${r.no}.pdf`, content: pdf, contentType: "application/pdf" }] : undefined,
  });
  return res.rejected?.length ? { status: "failed", error: "refused by the mail server" } : { status: "sent", error: null };
}

async function whatsAppReceipt(r: Receipt, pdf: Buffer | null): Promise<Outcome> {
  const { getDealerConfig } = await import("./settings");
  const cfg = await getDealerConfig(r.dealerCode);
  if (!waEventOn(cfg, "payment_receipt")) return { status: "skipped", error: "switched off for this dealer" };
  const { resolveDealerChat } = await import("@/lib/whatsapp/lead-push");
  return await sendReceiptWhatsApp(r, await resolveDealerChat(r.dealerCode), cfg, pdf);
}

type Chat = Awaited<ReturnType<typeof import("@/lib/whatsapp/lead-push").resolveDealerChat>>;

/**
 * Inside the dealer's 24-hour window: the PDF with the message as its caption, so
 * neither arrives without the other. Outside it only a template is delivered. Not parked: a chat holds one parked prompt, and a
 * receipt must not push out a question the dealer still has to answer.
 */
export async function sendReceiptWhatsApp(r: Receipt, chat: Chat, cfg: Parameters<typeof waTemplateFor>[0], pdf: Buffer | null): Promise<Outcome> {
  const { suppressJobSend } = await import("@/lib/runtime/liveSite");
  if (suppressJobSend("whatsapp")) return { status: "skipped", error: "not the live site" };
  const [{ getAdapter }, { logOutbound }, { resolveTemplate }, { inServiceWindow, oneLine }] = await Promise.all([
    import("@/lib/whatsapp"),
    import("@/lib/whatsapp/notifications"),
    import("@/lib/whatsapp/templates"),
    import("@/lib/whatsapp/window"),
  ]);
  if (!chat?.waPhone) return { status: "skipped", error: "no WhatsApp number on the dealer" };
  const adapter = getAdapter();
  const sessionId = chat.session?.id ?? null;

  if (chat.session && inServiceWindow(chat.session)) {
    const body = receiptWhatsApp(r);
    let pdfError = "it could not be made";
    if (pdf) {
      const doc = await adapter.sendDocumentBytes(chat.waPhone, pdf, "application/pdf", `${r.no}.pdf`, body);
      await logOutbound(sessionId, doc, { messageType: "document", textBody: body });
      if (doc.ok) return { status: "sent", error: null, messageId: doc.providerMessageId };
      pdfError = doc.error ?? "unknown";
    }
    const res = await adapter.sendText(chat.waPhone, body);
    await logOutbound(sessionId, res, { messageType: "text", textBody: body });
    if (!res.ok) return { status: "failed", error: res.error ?? "not delivered" };
    return { status: "sent", error: `PDF not attached: ${pdfError}`, messageId: res.providerMessageId };
  }

  const key = waTemplateFor(cfg, "payment_receipt", (k) => !!resolveTemplate(k));
  const tpl = resolveTemplate(key);
  if (!tpl) return { status: "skipped", error: "24-hour window closed and no approved template" };
  const params = (key === "of_payment_receipt" ? receiptTemplateParams(r) : [r.customer ?? r.dealerName, r.no, `${r.title.toLowerCase()} ${money(r)}`]).map((p) => oneLine(p));
  // Our own template has a Document header that carries the PDF. If Meta refuses
  // it (registered without that header), the text still goes.
  let res = key === "of_payment_receipt" && pdf ? await adapter.sendTemplateWithImageHeader(chat.waPhone, tpl.name, tpl.lang, params, { bytes: pdf, mimeType: "application/pdf", filename: `${r.no}.pdf` }) : null;
  const carriedPdf = !!res?.ok;
  if (!res?.ok) res = await adapter.sendTemplate(chat.waPhone, tpl.name, tpl.lang, params);
  await logOutbound(sessionId, res, { messageType: "template", textBody: params.join(" | "), templateName: tpl.name });
  return res.ok ? { status: "sent", error: carriedPdf ? null : "sent without the PDF: this template cannot carry it", messageId: res.providerMessageId, viaTemplate: true } : { status: "failed", error: res.error ?? "not delivered" };
}

const money = (r: Receipt) => receiptTemplateParams(r)[0];

/** Needs a DLT-approved text; its MSG91 Flow id goes in OTHER_FINANCE_RECEIPT_SMS_FLOW_ID. */
async function smsReceipt(r: Receipt, phone: string | null): Promise<Outcome> {
  const flow = process.env.OTHER_FINANCE_RECEIPT_SMS_FLOW_ID?.trim();
  if (!flow) return { status: "skipped", error: "no DLT flow id (OTHER_FINANCE_RECEIPT_SMS_FLOW_ID)" };
  if (!phone) return { status: "skipped", error: "no phone on the dealer" };
  const { sendMsg91Flow } = await import("@/lib/msg91");
  const res = await sendMsg91Flow({ mobile_number: phone, template_id: flow, variables: receiptSmsVars(r) });
  return { status: res.success ? "sent" : res.skipped ? "skipped" : "failed", error: res.success ? null : (res.error ?? "not delivered") };
}

/**
 * Cron. Two hours back only, so turning this on never sends receipts for old
 * payments; then failed or interrupted channels, up to MAX_ATTEMPTS in all.
 */
export async function runReceipts(now: Date = new Date()): Promise<{ sent: number; retried: number }> {
  const missed = await db
    .select({ line: dealerWalletLedger })
    .from(dealerWalletLedger)
    .leftJoin(otherFinanceReceipts, eq(otherFinanceReceipts.ledger_id, dealerWalletLedger.id))
    .where(
      and(
        inArray(dealerWalletLedger.kind, ["topup", "charge"]),
        gte(dealerWalletLedger.created_at, new Date(now.getTime() - 2 * 3600_000)),
        lt(dealerWalletLedger.created_at, new Date(now.getTime() - 2 * 60_000)),
        isNull(otherFinanceReceipts.id),
      ),
    )
    .limit(50);
  let sent = 0;
  for (const { line } of missed) if (await sendReceipt(line)) sent++;

  const open = ["pending", "failed"];
  const stale = await db
    .select({ row: otherFinanceReceipts, line: dealerWalletLedger })
    .from(otherFinanceReceipts)
    .innerJoin(dealerWalletLedger, eq(dealerWalletLedger.id, otherFinanceReceipts.ledger_id))
    .where(
      and(
        or(inArray(otherFinanceReceipts.email_status, open), inArray(otherFinanceReceipts.whatsapp_status, open), inArray(otherFinanceReceipts.sms_status, open)),
        lt(otherFinanceReceipts.attempts, MAX_ATTEMPTS),
        lt(otherFinanceReceipts.updated_at, new Date(now.getTime() - 10 * 60_000)),
      ),
    )
    .limit(50);
  let retried = 0;
  for (const { row, line } of stale) {
    const claimed = await db
      .update(otherFinanceReceipts)
      .set({ attempts: sql`${otherFinanceReceipts.attempts} + 1`, updated_at: new Date() })
      .where(and(eq(otherFinanceReceipts.id, row.id), eq(otherFinanceReceipts.attempts, row.attempts)))
      .returning({ id: otherFinanceReceipts.id });
    if (!claimed.length) continue;
    await deliver(row, line);
    retried++;
  }
  return { sent, retried };
}
