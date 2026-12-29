/**
 * Other/Self Finance — sends the customer a receipt from the dealer for each EMI
 * payment (WhatsApp, with the PDF), and makes the same PDF for the dealer.
 *
 * recordPayment() calls sendEmiReceipt() after its transaction has committed.
 * Each send is one row in other_finance_customer_messages (kind emi_receipt);
 * its unique key is what stops a second one. Best-effort: a receipt never
 * affects the payment. The dealer can send it again from the Payments tab.
 */
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { dealerOnboardingApplications, dealers, otherFinanceCustomerMessages, otherFinanceInstallments, otherFinancePayments } from "@/lib/db/schema";
import { extractAddress, resolveDealerAddress } from "@/lib/onboarding/dealer-address";
import { customerPhone, finishCustomerMessage, logCustomerMessage, type CustomerChannelResult } from "./customer-messages";
import { conflict, isMissingTable, notFound } from "./errors";
import { buildEmiReceipt, emiReceiptHtml, emiReceiptTemplateParams, emiReceiptWhatsApp, type EmiReceipt, type EmiReceiptDealer } from "./emi-receipt-rules";
import type { PlanRow } from "./files";
import { dealerContact } from "./receipts";
import { getDealerConfig } from "./settings";
import { waEventOn, waTemplateFor } from "./wa-config";

export const EMI_RECEIPT_KIND = "emi_receipt";
export interface EmiReceiptOutcome { status: CustomerChannelResult; error: string | null; providerId: string | null }

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 500);
const isUuid = (v: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);

/** The dealer's registered address, else the one on their onboarding application. */
async function dealerAddress(code: string): Promise<string | null> {
  const [d] = await db.select({ address: dealers.registered_address, app: dealers.application_id }).from(dealers).where(eq(dealers.dealer_id, code)).limit(1);
  const own = extractAddress(d?.address);
  if (own) return own;
  if (!d?.app || !isUuid(d.app)) return null;
  const [a] = await db
    .select({ business: dealerOnboardingApplications.business_address, registered: dealerOnboardingApplications.registered_address, raw: dealerOnboardingApplications.provider_raw_response })
    .from(dealerOnboardingApplications)
    .where(eq(dealerOnboardingApplications.id, d.app))
    .limit(1);
  const gst = (a?.raw as { submissionSnapshot?: { gstAddresses?: unknown } } | null)?.submissionSnapshot?.gstAddresses;
  return resolveDealerAddress(a?.business, gst) || extractAddress(a?.registered) || null;
}

/** Who the receipt is from: the dealer's name, address and contact. */
export async function receiptDealer(code: string): Promise<EmiReceiptDealer> {
  const [contact, address] = await Promise.all([dealerContact(code), dealerAddress(code)]);
  return { name: contact.name, owner: contact.owner, address, phone: contact.phone, email: contact.email };
}

/** The receipt of one live EMI payment on this file. */
export async function emiReceiptFor(plan: PlanRow, paymentId: string): Promise<EmiReceipt> {
  const [payments, installments, dealer, { name }] = await Promise.all([
    db.select().from(otherFinancePayments).where(eq(otherFinancePayments.plan_id, plan.id)),
    db.select().from(otherFinanceInstallments).where(eq(otherFinanceInstallments.plan_id, plan.id)).orderBy(asc(otherFinanceInstallments.seq)),
    receiptDealer(plan.dealer_code),
    customerPhone(plan.lead_id),
  ]);
  const payment = payments.find((p) => p.id === paymentId);
  if (!payment || payment.kind !== "emi") throw notFound("EMI payment");
  if (payment.reversed_at) throw conflict("This payment was reversed. It has no receipt.");
  return buildEmiReceipt({ payment, payments, installments, customer: name, fileNo: plan.file_no, dealer });
}

/** Null when it cannot be made, after a second try. */
export async function emiReceiptPdf(r: EmiReceipt): Promise<Buffer | null> {
  for (let i = 0; i < 2; i++) {
    try {
      const { renderPdfFromHtml } = await import("@/lib/pdf/render-html");
      return await renderPdfFromHtml(emiReceiptHtml(r));
    } catch (err) {
      console.warn(`[other-finance/emi-receipts] PDF for ${r.no} failed:`, errText(err));
    }
  }
  return null;
}

/**
 * Send the receipt to the customer. Automatic sends go once per payment and
 * respect the dealer's switch; `resend` (the dealer pressed the button) goes at
 * most once a minute. Null = nothing to do, or it already went.
 */
export async function sendEmiReceipt(plan: PlanRow, paymentId: string, opts: { resend?: boolean } = {}): Promise<EmiReceiptOutcome | null> {
  const cfg = await getDealerConfig(plan.dealer_code);
  if (!opts.resend && !waEventOn(cfg, "emi_receipt")) return null;
  const receipt = await emiReceiptFor(plan, paymentId);
  const { phone } = await customerPhone(plan.lead_id);
  const key = `pay:${paymentId}|${EMI_RECEIPT_KIND}|whatsapp${opts.resend ? `|${new Date().toISOString().slice(0, 16)}` : ""}`;
  const claimed = await logCustomerMessage({ plan, kind: EMI_RECEIPT_KIND, channel: "whatsapp", dedupeKey: key, phone, body: emiReceiptWhatsApp(receipt), status: "skipped", error: "sending" });
  if (!claimed) return null;
  const outcome = await deliver(plan, receipt, cfg).catch((err): EmiReceiptOutcome => ({ status: "failed", error: errText(err), providerId: null }));
  await finishCustomerMessage(key, outcome);
  return outcome;
}

type Chat = Awaited<ReturnType<typeof import("@/lib/whatsapp/lead-push").chatForPhone>>;
const skipped = (error: string): EmiReceiptOutcome => ({ status: "skipped", error, providerId: null });

/**
 * The receipt itself to one number: the PDF inside the 24-hour window, our
 * approved template with the PDF outside it. Null = neither is possible.
 * The "Test receipt" card uses this too, so a test goes the way a real one does.
 */
export async function sendEmiReceiptWhatsApp(chat: Chat, r: EmiReceipt, cfg: Parameters<typeof waTemplateFor>[0]): Promise<(EmiReceiptOutcome & { viaTemplate: boolean }) | null> {
  const { suppressJobSend } = await import("@/lib/runtime/liveSite");
  if (suppressJobSend("whatsapp")) return { ...skipped("not the live site"), viaTemplate: false };
  const [{ getAdapter }, { logOutbound }, { resolveTemplate }, { inServiceWindow, oneLine }] = await Promise.all([
    import("@/lib/whatsapp"),
    import("@/lib/whatsapp/notifications"),
    import("@/lib/whatsapp/templates"),
    import("@/lib/whatsapp/window"),
  ]);
  if (!chat.waPhone) return null;
  const adapter = getAdapter();
  const sessionId = chat.session?.id ?? null;
  const body = emiReceiptWhatsApp(r);
  const pdf = await emiReceiptPdf(r);
  const filename = `${r.no}.pdf`;

  // They wrote in the last 24 hours: the PDF, with the message as its caption.
  if (chat.session && inServiceWindow(chat.session)) {
    if (pdf) {
      const doc = await adapter.sendDocumentBytes(chat.waPhone, pdf, "application/pdf", filename, body);
      await logOutbound(sessionId, doc, { messageType: "document", textBody: body });
      if (doc.ok) return { status: "sent", error: null, providerId: doc.providerMessageId ?? null, viaTemplate: false };
    }
    const res = await adapter.sendText(chat.waPhone, body);
    await logOutbound(sessionId, res, { messageType: "text", textBody: body });
    return res.ok ? { status: "sent", error: "sent as text, without the PDF", providerId: res.providerMessageId ?? null, viaTemplate: false } : { status: "failed", error: res.error ?? "not delivered", providerId: null, viaTemplate: false };
  }

  // Otherwise only an approved template is delivered. Ours carries the PDF in its header.
  const tpl = waTemplateFor(cfg, "emi_receipt", (k) => !!resolveTemplate(k)) === "of_emi_receipt" ? resolveTemplate("of_emi_receipt") : null;
  if (!tpl) return null;
  if (!pdf) return { status: "failed", error: "the receipt PDF could not be made on this server", providerId: null, viaTemplate: true };
  const params = emiReceiptTemplateParams(r).map((p) => oneLine(p));
  const res = await adapter.sendTemplateWithImageHeader(chat.waPhone, tpl.name, tpl.lang, params, { bytes: pdf, mimeType: "application/pdf", filename });
  await logOutbound(sessionId, res, { messageType: "template", textBody: params.join(" | "), templateName: tpl.name });
  return res.ok ? { status: "sent", error: null, providerId: res.providerMessageId ?? null, viaTemplate: true } : { status: "failed", error: res.error ?? "not delivered", providerId: null, viaTemplate: true };
}

async function deliver(plan: PlanRow, r: EmiReceipt, cfg: Parameters<typeof waTemplateFor>[0]): Promise<EmiReceiptOutcome> {
  const { deliverDetailed, resolveCustomerTarget } = await import("@/lib/whatsapp/lead-push");
  const target = await resolveCustomerTarget(plan.lead_id);
  if (!target?.waPhone) return skipped("the customer has no mobile number on the file");
  const direct = await sendEmiReceiptWhatsApp(target, r, cfg);
  if (direct && !(direct.viaTemplate && direct.status === "failed")) return { status: direct.status, error: direct.error, providerId: direct.providerId };

  // No template of our own yet: a general alert now, the receipt text when the customer replies.
  const { state } = await deliverDetailed(target, { prompt: { kind: "text", body: emiReceiptWhatsApp(r) }, nudge: { template: "lead_action", params: [r.customer, r.fileNo, "your EMI receipt"] } });
  if (state === "sent") return { status: "sent", error: "sent as text, without the PDF", providerId: null };
  if (state === "nudged") return skipped(target.session ? "the customer got a short alert; the receipt follows when they reply" : "the customer got a short alert only: they have no WhatsApp chat with us yet");
  if (state === "parked_silent") return skipped("it waits until the customer writes to us on WhatsApp");
  return { status: "failed", error: "WhatsApp did not accept it", providerId: null };
}

/** payment id → the latest send, for the dealer's Payments tab. */
export async function emiReceiptStatus(planId: string): Promise<Record<string, { status: string; error: string | null; at: Date }>> {
  try {
    const rows = await db
      .select({ key: otherFinanceCustomerMessages.dedupe_key, status: otherFinanceCustomerMessages.status, error: otherFinanceCustomerMessages.error, at: otherFinanceCustomerMessages.created_at })
      .from(otherFinanceCustomerMessages)
      .where(and(eq(otherFinanceCustomerMessages.plan_id, planId), eq(otherFinanceCustomerMessages.kind, EMI_RECEIPT_KIND)))
      .orderBy(asc(otherFinanceCustomerMessages.created_at));
    return Object.fromEntries(rows.map(({ key, ...r }) => [key.slice(4, 40), r]));
  } catch (err) {
    if (isMissingTable(err)) return {};
    throw err;
  }
}
