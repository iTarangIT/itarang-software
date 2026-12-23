/**
 * Performance against targets, per sales executive and month (23 Dec 2026), and the
 * incentive given for it. A sales manager sees their own team; Trontek management and
 * iTarang see everyone and may assign the incentive.
 */
import { Download } from "lucide-react";

import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { INCENTIVE_RELEASE_ROLES, inr } from "@/lib/trontek/incentiveRules";
import { trontekScopeFor } from "@/lib/trontek/scope";
import { currentMonth, monthLabel, REPORT_MONTH, targetReport } from "@/lib/trontek/targetReport";
import { rewardForViewer } from "@/lib/trontek/targetReportRules";
import TargetTabs from "../TargetTabs";
import ReportTable from "./ReportTable";

export const dynamic = "force-dynamic";
export const metadata = { title: "Trontek target report" };

export default async function TrontekTargetReportPage({ searchParams }: { searchParams: Promise<Record<string, string | string[]>> }) {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const asked = (await searchParams).month;
  const month = typeof asked === "string" && REPORT_MONTH.test(asked) ? asked : currentMonth();
  const scope = await trontekScopeFor(user);
  const report = scope ? await targetReport(scope, month) : null;
  const canAssign = (INCENTIVE_RELEASE_ROLES as readonly string[]).includes((user.role ?? "").toLowerCase());
  const rows = (report?.rows ?? []).map((r) => ({ ...r, reward: r.reward && rewardForViewer(r.reward, user.role) }));
  const cards: Array<[string, string]> = [
    ["Sales executives with targets", String(rows.length)],
    ["Achieved all targets", String(rows.filter((r) => r.result === "achieved").length)],
    ["Achieved some targets", String(rows.filter((r) => r.result === "partly").length)],
    ["Incentives given", inr(rows.reduce((n, r) => n + Math.round((r.reward?.amount ?? 0) * 100), 0) / 100)],
  ];

  return (
    <main className="mx-auto max-w-[1500px] space-y-5 p-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Targets</h1>
        <p className="mt-1 text-sm text-slate-500">
          What each sales executive achieved against the targets they were sent for {monthLabel(month)}
          {report && !report.monthOver ? ", so far" : ""}.
          {canAssign ? " Once a target is achieved you can give an incentive." : ""}
        </p>
      </div>
      <TargetTabs active="report" />

      <div className="flex flex-wrap items-end justify-between gap-3">
        <form className="flex items-end gap-2">
          <label className="text-xs font-semibold text-slate-500">
            Month
            <input type="month" name="month" defaultValue={month} required className="mt-1 block rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900" />
          </label>
          <button className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white">Show</button>
        </form>
        {rows.length > 0 && (
          <a
            href={`/api/trontek/target-report?month=${month}`}
            className="inline-flex items-center gap-2 rounded-lg bg-[#0047AB] px-4 py-2 text-sm font-semibold text-white hover:bg-[#003a8c]"
          >
            <Download className="h-4 w-4" aria-hidden /> Download CSV
          </a>
        )}
      </div>

      {!report ? (
        <p className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
          Your login is not linked to a Trontek team yet. Please ask iTarang to check it.
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
          No targets have been sent to a sales executive for {monthLabel(month)}.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {cards.map(([label, value]) => (
              <div key={label} className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs font-semibold text-slate-500">{label}</div>
                <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{value}</div>
              </div>
            ))}
          </div>
          {canAssign && !report.rewardsReady && (
            <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              Incentives for targets cannot be saved on this environment yet. Please ask iTarang to finish the setup (E-413).
            </p>
          )}
          <ReportTable rows={rows} month={month} monthName={monthLabel(month)} canAssign={canAssign && report.rewardsReady} />
        </>
      )}
    </main>
  );
}
