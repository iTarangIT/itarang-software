/**
 * /api/admin/other-finance/dealers/[code]/receipt-test — Admin / Sales Head / CEO
 *   GET                    where this dealer's receipts go (WhatsApp number, email)
 *   GET ?message=<id>      what WhatsApp says about a test message: sent, delivered, read, failed
 *   POST { channel, to }   send a sample receipt, marked TEST. No payment, nothing on the ledger.
 */
import { z } from "zod";
import { adminCaller, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { receiptRecipients, sendTestReceipt, whatsAppMessageStatus } from "@/lib/other-finance/receipt-test";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ code: string }> };

export const GET = ofRoute(async (req: Request, ctx: Ctx) => {
  await adminCaller();
  const message = new URL(req.url).searchParams.get("message");
  if (message) return ok({ status: await whatsAppMessageStatus(message) });
  return ok(await receiptRecipients(decodeURIComponent((await ctx.params).code)));
});

export const POST = ofRoute(async (req: Request, ctx: Ctx) => {
  await adminCaller();
  const b = z.object({ channel: z.enum(["whatsapp", "email"]), to: z.string().trim().min(5).max(200) }).parse(await readJson(req));
  return ok(await sendTestReceipt(decodeURIComponent((await ctx.params).code), b.channel, b.to));
});
