/** POST /api/dealer/other-finance/files/[id]/recheck — re-run the checks (after a requested document was uploaded). */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { advanceFile, assertPlanDealer, requirePlan } from "@/lib/other-finance/files";

export const dynamic = "force-dynamic";

export const POST = ofRoute(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode } = await dealerCaller();
  const { id } = await ctx.params;
  assertPlanDealer(await requirePlan(id), dealerCode);
  return ok(await advanceFile(id, { trigger: "document" }));
});
