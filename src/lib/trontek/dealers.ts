/**
 * The dealer onboardings a Trontek login may view: those credited to an executive
 * of its scope (applications.ts creditedDealerExecutive). Server only, read only.
 */
import { desc, eq, ne, or, isNotNull, and, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { dealerOnboardingApplications, partnerMembers } from "@/lib/db/schema";
import { creditedDealerExecutive, inTrontekScope } from "./applications";
import { dealerStage } from "./dealerList";
import type { TrontekScope } from "./scopeRules";
import { hasTrontekTables } from "./tables";

export type TrontekDealerRow = {
  id: string;
  company: string;
  city: string | null;
  dealerCode: string | null;
  stage: string;
  sentIn: Date | null;
  approvedAt: Date | null;
  salesperson: string | null;
};

export async function trontekDealerRows(scope: TrontekScope): Promise<TrontekDealerRow[]> {
  if (!(await hasTrontekTables())) return [];
  const a = dealerOnboardingApplications;
  const rows = await db
    .select({
      id: a.id,
      company: a.company_name,
      city: a.city,
      dealerCode: a.dealer_code,
      onboardingStatus: a.onboarding_status,
      reviewStatus: a.review_status,
      sentIn: a.submitted_at,
      approvedAt: a.approved_at,
      salesperson: partnerMembers.full_name,
    })
    .from(a)
    .leftJoin(partnerMembers, sql`${partnerMembers.id} = ${creditedDealerExecutive()}`)
    .where(
      and(
        inTrontekScope(scope),
        // As iTarang's queue: a form never sent in is not listed.
        or(ne(a.onboarding_status, "draft"), isNotNull(a.submitted_at)),
        sql`NOT (${eq(a.onboarding_status, "withdrawn")} AND ${a.submitted_at} IS NULL)`,
      ),
    )
    .orderBy(desc(sql`COALESCE(${a.submitted_at}, ${a.created_at})`))
    .limit(1000);
  return rows.map(({ onboardingStatus, reviewStatus, ...r }) => ({ ...r, stage: dealerStage(onboardingStatus, reviewStatus) }));
}
