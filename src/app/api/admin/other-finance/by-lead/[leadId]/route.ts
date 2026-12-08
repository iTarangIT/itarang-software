/** GET /api/admin/other-finance/by-lead/[leadId] — the OF file behind a lead (the lead page panel). */
import { adminCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { getPlanByLead } from "@/lib/other-finance/files";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (_req: Request, ctx: { params: Promise<{ leadId: string }> }) => {
  await adminCaller();
  const { leadId } = await ctx.params;
  const plan = await getPlanByLead(leadId);
  return ok({ plan: plan ? { id: plan.id, file_no: plan.file_no, status: plan.status } : null });
});
