// Trontek Customer KYC list as a CSV, with the page's filters. The caller's own
// team only: a manager their executives' customers, management all of Trontek's.
import { NextRequest, NextResponse } from "next/server";

import { withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { applyFilters, readFilters, toCsv } from "@/lib/trontek/customerKycList";
import { trontekCustomerKycRows } from "@/lib/trontek/leads";
import { trontekScopeFor } from "@/lib/trontek/scope";

export const dynamic = "force-dynamic";

export const GET = withErrorHandler(async (req: NextRequest) => {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const scope = await trontekScopeFor(user);
  const rows = scope ? await trontekCustomerKycRows(scope) : [];
  const shown = applyFilters(rows, readFilters(Object.fromEntries(req.nextUrl.searchParams)));
  const day = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
  return new NextResponse(toCsv(shown), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="trontek-customer-kyc-${day}.csv"`,
      "Cache-Control": "no-store",
    },
  });
});
