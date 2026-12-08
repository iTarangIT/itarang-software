/** GET /api/dealer/other-finance/statements/[month]/pdf — the dealer's statement as a PDF (login only, doc §10). */
import { NextResponse } from "next/server";
import { dealerCaller, fail, ofRoute } from "@/lib/other-finance/api";
import { isMonth, statementPdf } from "@/lib/other-finance/statement";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = ofRoute(async (_req: Request, ctx: { params: Promise<{ month: string }> }) => {
  const { dealerCode, user } = await dealerCaller();
  const { month } = await ctx.params;
  if (!isMonth(month)) return fail("month must be YYYY-MM", 400, "bad_month");
  const { pdf } = await statementPdf(dealerCode, month, user.id);
  return new NextResponse(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="other-finance-${dealerCode}-${month}.pdf"`, "cache-control": "private, no-store" } });
});
