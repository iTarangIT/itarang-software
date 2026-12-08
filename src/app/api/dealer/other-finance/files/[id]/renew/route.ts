/** POST /api/dealer/other-finance/files/[id]/renew — Phase 3: renew the access period (renewal_charge from the wallet). */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { renewAccess } from "@/lib/other-finance/access";

export const dynamic = "force-dynamic";

export const POST = ofRoute(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode, user } = await dealerCaller();
  const { id } = await ctx.params;
  const r = await renewAccess(id, { dealerCode, by: user.id });
  return ok({ access: r.access, charged: r.charged, access_until: r.plan.access_until, renewed_count: r.plan.renewed_count });
});
