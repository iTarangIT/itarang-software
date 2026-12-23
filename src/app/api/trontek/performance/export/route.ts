// The Trontek performance counts as CSV: the caller's own scope (a manager's team,
// or everyone for management and iTarang), for the IST days asked.
import { requireRole } from "@/lib/auth-utils";
import { errorResponse, withErrorHandler } from "@/lib/api-utils";
import { parseIsoDay } from "@/lib/digests/window";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { AUTO_INCENTIVES } from "@/lib/trontek/incentiveRules";
import { trontekPerformance } from "@/lib/trontek/performance";
import { MONEY, performanceCsv } from "@/lib/trontek/performanceRollup";
import { trontekScopeFor } from "@/lib/trontek/scope";

export const dynamic = "force-dynamic";

export const GET = withErrorHandler(async (req: Request) => {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const scope = await trontekScopeFor(user);
  if (!scope) return errorResponse("Your login is not linked to a Trontek team.", 403);
  const url = new URL(req.url);
  const from = parseIsoDay(url.searchParams.get("from"));
  const to = parseIsoDay(url.searchParams.get("to"));
  const csv = performanceCsv(await trontekPerformance(scope, from, to), AUTO_INCENTIVES ? MONEY : []);
  const name = `trontek-performance${from ? `-from-${from}` : ""}${to ? `-to-${to}` : ""}.csv`;
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
    },
  });
});
