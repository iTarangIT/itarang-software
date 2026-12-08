/**
 * POST /api/dealer/other-finance/wallet/recharge { amount } → a Razorpay Checkout order.
 * The money lands via /wallet/recharge/confirm (signature) or the Razorpay webhook —
 * whichever arrives first; the second is an idempotent no-op (payment id).
 */
import { z } from "zod";
import { dealerCaller, fail, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { checkoutConfigured, createPlainOrder } from "@/lib/razorpay";
import { effectivePrices } from "@/lib/other-finance/settings";

export const dynamic = "force-dynamic";

export const POST = ofRoute(async (req: Request) => {
  const { dealerCode, user } = await dealerCaller();
  const prices = await effectivePrices(dealerCode);
  const { amount } = z.object({ amount: z.coerce.number().int() }).parse(await readJson(req));
  if (amount < prices.recharge_min) return fail(`Minimum recharge is ₹${prices.recharge_min.toLocaleString("en-IN")}.`, 400, "below_minimum");
  if (amount > 200000) return fail("Maximum recharge is ₹2,00,000 per payment.", 400, "above_maximum");
  if (!checkoutConfigured()) return fail("Online recharge is not configured on this server. Ask iTarang to add the amount by hand.", 503, "checkout_unavailable");
  const order = await createPlainOrder({
    amountRupees: amount,
    receipt: `ofw-${dealerCode}-${Date.now()}`.slice(0, 40),
    notes: { itarang_purpose: "dealer_wallet", itarang_dealer_code: dealerCode, itarang_user_id: user.id },
  });
  return ok({ ...order, amount_rupees: amount, dealer_code: dealerCode, name: "iTarang — Other/Self Finance wallet", description: `Wallet recharge ₹${amount.toLocaleString("en-IN")}` });
});
