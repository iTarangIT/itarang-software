/**
 * Trontek incentives, phase 1 (22 Dec 2026): earned, adjusted, released and
 * pending per sales executive, grouped by manager. Trontek logins view their own
 * team; iTarang's Sales Head, CEO and admin also record vouchers and adjustments,
 * and Trontek management records vouchers (22 Dec 2026).
 */
import { redirect } from "next/navigation";

import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { AUTO_INCENTIVES, INCENTIVE_RELEASE_ROLES } from "@/lib/trontek/incentiveRules";
import { incentiveSummary, listSlabs } from "@/lib/trontek/incentives";
import { trontekScopeFor } from "@/lib/trontek/scope";
import { TRONTEK_ADMIN_ROLES } from "@/lib/trontek/team";
import IncentiveBoard from "./IncentiveBoard";
import SlabsPanel from "./SlabsPanel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Trontek incentives" };

export default async function TrontekIncentivesPage() {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  if (!AUTO_INCENTIVES) redirect("/trontek/targets/report");
  const scope = await trontekScopeFor(user);
  const summary = scope ? await incentiveSummary(scope) : null;
  const slabs = scope ? await listSlabs() : [];
  const role = (user.role ?? "").toLowerCase();
  const canAct = TRONTEK_ADMIN_ROLES.includes(role);
  const canRelease = (INCENTIVE_RELEASE_ROLES as readonly string[]).includes(role);

  return (
    <main className="mx-auto max-w-6xl p-6">
      <h1 className="text-2xl font-bold text-slate-900">Incentives</h1>
      <p className="mt-1 text-sm text-slate-500">
        Amazon voucher incentives per sales executive. Earned is added automatically when a dealer is onboarded or
        activated, or a file is disbursed.
        {canRelease ? " Record each voucher you send here, with its coupon code or link: the executive sees it on their login." : " iTarang sends the vouchers."}
      </p>
      {!scope || !summary ? (
        <p className="mt-6 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
          Your login is not linked to a Trontek team yet. Please ask iTarang to check it.
        </p>
      ) : (
        <>
          <IncentiveBoard summary={summary} canAct={canAct} canRelease={canRelease} />
          <SlabsPanel slabs={slabs} canAct={canAct} />
        </>
      )}
    </main>
  );
}
