/** POST /api/dealer/other-finance/wallet/auto-recharge/register → Razorpay Checkout params for the e-mandate. */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { registerMandate } from "@/lib/other-finance/auto-recharge";

export const dynamic = "force-dynamic";

export const POST = ofRoute(async () => {
  const { dealerCode, user } = await dealerCaller();
  return ok(await registerMandate(dealerCode, { id: user.id, email: user.email ?? null, name: user.name }));
});
