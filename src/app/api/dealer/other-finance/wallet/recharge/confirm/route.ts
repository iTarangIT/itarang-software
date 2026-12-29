/**
 * POST /api/dealer/other-finance/wallet/recharge/confirm { order_id, payment_id, signature }
 * The amount credited is the one Razorpay collected; an amount in the body is ignored.
 */
import { z } from "zod";
import { dealerCaller, fail, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { fetchOrder, fetchPayment, verifyPaymentSignature } from "@/lib/razorpay";
import { checkRecharge, type RechargeCheck } from "@/lib/other-finance/recharge-check";
import { creditDealerInflow, walletSummary } from "@/lib/other-finance/wallet";
import { advanceWaitingFiles } from "@/lib/other-finance/files";
import { notifyRechargeReceived } from "@/lib/other-finance/notify";

export const dynamic = "force-dynamic";

const PENDING = "Your payment is not confirmed by the bank yet. If money was taken, it will be added to your wallet shortly.";

/** Capture usually lands within a second or two of Checkout closing. */
async function readRecharge(orderId: string, paymentId: string, dealerCode: string): Promise<RechargeCheck> {
  const order = await fetchOrder(orderId);
  for (let attempt = 1; ; attempt++) {
    const check = checkRecharge(await fetchPayment(paymentId), order, { orderId, dealerCode });
    if (check.ok || check.reason === "mismatch" || attempt === 3) return check;
    await new Promise((r) => setTimeout(r, 1_500));
  }
}

export const POST = ofRoute(async (req: Request) => {
  const { dealerCode } = await dealerCaller();
  const data = z
    .object({ order_id: z.string().min(1), payment_id: z.string().min(1), signature: z.string().min(1) })
    .parse(await readJson(req));
  let valid = false;
  try {
    valid = verifyPaymentSignature(data.order_id, data.payment_id, data.signature);
  } catch {
    valid = false;
  }
  if (!valid) return fail("The payment could not be verified. If money was taken, it will be credited by the bank callback shortly.", 400, "bad_signature");
  let check: RechargeCheck;
  try {
    check = await readRecharge(data.order_id, data.payment_id, dealerCode);
  } catch (err) {
    console.error("[other-finance/recharge] Razorpay lookup failed:", err);
    return fail(PENDING, 503, "payment_lookup_failed");
  }
  if (!check.ok) {
    if (check.reason === "not_captured") return fail(PENDING, 409, "not_captured");
    console.error(`[other-finance/recharge] ${data.payment_id} is not a wallet recharge of ${dealerCode}`);
    return fail("This payment is not a recharge of your wallet.", 400, "payment_mismatch");
  }
  const amount = check.amount;
  const credit = await creditDealerInflow({
    dealerCode,
    providerName: "razorpay",
    providerEventId: data.payment_id,
    amount,
    rawStatus: "captured",
    raw: { order_id: data.order_id, payment_id: data.payment_id, via: "checkout_confirm" },
    description: `Wallet recharge ₹${amount.toLocaleString("en-IN")} (Razorpay ${data.payment_id})`,
  });
  let advanced: unknown[] = [];
  if (credit.credited) {
    advanced = await advanceWaitingFiles(dealerCode);
    void notifyRechargeReceived(dealerCode, amount, credit.balance_after);
  }
  return ok({ credited: credit.credited, idempotent: credit.idempotent, advanced: advanced.length, wallet: await walletSummary(dealerCode) });
});
