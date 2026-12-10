/**
 * GET /api/dealer/other-finance/files/[id]/verifications — the KYC verification
 * rows behind the dealer's read-only "View details" table (Aadhaar / PAN /
 * Bank / RC / credit report). No actions; Aadhaar number masked.
 */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { assertPlanDealer, requirePlan } from "@/lib/other-finance/files";
import { dealerVerificationView } from "@/lib/other-finance/verification-view";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode } = await dealerCaller();
  const { id } = await ctx.params;
  const plan = await requirePlan(id);
  assertPlanDealer(plan, dealerCode);
  const view = await dealerVerificationView(plan.lead_id);
  return ok({
    ...view,
    aadhaarPdfUrl: view.hasAadhaarPdf ? `/api/dealer/other-finance/files/${id}/verifications/aadhaar-pdf` : null,
  });
});
