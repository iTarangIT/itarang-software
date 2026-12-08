/** GET /api/admin/other-finance/statements/[code]/[month]/pdf — a dealer's statement for Admin / Finance. */
import { NextResponse } from "next/server";
import { adminCaller, fail, ofRoute } from "@/lib/other-finance/api";
import { isMonth, statementPdf } from "@/lib/other-finance/statement";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = ofRoute(async (_req: Request, ctx: { params: Promise<{ code: string; month: string }> }) => {
  const user = await adminCaller();
  const { code, month } = await ctx.params;
  if (!isMonth(month)) return fail("month must be YYYY-MM", 400, "bad_month");
  const { pdf } = await statementPdf(code, month, user.id);
  return new NextResponse(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="other-finance-${code}-${month}.pdf"`, "cache-control": "private, no-store" } });
});
