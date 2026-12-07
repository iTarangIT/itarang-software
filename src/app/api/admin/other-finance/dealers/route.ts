/** GET /api/admin/other-finance/dealers?q= — approved dealers to pick from (enable Other Finance). */
import { ilike, inArray, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { dealers } from "@/lib/db/schema";
import { adminCaller, ofRoute, ok } from "@/lib/other-finance/api";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (req: Request) => {
  await adminCaller();
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim();
  const rows = await db
    .select({ dealer_code: dealers.dealer_id, company_name: dealers.company_name, owner_name: dealers.owner_name, status: dealers.onboarding_status })
    .from(dealers)
    .where(q ? or(ilike(dealers.company_name, `%${q}%`), ilike(dealers.dealer_id, `%${q}%`), ilike(dealers.owner_name, `%${q}%`)) : inArray(dealers.onboarding_status, ["approved", "active"]))
    .orderBy(dealers.company_name)
    .limit(50);
  return ok({ dealers: rows.filter((r) => r.dealer_code) });
});
