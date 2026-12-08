/** GET /api/dealer/other-finance/summary — wallet card, tiles and every file (dealer home). */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { dealerSummary } from "@/lib/other-finance/views";
import { effectivePrices } from "@/lib/other-finance/settings";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async () => {
  const { dealerCode } = await dealerCaller();
  const [summary, prices] = await Promise.all([dealerSummary(dealerCode), effectivePrices(dealerCode)]);
  return ok({ ...summary, prices, dealer_code: dealerCode });
});
