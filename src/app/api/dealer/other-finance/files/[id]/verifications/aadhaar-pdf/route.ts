/** GET /api/dealer/other-finance/files/[id]/verifications/aadhaar-pdf — the DigiLocker e-Aadhaar PDF for the dealer's own file. */
import { dealerCaller, fail, ofRoute } from "@/lib/other-finance/api";
import { assertPlanDealer, requirePlan } from "@/lib/other-finance/files";
import { aadhaarPdfFor } from "@/lib/other-finance/verification-view";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = ofRoute(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode } = await dealerCaller();
  const { id } = await ctx.params;
  const plan = await requirePlan(id);
  assertPlanDealer(plan, dealerCode);
  const pdf = await aadhaarPdfFor(plan.lead_id);
  if (!pdf) return fail("No Aadhaar PDF has been fetched from DigiLocker for this file yet.", 404, "no_pdf");
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="aadhaar-${plan.file_no}.pdf"`,
      "Cache-Control": "private, no-store",
    },
  });
});
