/** GET /api/dealer/other-finance/eligibility — is Other Finance on for this dealer, and at what price. */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { effectivePrices, getDealerConfig } from "@/lib/other-finance/settings";
import { walletSummary } from "@/lib/other-finance/wallet";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async () => {
  const { dealerCode } = await dealerCaller();
  const cfg = await getDealerConfig(dealerCode);
  if (!cfg.enabled) return ok({ enabled: false, dealer_code: dealerCode });
  const [prices, wallet] = await Promise.all([effectivePrices(dealerCode, cfg), walletSummary(dealerCode)]);
  return ok({ enabled: true, dealer_code: dealerCode, auto_credit_report: cfg.auto_credit_report, prices, wallet });
});
