/** POST /api/dealer/other-finance/wallet/auto-recharge/confirm { razorpay_order_id, razorpay_payment_id, razorpay_signature } */
import { z } from "zod";
import { dealerCaller, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { confirmMandate } from "@/lib/other-finance/auto-recharge";

export const dynamic = "force-dynamic";

export const POST = ofRoute(async (req: Request) => {
  const { dealerCode } = await dealerCaller();
  const b = z.object({ razorpay_order_id: z.string().min(3).max(64), razorpay_payment_id: z.string().min(3).max(64), razorpay_signature: z.string().min(3).max(256) }).parse(await readJson(req));
  return ok(await confirmMandate(dealerCode, { order_id: b.razorpay_order_id, payment_id: b.razorpay_payment_id, signature: b.razorpay_signature }));
});
