/**
 * POST /api/dealer/other-finance/files/[id]/plan
 *   { preview: true, ...PlanInput }  → EMI + schedule preview (no write)
 *   { ...PlanInput }                 → save the plan (file must be approved)
 */
import { z } from "zod";
import { dealerCaller, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { assertPlanDealer, requirePlan } from "@/lib/other-finance/files";
import { previewPlan, savePlan, TENURE_OPTIONS } from "@/lib/other-finance/plan";
import type { PlanCondition } from "@/lib/other-finance/decision-rules";

export const dynamic = "force-dynamic";

const body = z.object({
  preview: z.boolean().optional(),
  battery_serial: z.string().trim().max(80).optional().default(""),
  selling_price: z.coerce.number().positive(),
  down_payment: z.coerce.number().min(0),
  tenure_months: z.coerce.number().int().min(3).max(24),
  interest_pct: z.coerce.number().min(0).max(60),
  first_due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
});

export const POST = ofRoute(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode, user } = await dealerCaller();
  const { id } = await ctx.params;
  const plan = await requirePlan(id);
  assertPlanDealer(plan, dealerCode);
  const data = body.parse(await readJson(req));
  if (data.preview) {
    const p = previewPlan(data, (plan.condition as PlanCondition | null) ?? null);
    return ok({ ...p, tenures: TENURE_OPTIONS });
  }
  const saved = await savePlan(id, { ...data, battery_serial: data.battery_serial }, user.id);
  return ok(saved);
});
