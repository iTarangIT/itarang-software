/** GET /api/dealer/other-finance/files/[id] — everything the file page shows. */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { assertPlanDealer, requirePlan } from "@/lib/other-finance/files";
import { fileDetail } from "@/lib/other-finance/views";
import { TENURE_OPTIONS, PAYMENT_MODES, PAYMENT_MODE_LABELS } from "@/lib/other-finance/plan-rules";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode } = await dealerCaller();
  const { id } = await ctx.params;
  assertPlanDealer(await requirePlan(id), dealerCode);
  const detail = await fileDetail(id);
  return ok({ ...detail, options: { tenures: TENURE_OPTIONS, modes: PAYMENT_MODES, mode_labels: PAYMENT_MODE_LABELS } });
});
