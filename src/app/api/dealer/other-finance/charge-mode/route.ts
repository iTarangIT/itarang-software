/**
 * GET /api/dealer/other-finance/charge-mode — the dealer's prices in both modes.
 * PUT { mode: "step" | "full_file" } — the dealer's own choice (E-408). Applies
 * to files not yet submitted; a submitted file keeps the mode it was charged in.
 */
import { dealerCaller, fail, ofRoute, ok } from "@/lib/other-finance/api";
import { effectivePrices, isChargeMode, priceLines, setDealerConfig } from "@/lib/other-finance/settings";

export const dynamic = "force-dynamic";

async function view(dealerCode: string) {
  const p = await effectivePrices(dealerCode);
  return { mode: p.charge_mode, full_file_charge: p.full_file_charge, step_total: p.step_total, lines: priceLines(p), per_file: p.per_file };
}

export const GET = ofRoute(async () => {
  const { dealerCode } = await dealerCaller();
  return ok(await view(dealerCode));
});

export const PUT = ofRoute(async (req: Request) => {
  const { dealerCode, user } = await dealerCaller();
  const body = (await req.json().catch(() => ({}))) as { mode?: unknown };
  if (!isChargeMode(body.mode)) return fail("Choose 'step' or 'full_file'.", 400, "bad_mode");
  await setDealerConfig(dealerCode, { charge_mode: body.mode }, user.id);
  return ok(await view(dealerCode));
});
