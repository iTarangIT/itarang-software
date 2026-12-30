"use client";

// The "Tracking" tab on the KYC review page of an Other/Self Finance lead:
// where the file is now, then every step with date, time and who did it.

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { ITARANG_TEAM } from "@/lib/kyc/kycEventText";
import { sideOf, type NowAt, type TrackEvent, type TrackSide, type TrackTone } from "@/lib/other-finance/tracking-rules";
import { api, Skeleton } from "./admin-ui";

type Tracking = { applies: boolean; file_no: string | null; now: NowAt | null; events: TrackEvent[]; missing: string[] };
type Filter = "all" | TrackSide;

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: "all", label: "All" },
  { id: "dealer", label: "Dealer" },
  { id: "customer", label: "Customer" },
  { id: "itarang", label: "iTarang" },
  { id: "system", label: "Automatic" },
];

const SIDE_CHIP: Record<TrackSide, [string, string]> = {
  dealer: ["Dealer", "bg-blue-50 text-blue-700"],
  customer: ["Customer", "bg-emerald-50 text-emerald-700"],
  itarang: ["iTarang", "bg-violet-50 text-violet-700"],
  system: ["Automatic", "bg-gray-100 text-gray-600"],
};
const DOT: Record<TrackTone, string> = { good: "bg-emerald-500", bad: "bg-red-500", wait: "bg-amber-500", info: "bg-gray-400" };
const WAITING: Record<NowAt["waitingOn"], string> = { dealer: "Dealer's turn", customer: "Customer's turn", itarang: "iTarang's turn", nobody: "" };
const ROLE: Record<string, string> = { admin: "Admin", sales_head: "Sales Head", ceo: "CEO", business_head: "Business Head" };

const IST = { timeZone: "Asia/Kolkata" } as const;
const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { ...IST, weekday: "short", day: "2-digit", month: "short", year: "numeric" });
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { ...IST, hour: "2-digit", minute: "2-digit", hour12: true });

function person(e: TrackEvent): string | null {
  if (e.actorType === "system" || e.actorType === "customer") return null;
  if (e.actorType === "house") return `${e.byName ?? "Someone"} (iTarang house)`;
  if (!e.byName || e.byName === ITARANG_TEAM) return e.byName;
  const role = ROLE[(e.byRole ?? "").toLowerCase()];
  return role && role !== e.byName ? `${e.byName} (${role})` : e.byName;
}

export default function OtherFinanceTracking({ leadId }: { leadId: string }) {
  const [d, setD] = useState<Tracking | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");

  const load = useCallback(async () => {
    setLoading(true);
    const r = await api<Tracking>(`/api/admin/other-finance/by-lead/${encodeURIComponent(leadId)}/tracking`);
    setLoading(false);
    if (r.ok) {
      setD(r.data);
      setError(null);
    } else setError(r.message);
  }, [leadId]);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const matches = (e: TrackEvent, f: Filter) => f === "all" || sideOf(e) === f || (f === "customer" && e.customerStep);
  const groups: Array<{ day: string; events: TrackEvent[] }> = [];
  for (const e of d?.events ?? []) {
    if (!matches(e, filter)) continue;
    const k = day(e.at);
    if (groups.at(-1)?.day !== k) groups.push({ day: k, events: [] });
    groups.at(-1)!.events.push(e);
  }

  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-base font-bold text-gray-900">Tracking</h3>
        {d?.file_no && <span className="font-mono text-xs font-semibold text-gray-500">{d.file_no}</span>}
        <button type="button" onClick={() => void load()} disabled={loading} className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
        </button>
      </div>

      {error && (
        <p role="alert" className="mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
          The tracking could not be loaded: {error}
        </p>
      )}
      {!d && !error && <Skeleton rows={6} className="mt-4" />}

      {d && (
        <>
          {d.now && (
            <div className="mt-4 rounded-xl bg-gray-50 px-4 py-3">
              <p className="text-xs font-semibold text-gray-500">Now</p>
              <p className="mt-0.5 text-sm font-bold text-gray-900">
                {d.now.text}
                {WAITING[d.now.waitingOn] && <span className="ml-2 inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">{WAITING[d.now.waitingOn]}</span>}
              </p>
            </div>
          )}

          {d.missing.length > 0 && (
            <p className="mt-3 flex items-center gap-2 text-sm text-amber-800">
              <AlertTriangle className="h-4 w-4 shrink-0" /> Some steps could not be read ({d.missing.join(", ")}), so this list is not complete.
            </p>
          )}

          <div className="mt-4 flex flex-wrap gap-2">
            {FILTERS.map((f) => (
              <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold ${filter === f.id ? "bg-teal-700 text-white" : "border border-gray-200 bg-white text-gray-600 hover:bg-gray-50"}`}>
                {f.label} <span className="tabular-nums opacity-75">{d.events.filter((e) => matches(e, f.id)).length}</span>
              </button>
            ))}
          </div>

          {groups.length === 0 && <p className="py-8 text-center text-sm text-gray-500">No steps here yet.</p>}
          {groups.map((g) => (
            <div key={g.day} className="mt-5">
              <h4 className="mb-1 text-xs font-bold text-gray-500">{g.day}</h4>
              <ol>
                {g.events.map((e, i) => {
                  const [label, chip] = SIDE_CHIP[sideOf(e)];
                  const by = person(e);
                  return (
                    <li key={`${e.at}:${i}`} className="grid grid-cols-[4.75rem_0.75rem_minmax(0,1fr)] gap-x-2 border-b border-gray-100 py-2.5 last:border-0">
                      <time dateTime={e.at} className="whitespace-nowrap text-xs leading-5 tabular-nums text-gray-500">{time(e.at)}</time>
                      <span aria-hidden className={`mt-1.5 h-2 w-2 rounded-full ${DOT[e.tone]}`} />
                      <div className="min-w-0 sm:flex sm:items-start sm:justify-between sm:gap-4">
                        <p className="break-words text-sm leading-5 text-gray-900">{e.line}</p>
                        <p className="mt-1 flex shrink-0 flex-wrap items-center gap-1.5 text-xs text-gray-600 sm:mt-0 sm:max-w-64 sm:justify-end">
                          {by && <span>{by}</span>}
                          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${chip}`}>{label}</span>
                          {e.channel === "whatsapp" && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">WhatsApp</span>}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </div>
          ))}
        </>
      )}
    </section>
  );
}
