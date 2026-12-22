/**
 * Trontek incentives, phase 1 (22 Dec 2026): earned, adjusted, released and
 * pending per sales executive, grouped by manager. Trontek logins view their own
 * team; iTarang's Sales Head, CEO and admin also record vouchers and adjustments.
 */
import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { incentiveSummary, listSlabs } from "@/lib/trontek/incentives";
import { trontekScopeFor } from "@/lib/trontek/scope";
import { TRONTEK_ADMIN_ROLES } from "@/lib/trontek/team";
import IncentiveBoard from "./IncentiveBoard";
import SlabsPanel from "./SlabsPanel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Trontek incentives" };

export default async function TrontekIncentivesPage() {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const scope = await trontekScopeFor(user);
  const summary = scope ? await incentiveSummary(scope) : null;
  const slabs = scope ? await listSlabs() : [];
  const canAct = TRONTEK_ADMIN_ROLES.includes((user.role ?? "").toLowerCase());

  return (
    <main className="mx-auto max-w-6xl p-6">
      <h1 className="text-2xl font-bold text-slate-900">Incentives</h1>
      <p className="mt-1 text-sm text-slate-500">
        Amazon voucher incentives per sales executive. Earned is added automatically when a dealer is onboarded or
        activated, or a file is disbursed.{canAct ? " Record each voucher you send here." : " iTarang sends the vouchers."}
      </p>
      {!scope || !summary ? (
        <p className="mt-6 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
          Your login is not linked to a Trontek team yet. Please ask iTarang to check it.
        </p>
      ) : (
        <>
          <IncentiveBoard summary={summary} canAct={canAct} />
          <SlabsPanel slabs={slabs} canAct={canAct} />
        </>
      )}
    </main>
  );
}
