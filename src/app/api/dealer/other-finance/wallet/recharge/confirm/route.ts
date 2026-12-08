/** POST /api/dealer/other-finance/wallet/recharge/confirm { order_id, payment_id, signature, amount } */
import { z } from "zod";
import { dealerCaller, fail, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { verifyPaymentSignature } from "@/lib/razorpay";
import { creditDealerInflow, walletSummary } from "@/lib/other-finance/wallet";
import { advanceWaitingFiles } from "@/lib/other-finance/files";
import { notifyRechargeReceived } from "@/lib/other-finance/notify";

export const dynamic = "force-dynamic";

export const POST = ofRoute(async (req: Request) => {
  const { dealerCode } = await dealerCaller();
  const data = z
    .object({ order_id: z.string().min(1), payment_id: z.string().min(1), signature: z.string().min(1), amount: z.coerce.number().positive() })
    .parse(await readJson(req));
  let valid = false;
  try {
    valid = verifyPaymentSignature(data.order_id, data.payment_id, data.signature);
  } catch {
    valid = false;
  }
  if (!valid) return fail("The payment could not be verified. If money was taken, it will be credited by the bank callback shortly.", 400, "bad_signature");
  const credit = await creditDealerInflow({
    dealerCode,
    providerName: "razorpay",
    providerEventId: data.payment_id,
    amount: data.amount,
    rawStatus: "captured",
    raw: { order_id: data.order_id, payment_id: data.payment_id, via: "checkout_confirm" },
    description: `Wallet recharge ₹${data.amount.toLocaleString("en-IN")} (Razorpay ${data.payment_id})`,
  });
  let advanced: unknown[] = [];
  if (credit.credited) {
    advanced = await advanceWaitingFiles(dealerCode);
    void notifyRechargeReceived(dealerCode, data.amount, credit.balance_after);
  }
  return ok({ credited: credit.credited, idempotent: credit.idempotent, advanced: advanced.length, wallet: await walletSummary(dealerCode) });
});
