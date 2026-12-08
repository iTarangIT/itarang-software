/** GET /api/dealer/other-finance/by-lead/[leadId] — the file behind a lead (or none). */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { assertPlanDealer, getPlanByLead } from "@/lib/other-finance/files";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (_req: Request, ctx: { params: Promise<{ leadId: string }> }) => {
  const { dealerCode } = await dealerCaller();
  const { leadId } = await ctx.params;
  const plan = await getPlanByLead(leadId);
  if (!plan) return ok({ plan: null });
  assertPlanDealer(plan, dealerCode);
  return ok({ plan: { id: plan.id, file_no: plan.file_no, status: plan.status } });
});
