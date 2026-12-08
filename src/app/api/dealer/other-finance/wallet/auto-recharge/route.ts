/**
 * GET    /api/dealer/other-finance/wallet/auto-recharge — threshold, amount, mandate status.
 * PUT    { enabled, threshold, amount }                   — save the rule.
 * DELETE                                                  — remove the mandate and switch off.
 */
import { z } from "zod";
import { dealerCaller, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { getAutoRecharge, removeMandate, saveAutoRecharge } from "@/lib/other-finance/auto-recharge";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async () => {
  const { dealerCode } = await dealerCaller();
  return ok(await getAutoRecharge(dealerCode));
});

export const PUT = ofRoute(async (req: Request) => {
  const { dealerCode } = await dealerCaller();
  const b = z.object({ enabled: z.boolean(), threshold: z.coerce.number().min(0).max(1000000).nullable().optional(), amount: z.coerce.number().min(0).max(200000).nullable().optional() }).parse(await readJson(req));
  return ok(await saveAutoRecharge(dealerCode, { enabled: b.enabled, threshold: b.threshold ?? null, amount: b.amount ?? null }));
});

export const DELETE = ofRoute(async () => {
  const { dealerCode } = await dealerCaller();
  return ok(await removeMandate(dealerCode));
});
