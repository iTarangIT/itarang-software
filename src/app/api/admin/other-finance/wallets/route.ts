/** GET /api/admin/other-finance/wallets — every dealer wallet + switches, with month tiles. */
import { db } from "@/lib/db";
import { otherFinanceDealerConfigs } from "@/lib/db/schema";
import { adminCaller, dealerNames, ofRoute, ok } from "@/lib/other-finance/api";
import { DEFAULT_DEALER_CONFIG, getOtherFinancePrices } from "@/lib/other-finance/settings";
import { allWallets, n } from "@/lib/other-finance/wallet";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async () => {
  await adminCaller();
  const [wallets, configs, prices] = await Promise.all([allWallets(), db.select().from(otherFinanceDealerConfigs), getOtherFinancePrices()]);
  const cfgByCode = new Map(configs.map((c) => [c.dealer_code, c]));
  const codes = [...new Set([...wallets.map((w) => w.dealer_code), ...configs.map((c) => c.dealer_code)])];
  const names = await dealerNames(codes);
  const wByCode = new Map(wallets.map((w) => [w.dealer_code, w]));
  const perFile = prices.processing_charge + prices.disbursal_charge;
  const rows = codes.map((code) => {
    const w = wByCode.get(code);
    const c = cfgByCode.get(code);
    const d = names.get(code);
    const balance = n(w?.balance ?? 0);
    const pf = (c?.processing_charge == null ? prices.processing_charge : n(c.processing_charge)) + (c?.disbursal_charge == null ? prices.disbursal_charge : n(c.disbursal_charge));
    return {
      dealer_code: code,
      dealer_name: d?.company ?? code,
      owner: d?.owner ?? null,
      phone: d?.phone ?? null,
      enabled: c?.enabled ?? DEFAULT_DEALER_CONFIG.enabled,
      auto_credit_report: c?.auto_credit_report ?? true,
      balance,
      files_left: Math.floor(balance / (pf || perFile || 1)),
      low: Math.floor(balance / (pf || perFile || 1)) < prices.low_balance_files,
      charged_month: n(w?.charged_month ?? 0),
      files_month: Number(w?.files_month ?? 0),
      last_recharge_amount: w?.last_recharge_amount == null ? null : n(w.last_recharge_amount),
      last_recharge_at: w?.last_recharge_at ?? null,
    };
  });
  rows.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.dealer_name.localeCompare(b.dealer_name));
  const tiles = {
    dealers_enabled: rows.filter((r) => r.enabled).length,
    total_balance: rows.reduce((s, r) => s + r.balance, 0),
    charged_month: rows.reduce((s, r) => s + r.charged_month, 0),
    files_month: rows.reduce((s, r) => s + r.files_month, 0),
    low_balance: rows.filter((r) => r.enabled && r.low).length,
  };
  return ok({ rows, tiles, prices });
});
