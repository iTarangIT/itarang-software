/** Trontek's KYC auto-approval: a manager sets their own team's, management the default and any team's. */
import Link from "next/link";

import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_ROLES } from "@/lib/trontek/accessRules";
import { trontekKycSetting, trontekManagersWithSetting } from "@/lib/trontek/kycAutomation";
import { trontekScopeFor } from "@/lib/trontek/scope";
import AutomationSetting from "./AutomationSetting";

export const dynamic = "force-dynamic";
export const metadata = { title: "KYC automation" };

export default async function TrontekKycAutomationPage({ searchParams }: { searchParams: Promise<{ manager?: string }> }) {
  const user = await requireRole([...TRONTEK_ROLES]);
  const scope = await trontekScopeFor(user);
  const managers = scope?.kind === "all" ? await trontekManagersWithSetting() : [];
  const asked = (await searchParams).manager;
  const managerId = scope?.kind === "team" ? scope.managerId : (managers.find((m) => m.id === asked)?.id ?? null);
  const own = scope ? (await trontekKycSetting(managerId)).own : false;

  return (
    <main className="mx-auto max-w-5xl p-6">
      <h1 className="text-2xl font-bold text-slate-900">KYC automation</h1>
      <p className="mt-1 text-sm text-slate-500">
        How long a customer&apos;s KYC waits for a reviewer before the system clears it. This applies to Trontek customers only.
      </p>

      {managers.length > 0 && (
        <nav aria-label="Team" className="mt-5 flex flex-wrap gap-2">
          {[{ id: null, name: "Default for all teams", own: false }, ...managers].map((m) => (
            <Link
              key={m.id ?? "default"}
              href={m.id ? `/trontek/kyc-automation?manager=${m.id}` : "/trontek/kyc-automation"}
              aria-current={m.id === managerId ? "page" : undefined}
              className={`rounded-lg border px-3 py-2 text-sm font-medium ${
                m.id === managerId ? "border-indigo-600 bg-indigo-50 text-indigo-800" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              {m.name}
              {m.own && <span className="ml-2 text-xs font-normal text-slate-500">own setting</span>}
            </Link>
          ))}
        </nav>
      )}

      <div className="mt-5 rounded-xl border border-slate-200 bg-white p-5">
        {scope ? (
          <AutomationSetting key={managerId ?? "default"} managerId={managerId} own={own} />
        ) : (
          <p className="text-sm text-slate-600">Your login is not linked to the Trontek team yet. Please contact iTarang.</p>
        )}
      </div>
    </main>
  );
}
