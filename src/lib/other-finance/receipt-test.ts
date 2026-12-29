/**
 * Other/Self Finance — the "Test receipt" card on the dealer's Other/Self Finance dashboard.
 * Sends a sample of the receipt a CUSTOMER gets when the dealer records an EMI,
 * with this dealer's own name, address and contact, marked TEST. WhatsApp goes
 * through the sender the real ones use. Records no payment and no receipt.
 */
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { whatsappMessages } from "@/lib/db/schema";
import { mobile10 } from "@/lib/emi-messages/rules";
import { OfError } from "./errors";
import { emiReceiptHtml, emiReceiptSubject, testEmiReceipt, type EmiReceipt } from "./emi-receipt-rules";
import { emiReceiptPdf, receiptDealer, sendEmiReceiptWhatsApp } from "./emi-receipts";
import { dealerContact, type Outcome } from "./receipts";
import { getDealerConfig } from "./settings";

/** The dealer may type any number or email, so tests are limited (per server process). */
export const TESTS_PER_HOUR = 10;
const recent = new Map<string, number[]>();
export function allowTest(code: string, now = Date.now()): boolean {
  const last = (recent.get(code) ?? []).filter((t) => now - t < 3600_000);
  const allowed = last.length < TESTS_PER_HOUR;
  recent.set(code, allowed ? [...last, now] : last);
  return allowed;
}

export async function receiptRecipients(code: string): Promise<{ whatsapp: string | null; email: string | null }> {
  const { resolveDealerChat } = await import("@/lib/whatsapp/lead-push");
  const [contact, chat] = await Promise.all([dealerContact(code), resolveDealerChat(code)]);
  return { whatsapp: mobile10(chat?.waPhone ?? "") || null, email: contact.email };
}

export async function sendTestReceipt(code: string, channel: "whatsapp" | "email", to: string): Promise<Outcome> {
  const phone = channel === "whatsapp" ? mobile10(to) : null;
  if (channel === "whatsapp" && !phone) throw new OfError("Give a 10-digit Indian mobile number.", 400, "bad_phone");
  if (channel === "email" && !z.email().safeParse(to).success) throw new OfError("Give a valid email address.", 400, "bad_email");

  const receipt = testEmiReceipt(await receiptDealer(code));
  try {
    if (!phone) return await emailTest(receipt, to);
    const { chatForPhone } = await import("@/lib/whatsapp/lead-push");
    const res = await sendEmiReceiptWhatsApp(await chatForPhone(phone), receipt, await getDealerConfig(code));
    if (!res) return { status: "skipped", error: "this number has not written to iTarang on WhatsApp in the last 24 hours, and the EMI receipt template is not ready on this server. Send Hi to the iTarang WhatsApp number from this phone, then test again" };
    // The dry-run adapter answers ok without an id: nothing left the server.
    if (res.status === "sent" && !res.providerId) return { status: "skipped", error: "WhatsApp sending is switched off on this server" };
    return { status: res.status, error: res.error, messageId: res.providerId, viaTemplate: res.viaTemplate };
  } catch (err) {
    return { status: "failed", error: err instanceof Error ? err.message.slice(0, 300) : "not delivered" };
  }
}

async function emailTest(receipt: EmiReceipt, to: string): Promise<Outcome> {
  const { suppressJobSend } = await import("@/lib/runtime/liveSite");
  if (suppressJobSend("email")) return { status: "skipped", error: "not the live site" };
  const pdf = await emiReceiptPdf(receipt);
  if (!pdf) return { status: "failed", error: "the receipt PDF could not be made on this server" };
  const { sendEmail } = await import("@/lib/email/mailer");
  const res = await sendEmail({
    from: process.env.MAIL_FROM || process.env.SMTP_USER,
    to,
    subject: emiReceiptSubject(receipt),
    html: emiReceiptHtml(receipt),
    attachments: [{ filename: `${receipt.no}.pdf`, content: pdf, contentType: "application/pdf" }],
  });
  return res.rejected?.length ? { status: "failed", error: "refused by the mail server" } : { status: "sent", error: null };
}

/** Meta's last word on an outbound message, from the delivery webhook. */
export async function whatsAppMessageStatus(messageId: string): Promise<string | null> {
  const [m] = await db
    .select({ status: whatsappMessages.delivery_status })
    .from(whatsappMessages)
    .where(and(eq(whatsappMessages.provider_message_id, messageId), eq(whatsappMessages.direction, "outbound")))
    .limit(1);
  return m?.status ?? null;
}
