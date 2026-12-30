/** GET /api/admin/other-finance/by-lead/[leadId]/tracking — every step on an Other/Self Finance lead, newest first (the Tracking tab). */
import { adminCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { loadTracking } from "@/lib/other-finance/tracking";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (_req: Request, ctx: { params: Promise<{ leadId: string }> }) => {
  await adminCaller();
  const { leadId } = await ctx.params;
  return ok(await loadTracking(leadId));
});
