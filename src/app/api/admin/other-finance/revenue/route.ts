/** GET /api/admin/other-finance/revenue?month=YYYY-MM — Phase 3 revenue report (charges, GST, recharges per dealer). */
import { adminCaller, fail, ofRoute, ok } from "@/lib/other-finance/api";
import { isMonth, monthOf, revenueReport } from "@/lib/other-finance/statement";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (req: Request) => {
  await adminCaller();
  const month = new URL(req.url).searchParams.get("month") || monthOf(new Date());
  if (!isMonth(month)) return fail("month must be YYYY-MM", 400, "bad_month");
  return ok(await revenueReport(month));
});
