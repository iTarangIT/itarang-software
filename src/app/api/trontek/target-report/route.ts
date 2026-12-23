// /api/trontek/target-report — what Trontek's sales executives achieved (23 Dec 2026).
//   GET  ?month=YYYY-MM   the report as CSV, limited to the caller's executives
//   POST { executiveId, month, amount, voucherCode?, voucherLink?, details? }
//        assign or change the incentive: iTarang's CEO, Sales Head, admin and Trontek
//        management. Never a Trontek sales manager.
import { z } from "zod";

import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { INCENTIVE_RELEASE_ROLES } from "@/lib/trontek/incentiveRules";
import { trontekScopeFor } from "@/lib/trontek/scope";
import { scopeCoversExecutive } from "@/lib/trontek/scopeRules";
import { currentMonth, REPORT_MONTH, saveTargetReward, targetReport } from "@/lib/trontek/targetReport";
import { readReward, reportCsv } from "@/lib/trontek/targetReportRules";

export const dynamic = "force-dynamic";

export const GET = withErrorHandler(async (req: Request) => {
  const scope = await trontekScopeFor(await requireRole([...TRONTEK_PAGE_ROLES]));
  if (!scope) return errorResponse("Your login is not linked to a Trontek team.", 403);
  const m = new URL(req.url).searchParams.get("month") ?? "";
  const month = REPORT_MONTH.test(m) ? m : currentMonth();
  return new Response(reportCsv(month, (await targetReport(scope, month)).rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="trontek-target-report-${month}.csv"`,
      "Cache-Control": "no-store",
    },
  });
});

const Body = z.object({
  executiveId: z.string().uuid(),
  month: z.string().regex(REPORT_MONTH),
  amount: z.unknown(),
  voucherCode: z.unknown(),
  voucherLink: z.unknown(),
  details: z.unknown(),
});

export const POST = withErrorHandler(async (req: Request) => {
  const user = await requireRole([...INCENTIVE_RELEASE_ROLES]);
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return errorResponse("Check the details and try again.", 400);
  const scope = await trontekScopeFor(user);
  if (!scope || !scopeCoversExecutive(scope, body.data.executiveId)) return errorResponse("That sales executive is not in your team.", 404);
  const input = readReward(body.data);
  if (typeof input === "string") return errorResponse(input, 400);
  await saveTargetReward({ executiveId: body.data.executiveId, month: body.data.month, input, by: user.id });
  return successResponse({ ok: true }, 201);
});
