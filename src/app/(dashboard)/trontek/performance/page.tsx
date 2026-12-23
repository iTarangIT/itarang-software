/**
 * Trontek performance: counts per sales executive and per manager, for the IST
 * days picked. A manager sees their own team; management and iTarang see all.
 * The slab incentive columns show only while AUTO_INCENTIVES is on (off since 23 Dec 2026).
 */
import { Download } from "lucide-react";

import { requireRole } from "@/lib/auth-utils";
import { parseIsoDay } from "@/lib/digests/window";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { AUTO_INCENTIVES } from "@/lib/trontek/incentiveRules";
import { trontekPerformance } from "@/lib/trontek/performance";
import { METRIC_LABEL, METRICS, MONEY, rupees, type Counts } from "@/lib/trontek/performanceRollup";
import { trontekScopeFor } from "@/lib/trontek/scope";

export const dynamic = "force-dynamic";
export const metadata = { title: "Trontek performance" };

const SHOWN_MONEY = AUTO_INCENTIVES ? MONEY : [];

const field = "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";

function Cells({ c, strong, slabsReady }: { c: Counts; strong?: boolean; slabsReady: boolean }) {
  const tone = strong ? "font-semibold text-slate-900" : "text-slate-700";
  return (
    <>
      {METRICS.map((m) => (
        <td key={m} className={`px-4 py-3 text-right tabular-nums ${tone}`}>
          {c[m]}
        </td>
      ))}
      {SHOWN_MONEY.map((m, i) => (
        <td
          key={m}
          className={`px-4 py-3 text-right tabular-nums ${tone} ${i === 0 ? "border-l border-slate-200" : ""} ${m === "incentivePending" && c[m] > 0 ? "text-amber-700" : ""}`}
        >
          {slabsReady ? rupees(c[m]) : "—"}
        </td>
      ))}
    </>
  );
}

export default async function TrontekPerformancePage({ searchParams }: { searchParams: Promise<Record<string, string | string[]>> }) {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : null);
  const from = parseIsoDay(one("from"));
  const to = parseIsoDay(one("to"));
  const scope = await trontekScopeFor(user);
  const result = scope ? await trontekPerformance(scope, from, to) : null;
  const query = new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString();

  return (
    <main className="mx-auto max-w-7xl p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Performance</h1>
          <p className="mt-1 text-sm text-slate-500">
            What each sales executive brought in. iTarang verifies the dealers and customers; these are the results.
          </p>
        </div>
        {result && result.groups.length > 0 && (
          <a
            href={`/api/trontek/performance/export${query ? `?${query}` : ""}`}
            className="inline-flex items-center gap-2 rounded-lg bg-[#0047AB] px-4 py-2 text-sm font-semibold text-white hover:bg-[#003a8c]"
          >
            <Download className="h-4 w-4" aria-hidden /> Download CSV
          </a>
        )}
      </div>

      <form className="mt-5 grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-4">
        <label className="text-xs font-semibold text-slate-500">
          From
          <input type="date" name="from" defaultValue={from ?? ""} className={field} />
        </label>
        <label className="text-xs font-semibold text-slate-500">
          To
          <input type="date" name="to" defaultValue={to ?? ""} className={field} />
        </label>
        <div className="col-span-2 flex items-end gap-2">
          <button className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white">Show</button>
          {query && (
            <a href="/trontek/performance" className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700">
              All time
            </a>
          )}
        </div>
      </form>

      {!scope ? (
        <p className="mt-6 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
          Your login is not linked to a Trontek team yet. Please ask iTarang to check it.
        </p>
      ) : !result || result.groups.length === 0 ? (
        <p className="mt-6 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">No sales executive in your team yet.</p>
      ) : (
        <>
          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {METRICS.map((m) => (
              <div key={m} className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs font-semibold text-slate-500">{METRIC_LABEL[m]}</div>
                <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{result.total[m]}</div>
              </div>
            ))}
          </div>
          {AUTO_INCENTIVES && (
          <>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            {SHOWN_MONEY.map((m) => (
              <a key={m} href="/trontek/incentives" className="rounded-xl border border-slate-200 bg-white p-4 hover:border-[#0047AB]">
                <div className="text-xs font-semibold text-slate-500">{METRIC_LABEL[m]}</div>
                <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
                  {result.slabsReady ? rupees(result.total[m]) : "Slabs pending"}
                </div>
              </a>
            ))}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Earned counts dealers and files dated in the days picked (plus adjustments made then); released counts
            vouchers sent then. Pending is what is owed today.
          </p>
          </>
          )}
          <div className="mt-5 overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="min-w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">Sales executive</th>
                  {METRICS.map((m) => (
                    <th key={m} className="px-4 py-3 text-right">{METRIC_LABEL[m]}</th>
                  ))}
                  {SHOWN_MONEY.map((m, i) => (
                    <th key={m} className={`px-4 py-3 text-right ${i === 0 ? "border-l border-slate-200" : ""}`}>{METRIC_LABEL[m]}</th>
                  ))}
                </tr>
              </thead>
              {result.groups.map((g) => (
                <tbody key={g.managerId ?? "none"} className="divide-y divide-slate-100 border-t border-slate-200">
                  <tr className="bg-slate-50/60">
                    <td className="px-4 py-3 font-semibold text-slate-900">{g.managerName} · team total</td>
                    <Cells c={g.total} strong slabsReady={result.slabsReady} />
                  </tr>
                  {g.executives.map((e) => (
                    <tr key={e.id}>
                      <td className="px-4 py-3 pl-8 text-slate-700">{e.name}</td>
                      <Cells c={e} slabsReady={result.slabsReady} />
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        </>
      )}
    </main>
  );
}
