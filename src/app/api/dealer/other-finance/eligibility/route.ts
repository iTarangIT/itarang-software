/** GET /api/dealer/other-finance/eligibility — is Other Finance on for this dealer, and at what price. */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { effectivePrices, getDealerConfig } from "@/lib/other-finance/settings";
import { companyOf } from "@/lib/trontek/applications";
import { walletSummary } from "@/lib/other-finance/wallet";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async () => {
  const { dealerCode } = await dealerCaller();
  const cfg = await getDealerConfig(dealerCode);
  // Whose finance the lead form offers: "iTarang Finance" or "Trontek Finance".
  const company = await companyOf(dealerCode);
  if (!cfg.enabled) return ok({ enabled: false, dealer_code: dealerCode, company });
  const [prices, wallet] = await Promise.all([effectivePrices(dealerCode, cfg), walletSummary(dealerCode)]);
  return ok({ enabled: true, dealer_code: dealerCode, company, auto_credit_report: cfg.auto_credit_report, prices, wallet });
});
