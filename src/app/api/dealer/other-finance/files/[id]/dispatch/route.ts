/** POST /api/dealer/other-finance/files/[id]/dispatch { down_payment?: { amount, mode, reference } } */
import { z } from "zod";
import { dealerCaller, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { assertPlanDealer, requirePlan } from "@/lib/other-finance/files";
import { dispatchPlan } from "@/lib/other-finance/plan";
import { PAYMENT_MODES } from "@/lib/other-finance/plan-rules";

export const dynamic = "force-dynamic";

const body = z.object({
  down_payment: z
    .object({ amount: z.coerce.number().min(0).optional().nullable(), mode: z.enum(PAYMENT_MODES), reference: z.string().trim().max(120).optional().nullable() })
    .optional()
    .nullable(),
});

export const POST = ofRoute(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode, user } = await dealerCaller();
  const { id } = await ctx.params;
  assertPlanDealer(await requirePlan(id), dealerCode);
  const data = body.parse(await readJson(req));
  const r = await dispatchPlan(id, { by: user.id, byName: user.name, channel: "web", downPayment: data.down_payment ?? null });
  return ok({ plan: r.plan, installments: r.installments, charged: r.charged, access_until: r.access_until, warranty_id: r.warranty_id });
});
