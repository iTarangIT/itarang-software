/** POST /api/admin/other-finance/payments/[id]/reverse { plan_id, reason } — Admin undoes a recorded EMI payment. */
import { z } from "zod";
import { adminCaller, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { reversePayment } from "@/lib/other-finance/payments";

export const dynamic = "force-dynamic";

export const POST = ofRoute(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const admin = await adminCaller();
  const { id } = await ctx.params;
  const { plan_id, reason } = z.object({ plan_id: z.string().min(1), reason: z.string().trim().min(3, "Say why").max(300) }).parse(await readJson(req));
  return ok(await reversePayment(plan_id, id, { by: admin.id, byName: admin.name, reason }));
});
