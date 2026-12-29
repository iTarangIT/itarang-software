/**
 * The customer's receipt for one EMI payment, issued by the dealer.
 *   GET    the PDF
 *   POST   send it to the customer on WhatsApp (again)
 */
import { NextResponse } from "next/server";
import { dealerCaller, fail, ofRoute, ok } from "@/lib/other-finance/api";
import { emiReceiptFor, emiReceiptPdf, sendEmiReceipt } from "@/lib/other-finance/emi-receipts";
import { assertPlanDealer, requirePlan } from "@/lib/other-finance/files";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string; paymentId: string }> };

async function ownPlan(ctx: Ctx) {
  const { dealerCode } = await dealerCaller();
  const { id, paymentId } = await ctx.params;
  const plan = await requirePlan(id);
  assertPlanDealer(plan, dealerCode);
  return { plan, paymentId };
}

export const GET = ofRoute(async (_req: Request, ctx: Ctx) => {
  const { plan, paymentId } = await ownPlan(ctx);
  const receipt = await emiReceiptFor(plan, paymentId);
  const pdf = await emiReceiptPdf(receipt);
  if (!pdf) return fail("The receipt PDF could not be made. Please try again.", 503, "pdf_failed");
  return new NextResponse(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${receipt.no}.pdf"`, "cache-control": "private, no-store" } });
});

export const POST = ofRoute(async (_req: Request, ctx: Ctx) => {
  const { plan, paymentId } = await ownPlan(ctx);
  const outcome = await sendEmiReceipt(plan, paymentId, { resend: true });
  if (!outcome) return fail("This receipt was sent a moment ago. Wait a minute before sending it again.", 429, "just_sent");
  return ok({ status: outcome.status, error: outcome.error });
});
