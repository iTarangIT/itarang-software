/** POST /api/dealer/other-finance/files/[id]/cancel { reason, as?: "cancelled"|"converted_to_cash" } */
import { z } from "zod";
import { dealerCaller, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { assertPlanDealer, requirePlan } from "@/lib/other-finance/files";
import { cancelFile } from "@/lib/other-finance/lifecycle";

export const dynamic = "force-dynamic";

export const POST = ofRoute(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode, user } = await dealerCaller();
  const { id } = await ctx.params;
  assertPlanDealer(await requirePlan(id), dealerCode);
  const data = z.object({ reason: z.string().trim().min(3, "Say why").max(300), as: z.enum(["cancelled", "converted_to_cash"]).optional() }).parse(await readJson(req));
  return ok(await cancelFile(id, { reason: data.reason, by: user.id, byName: user.name, as: data.as }));
});
