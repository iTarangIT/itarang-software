/** GET /api/dealer/other-finance/summary — wallet card, tiles and every file (dealer home). */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { adoptDispatchedForDealer } from "@/lib/other-finance/adopt-dispatch";
import { dealerSummary } from "@/lib/other-finance/views";
import { effectivePrices } from "@/lib/other-finance/settings";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async () => {
  const { dealerCode } = await dealerCaller();
  // Files whose battery already went out through the lead's Step 5 become active here.
  await adoptDispatchedForDealer(dealerCode);
  const [summary, prices] = await Promise.all([dealerSummary(dealerCode), effectivePrices(dealerCode)]);
  return ok({ ...summary, prices, dealer_code: dealerCode });
});
