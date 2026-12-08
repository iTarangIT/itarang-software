/** GET /api/dealer/other-finance/files/[id] — everything the file page shows. */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { assertPlanDealer, requirePlan } from "@/lib/other-finance/files";
import { fileDetail } from "@/lib/other-finance/views";
import { TENURE_OPTIONS, PAYMENT_MODES, PAYMENT_MODE_LABELS } from "@/lib/other-finance/plan-rules";
import { FREQUENCIES, INTEREST_METHODS } from "@/lib/other-finance/schedule";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode, user } = await dealerCaller();
  const { id } = await ctx.params;
  assertPlanDealer(await requirePlan(id), dealerCode);
  // Dealer: only its own uploads open (ID 166); the rest stay listed, locked.
  const detail = await fileDetail(id, { id: user.id, role: user.role, dealer_id: user.dealer_id });
  return ok({ ...detail, options: { tenures: TENURE_OPTIONS, methods: INTEREST_METHODS, frequencies: FREQUENCIES, modes: PAYMENT_MODES, mode_labels: PAYMENT_MODE_LABELS } });
});
