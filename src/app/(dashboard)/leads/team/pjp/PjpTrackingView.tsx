"use client";

import { useMemo } from "react";
import Link from "next/link";
import { ACTION_LABEL, PJP_ACTIONS, PURPOSE_LABEL, SOURCE_LABEL, STATUS_LABEL, changeDetail } from "@/lib/pjp/pjpRules";
import type { TrackingFilters, TrackingPerson, TrackingRow } from "@/lib/pjp/pjpTrackingRules";
import { DateRange, DownloadLink, Shell, dayLabel, selectCls, td, th, useQueryState, useTeamFetch } from "../TeamViews";

const whenLabel = (iso: string) =>
    new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

type Resp = { rows: TrackingRow[]; truncated: boolean; filters: TrackingFilters; people: TrackingPerson[]; all: boolean; me: string };

export function PjpTrackingView({ me, isAsm }: { me: string; isAsm: boolean }) {
    const q = useQueryState();
    const query = useMemo(() => q.sp.toString(), [q.sp]);
    const { data, error, loading } = useTeamFetch<Resp>(`/api/pjp/tracking${query ? `?${query}` : ""}`);
    const f = data?.filters;
    const rows = data?.rows ?? [];
    const people = data?.people ?? [];
    // One person in scope (the ASM's own plan): no picker to show.
    const showPeople = people.length > 1 || (people.length === 1 && people[0]!.id !== me);
    const dateBy = q.get("dateBy") === "changed" ? "changed" : "planned";
    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-200 bg-white p-3">
                <label className="text-xs text-gray-600">
                    <span className="block">Dates are</span>
                    <select className={selectCls} value={dateBy} onChange={(e) => q.set({ dateBy: e.target.value, from: "", to: "" })}>
                        <option value="planned">the planned visit day</option>
                        <option value="changed">when the change was made</option>
                    </select>
                </label>
                {f ? <DateRange q={q} from={f.from} to={f.to} label={dateBy === "changed" ? "Changed between" : "Planned day between"} /> : null}
                {showPeople ? (
                    <label className="text-xs text-gray-600">
                        <span className="block">ASM</span>
                        <select className={selectCls} value={q.get("member")} onChange={(e) => q.set({ member: e.target.value })}>
                            <option value="">All ASMs</option>
                            {people.map((p) => (
                                <option key={p.id} value={p.id}>
                                    {p.id === me ? `${p.name} (me)` : p.name}
                                </option>
                            ))}
                        </select>
                    </label>
                ) : null}
                <label className="text-xs text-gray-600">
                    <span className="block">Dealer / company</span>
                    <input
                        type="search"
                        className={`${selectCls} min-w-[200px]`}
                        placeholder="name contains…"
                        defaultValue={q.get("q")}
                        onKeyDown={(e) => {
                            if (e.key === "Enter") q.set({ q: (e.target as HTMLInputElement).value });
                        }}
                        onBlur={(e) => {
                            if (e.target.value !== q.get("q")) q.set({ q: e.target.value });
                        }}
                    />
                </label>
                <label className="text-xs text-gray-600">
                    <span className="block">Change</span>
                    <select className={selectCls} value={q.get("action")} onChange={(e) => q.set({ action: e.target.value })}>
                        <option value="">Any change</option>
                        {PJP_ACTIONS.map((a) => (
                            <option key={a} value={a}>
                                {ACTION_LABEL[a]}
                            </option>
                        ))}
                    </select>
                </label>
                <label className="text-xs text-gray-600">
                    <span className="block">Channel</span>
                    <select className={selectCls} value={q.get("source")} onChange={(e) => q.set({ source: e.target.value })}>
                        <option value="">Any</option>
                        <option value="crm">Web</option>
                        <option value="whatsapp">WhatsApp</option>
                        <option value="auto">System</option>
                    </select>
                </label>
                {query ? (
                    <button type="button" onClick={() => q.set({ from: "", to: "", member: "", q: "", action: "", source: "", dateBy: "" })} className="text-xs text-gray-500 underline">
                        Clear
                    </button>
                ) : null}
                <div className="ml-auto">
                    <DownloadLink href={`/api/pjp/tracking?${query}${query ? "&" : ""}format=csv`} />
                </div>
            </div>
            <Shell loading={loading} error={error} truncated={data?.truncated} count={rows.length}>
                <table className="min-w-full divide-y divide-gray-100">
                    <thead className="bg-gray-50">
                        <tr>
                            <th className={th}>Changed at</th>
                            <th className={th}>Planned day</th>
                            {showPeople ? <th className={th}>ASM</th> : null}
                            <th className={th}>Dealer</th>
                            <th className={th}>Change</th>
                            <th className={th}>By</th>
                            <th className={th}>Stop now</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                        {rows.map((r) => {
                            const detail = changeDetail(r.action, r.old_data, r.new_data);
                            const href = r.dealer_lead_id ? `/leads/${r.dealer_lead_id}` : null;
                            return (
                                <tr key={r.id} className="hover:bg-gray-50/60">
                                    <td className={`${td} whitespace-nowrap`}>{whenLabel(r.created_at)}</td>
                                    <td className={`${td} whitespace-nowrap`}>
                                        {r.planned_date ? (
                                            isAsm ? (
                                                <Link href={`/asm/pjp?week=${r.planned_date}`} className="text-emerald-700 hover:underline">
                                                    {dayLabel(r.planned_date)}
                                                </Link>
                                            ) : (
                                                dayLabel(r.planned_date)
                                            )
                                        ) : (
                                            "—"
                                        )}
                                    </td>
                                    {showPeople ? <td className={td}>{r.owner_name ?? "—"}</td> : null}
                                    <td className={td}>
                                        {href ? (
                                            <Link href={href} className="font-medium text-emerald-700 hover:underline">
                                                {r.dealer_name ?? "Lead"}
                                            </Link>
                                        ) : (
                                            <span className="font-medium text-gray-900">{r.dealer_name ?? (r.entity_type === "pjp_plan" ? "Week plan" : "—")}</span>
                                        )}
                                    </td>
                                    <td className={`${td} max-w-md`}>
                                        <div className="font-medium text-gray-900">{ACTION_LABEL[r.action] ?? r.action}</div>
                                        {detail ? <div className="text-xs text-gray-600">{detail}</div> : null}
                                    </td>
                                    <td className={`${td} whitespace-nowrap`}>
                                        {r.performed_by_name ?? (r.source === "auto" ? "system" : "—")}
                                        <div className="text-[11px] text-gray-500">{SOURCE_LABEL[r.source ?? ""] ?? r.source ?? "—"}</div>
                                    </td>
                                    <td className={`${td} whitespace-nowrap`}>
                                        {r.plan_status ? (
                                            <>
                                                {STATUS_LABEL[r.plan_status as keyof typeof STATUS_LABEL] ?? r.plan_status}
                                                {r.purpose ? <div className="text-[11px] text-gray-500">{PURPOSE_LABEL[r.purpose as keyof typeof PURPOSE_LABEL] ?? r.purpose}</div> : null}
                                            </>
                                        ) : r.entity_type === "pjp_stop" ? (
                                            <span className="text-gray-500">removed</span>
                                        ) : (
                                            "—"
                                        )}
                                    </td>
                                </tr>
                            );
                        })}
                        {!loading && rows.length === 0 && (
                            <tr>
                                <td colSpan={showPeople ? 7 : 6} className="px-3 py-8 text-center text-sm text-gray-500">
                                    No PJP changes match these filters.
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </Shell>
        </div>
    );
}
