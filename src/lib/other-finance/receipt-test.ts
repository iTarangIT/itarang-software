/**
 * Other/Self Finance — the "Test receipt" card on the dealer's Other/Self Finance dashboard.
 * Uses the senders the real receipts use, so a test that arrives means a real one
 * will. Writes nothing to the wallet or to other_finance_receipts.
 */
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { whatsappMessages } from "@/lib/db/schema";
import { mobile10 } from "@/lib/emi-messages/rules";
import { OfError } from "./errors";
import { dealerContact, emailReceipt, receiptGstPct, receiptPdf, sendReceiptWhatsApp, type Outcome } from "./receipts";
import { testReceipt } from "./receipt-rules";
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

  const [contact, gstPct] = await Promise.all([dealerContact(code), receiptGstPct()]);
  const receipt = testReceipt({ dealerCode: code, dealerName: contact.name, ownerName: contact.owner, gstin: contact.gstin, gstPct });
  const pdf = await receiptPdf(receipt);
  if (!pdf) return { status: "failed", error: "the receipt PDF could not be made on this server" };
  try {
    if (!phone) return await emailReceipt(receipt, to, pdf);
    const { chatForPhone, resolveDealerChat } = await import("@/lib/whatsapp/lead-push");
    const own = await resolveDealerChat(code);
    const chat = mobile10(own?.waPhone ?? "") === phone && own ? own : await chatForPhone(phone);
    const res = await sendReceiptWhatsApp(receipt, chat, await getDealerConfig(code), pdf);
    // The dry-run adapter answers ok without an id: nothing left the server.
    return res.status === "sent" && !res.messageId ? { status: "skipped", error: "WhatsApp sending is switched off on this server" } : res;
  } catch (err) {
    return { status: "failed", error: err instanceof Error ? err.message.slice(0, 300) : "not delivered" };
  }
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
