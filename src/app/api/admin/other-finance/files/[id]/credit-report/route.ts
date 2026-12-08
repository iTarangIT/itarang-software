/** GET /api/admin/other-finance/files/[id]/credit-report — the credit report summary PDF (stored result; no new bureau pull). */
import { adminCaller, fail, ofRoute } from "@/lib/other-finance/api";
import { creditReportPdf } from "@/lib/other-finance/file-documents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = ofRoute(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  await adminCaller();
  const { id } = await ctx.params;
  const pdf = await creditReportPdf(id);
  if (!pdf) return fail("The credit report has not been pulled for this file yet.", 404, "no_report");
  return new Response(Buffer.from(pdf.bytes), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${pdf.filename}"`, "Cache-Control": "private, no-store" },
  });
});
