// E-410 — GET the blank master-data template that Trontek fills in.
import { withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { buildTemplate } from "@/lib/trontek/masterWorkbook";
import { TRONTEK_ADMIN_ROLES } from "@/lib/trontek/team";

export const dynamic = "force-dynamic";

export const GET = withErrorHandler(async () => {
  await requireRole(TRONTEK_ADMIN_ROLES);
  return new Response(await buildTemplate(), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": 'attachment; filename="trontek-master-data.xlsx"',
      "Cache-Control": "no-store",
    },
  });
});
