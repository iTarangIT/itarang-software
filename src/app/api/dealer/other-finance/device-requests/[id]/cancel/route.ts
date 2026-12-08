/** POST /api/dealer/other-finance/device-requests/[id]/cancel — only while still "With Sales Head". */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { cancelRequest } from "@/lib/other-finance/device-requests";

export const dynamic = "force-dynamic";

export const POST = ofRoute(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode } = await dealerCaller();
  const { id } = await ctx.params;
  return ok({ request: await cancelRequest(id, dealerCode) });
});
