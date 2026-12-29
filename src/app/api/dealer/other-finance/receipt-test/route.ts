/**
 * /api/dealer/other-finance/receipt-test — the dealer's own login
 *   GET                    this dealer's own WhatsApp number and email, to fill the card
 *   GET ?message=<id>      what WhatsApp says about a test message: sent, delivered, read, failed
 *   POST { channel, to }   send a sample customer EMI receipt, marked TEST. No payment is recorded.
 */
import { z } from "zod";
import { dealerCaller, fail, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { allowTest, receiptRecipients, sendTestReceipt, TESTS_PER_HOUR, whatsAppMessageStatus } from "@/lib/other-finance/receipt-test";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = ofRoute(async (req: Request) => {
  const { dealerCode } = await dealerCaller();
  const message = new URL(req.url).searchParams.get("message");
  if (message) return ok({ status: await whatsAppMessageStatus(message) });
  return ok(await receiptRecipients(dealerCode));
});

export const POST = ofRoute(async (req: Request) => {
  const { dealerCode } = await dealerCaller();
  const b = z.object({ channel: z.enum(["whatsapp", "email"]), to: z.string().trim().min(5).max(200) }).parse(await readJson(req));
  if (!allowTest(dealerCode)) return fail(`Only ${TESTS_PER_HOUR} tests an hour. Please try again later.`, 429, "too_many_tests");
  return ok(await sendTestReceipt(dealerCode, b.channel, b.to));
});
