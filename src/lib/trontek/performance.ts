/**
 * Trontek performance counts (22 Dec 2026, phase 1: counts, no targets or money).
 * Plus incentive earned / released / pending (incentives.ts incentiveMoney).
 * Per sales executive, rolled up to their current manager. Same definitions as
 * the admin funnel (src/lib/admin/funnelCounts.ts), on IST days:
 *   dealers sent in    dealer_onboarding_applications.submitted_at
 *   dealers approved   dealer_onboarding_applications.approved_at
 *   KYC files sent     a customer file's first admin_verification_queue row
 *   loans disbursed    loan_sanctions.disbursed_at
 * Credit: applications.ts creditedDealerExecutive (dealers), leads.ts
 * creditedExecutive (customer files and loans). Server only, read only.
 */
import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/lib/db";
import { dealerOnboardingApplications, partnerMemberManagers, partnerMembers } from "@/lib/db/schema";
import { istRangeNaive, istRangeTz } from "@/lib/digests/window";
import { creditedDealerExecutive } from "./applications";
import { AUTO_INCENTIVES } from "./incentiveRules";
import { creditedExecutive } from "./leads";
import { rollUp, type ExecutiveInfo, type Metric } from "./performanceRollup";
import type { TrontekScope } from "./scopeRules";
import { hasTrontekTables } from "./tables";

/** The scope's executives (active or not: past credit still counts) with their current manager. */
export async function executivesOf(scope: TrontekScope): Promise<ExecutiveInfo[]> {
  if (scope.kind === "team" && !scope.executiveIds.length) return [];
  const manager = alias(partnerMembers, "manager");
  return db
    .select({ id: partnerMembers.id, name: partnerMembers.full_name, managerId: manager.id, managerName: manager.full_name })
    .from(partnerMembers)
    .leftJoin(
      partnerMemberManagers,
      and(eq(partnerMemberManagers.executive_id, partnerMembers.id), isNull(partnerMemberManagers.effective_to)),
    )
    .leftJoin(manager, eq(manager.id, partnerMemberManagers.manager_id))
    .where(
      and(
        eq(partnerMembers.kind, "executive"),
        scope.kind === "team" ? inArray(partnerMembers.id, scope.executiveIds) : undefined,
      ),
    )
    .orderBy(asc(partnerMembers.full_name));
}

async function byExecutive(query: SQL): Promise<Map<string, number>> {
  const rows = (await db.execute(query)) as unknown as Array<{ ex: string | null; n: number | string }>;
  return new Map(rows.flatMap((r) => (r.ex ? [[r.ex, Number(r.n)] as [string, number]] : [])));
}

/** Customer files first sent for KYC in these IST days, by credited executive. */
async function kycSentByExecutive(from: string | null, to: string | null): Promise<Map<string, number>> {
  const credit = await creditedExecutive(sql`l.id`);
  return byExecutive(sql`SELECT t.ex, count(*) AS n FROM (
        SELECT ${credit} AS ex,
               (SELECT min(q.created_at) FROM admin_verification_queue q WHERE q.lead_id = l.id) AS first_at
          FROM leads l WHERE l.deleted_by_admin_at IS NULL) t
      WHERE t.first_at IS NOT NULL AND ${istRangeTz(sql`t.first_at`, from, to)} GROUP BY 1`);
}

/** Customer files whose loan was disbursed in these IST days, by credited executive. */
async function disbursedByExecutive(from: string | null, to: string | null): Promise<Map<string, number>> {
  const credit = await creditedExecutive(sql`s.lead_id`);
  return byExecutive(sql`SELECT ${credit} AS ex, count(DISTINCT s.lead_id) AS n FROM loan_sanctions s
      WHERE s.disbursed_at IS NOT NULL AND ${istRangeTz(sql`s.disbursed_at`, from, to)} GROUP BY 1`);
}

/**
 * The two KYC counts a target is measured on (src/lib/targets/service.ts), the same
 * numbers this page shows. Null when Trontek is not set up or has no executives.
 */
export async function trontekKycActuals(from: string, to: string) {
  if (!(await hasTrontekTables())) return null;
  const executives = await executivesOf({ kind: "all" });
  if (!executives.length) return null;
  const [sent, disbursed] = await Promise.all([kycSentByExecutive(from, to), disbursedByExecutive(from, to)]);
  return { executives: new Set(executives.map((e) => e.id)), sent, disbursed };
}

export async function trontekPerformance(scope: TrontekScope, from: string | null, to: string | null) {
  if (!(await hasTrontekTables())) return { ...rollUp([], {}), slabsReady: false };
  const executives = await executivesOf(scope);
  if (!executives.length) return { ...rollUp([], {}), slabsReady: false };
  const app = dealerOnboardingApplications;
  const credited = creditedDealerExecutive();

  const [dealersSentIn, dealersApproved, kycFilesSent, loansDisbursed] = await Promise.all([
    byExecutive(sql`SELECT ${credited} AS ex, count(*) AS n FROM ${app}
      WHERE ${app.submitted_at} IS NOT NULL AND ${istRangeNaive(sql`${app.submitted_at}`, from, to)} GROUP BY 1`),
    byExecutive(sql`SELECT ${credited} AS ex, count(*) AS n FROM ${app}
      WHERE ${app.approved_at} IS NOT NULL AND ${istRangeNaive(sql`${app.approved_at}`, from, to)} GROUP BY 1`),
    kycSentByExecutive(from, to),
    disbursedByExecutive(from, to),
  ]);
  const base = { dealersSentIn, dealersApproved, kycFilesSent, loansDisbursed };
  if (!AUTO_INCENTIVES) return { ...rollUp(executives, base), slabsReady: false };
  // Incentives (22 Dec 2026): the ledger catches up first. Lazy: incentives.ts imports this file.
  const I = await import("./incentives");
  await I.syncEarned();
  const [money, slabsReady] = await Promise.all([I.incentiveMoney(from, to), I.slabsReady()]);
  const counts: Record<Metric, Map<string, number>> = {
    ...base,
    incentiveEarned: money.earned, incentiveReleased: money.released, incentivePending: money.pending,
  };
  return { ...rollUp(executives, counts), slabsReady };
}
