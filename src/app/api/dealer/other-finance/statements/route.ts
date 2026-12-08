/** GET /api/dealer/other-finance/statements[?month=YYYY-MM] — months with activity + one statement (default: last month). */
import { dealerCaller, fail, ofRoute, ok } from "@/lib/other-finance/api";
import { buildStatement, isMonth, monthOf, previousMonth, statementMonths } from "@/lib/other-finance/statement";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (req: Request) => {
  const { dealerCode, user } = await dealerCaller();
  const months = await statementMonths(dealerCode);
  const q = new URL(req.url).searchParams.get("month");
  const month = q || months[0]?.month || previousMonth(monthOf(new Date()));
  if (!isMonth(month)) return fail("month must be YYYY-MM", 400, "bad_month");
  const statement = await buildStatement(dealerCode, month, user.id);
  return ok({ months, statement });
});
