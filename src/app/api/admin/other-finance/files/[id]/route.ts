/** GET /api/admin/other-finance/files/[id] — the file detail for the decision panel. */
import { adminCaller, dealerNames, ofRoute, ok } from "@/lib/other-finance/api";
import { fileDetail } from "@/lib/other-finance/views";
import { getDealerConfig } from "@/lib/other-finance/settings";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  await adminCaller();
  const { id } = await ctx.params;
  const detail = await fileDetail(id);
  const [names, cfg] = await Promise.all([dealerNames([detail.plan.dealer_code]), getDealerConfig(detail.plan.dealer_code)]);
  const d = names.get(detail.plan.dealer_code);
  return ok({ ...detail, dealer: { code: detail.plan.dealer_code, name: d?.company ?? detail.plan.dealer_code, owner: d?.owner ?? null, phone: d?.phone ?? null, auto_credit_report: cfg.auto_credit_report, enabled: cfg.enabled } });
});
