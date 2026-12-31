"use client";

import { useMemo } from "react";
import Link from "next/link";
import { ACTION_LABEL, PJP_ACTIONS, PURPOSE_LABEL, SOURCE_LABEL, STATUS_LABEL, changeDetail } from "@/lib/pjp/pjpRules";
import type { TrackingFilters, TrackingPerson, TrackingRow } from "@/lib/pjp/pjpTrackingRules";
import { TapSelect } from "@/components/asm-mobile/fields";
import { Chip } from "@/components/asm-mobile/kit";
import { useAsmMobile } from "@/components/asm-mobile/useAsmMobile";
import { TeamCards, TeamFilterRow } from "../TeamMobile";
import { DateRange, DownloadLink, Shell, dayLabel, selectCls, td, th, useQueryState, useTeamFetch } from "../TeamViews";

const whenLabel = (iso: string) =>
    new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

type Resp = { rows: TrackingRow[]; truncated: boolean; filters: TrackingFilters; people: TrackingPerson[]; all: boolean; me: string };

export function PjpTrackingView({ me, isAsm }: { me: string; isAsm: boolean }) {
    const phone = useAsmMobile();
    const q = useQueryState();
    const query = useMemo(() => q.sp.toString(), [q.sp]);
    const { data, error, loading } = useTeamFetch<Resp>(`/api/pjp/tracking${query ? `?${query}` : ""}`);
    const f = data?.filters;
    const rows = data?.rows ?? [];
    const people = data?.people ?? [];
    // One person in scope (the ASM's own plan): no picker to show.
    const showPeople = people.length > 1 || (people.length === 1 && people[0]!.id !== me);
    const dateBy = q.get("dateBy") === "changed" ? "changed" : "planned";
    const fields = (
        <>
                <label className="text-xs text-gray-600">
                    <span className="block">Dates are</span>
                    <TapSelect className={selectCls} value={dateBy} onChange={(e) => q.set({ dateBy: e.target.value, from: "", to: "" })}>
                        <option value="planned">the planned visit day</option>
                        <option value="changed">when the change was made</option>
                    </TapSelect>
                </label>
                {f ? <DateRange q={q} from={f.from} to={f.to} label={dateBy === "changed" ? "Changed between" : "Planned day between"} /> : null}
                {showPeople ? (
                    <label className="text-xs text-gray-600">
                        <span className="block">ASM</span>
                        <TapSelect className={selectCls} value={q.get("member")} onChange={(e) => q.set({ member: e.target.value })}>
                            <option value="">All ASMs</option>
                            {people.map((p) => (
                                <option key={p.id} value={p.id}>
                                    {p.id === me ? `${p.name} (me)` : p.name}
                                </option>
                            ))}
                        </TapSelect>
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
                    <TapSelect className={selectCls} value={q.get("action")} onChange={(e) => q.set({ action: e.target.value })}>
                        <option value="">Any change</option>
                        {PJP_ACTIONS.map((a) => (
                            <option key={a} value={a}>
                                {ACTION_LABEL[a]}
                            </option>
                        ))}
                    </TapSelect>
                </label>
                <label className="text-xs text-gray-600">
                    <span className="block">Channel</span>
                    <TapSelect className={selectCls} value={q.get("source")} onChange={(e) => q.set({ source: e.target.value })}>
                        <option value="">Any</option>
                        <option value="crm">Web</option>
                        <option value="whatsapp">WhatsApp</option>
                        <option value="auto">System</option>
                    </TapSelect>
                </label>
        </>
    );
    if (phone) {
        const keys = ["from", "to", "member", "q", "action", "source", "dateBy"];
        return (
            <div className="grid gap-3.5">
                <TeamFilterRow active={keys.filter((k) => q.get(k)).length} onClear={() => q.set(Object.fromEntries(keys.map((k) => [k, ""])))} csvHref={`/api/pjp/tracking?${query}${query ? "&" : ""}format=csv`}>
                    {fields}
                </TeamFilterRow>
                <TeamCards loading={loading} error={error} count={rows.length} truncated={data?.truncated} empty="No PJP changes match these filters.">
                    {rows.map((r) => {
                        const detail = changeDetail(r.action, r.old_data, r.new_data);
                        const name = r.dealer_name ?? (r.entity_type === "pjp_plan" ? "Week plan" : "Dealer");
                        return (
                            <article key={r.id} className="m-k">
                                <p className="m-mu">
                                    {whenLabel(r.created_at)} · {r.performed_by_name ?? (r.source === "auto" ? "system" : "—")} · {SOURCE_LABEL[r.source ?? ""] ?? r.source ?? "—"}
                                </p>
                                <p className="mt-1 font-bold">{ACTION_LABEL[r.action] ?? r.action}</p>
                                {detail ? <p>{detail}</p> : null}
                                <p className="mt-1.5">
                                    {r.dealer_lead_id ? (
                                        <Link href={`/leads/${r.dealer_lead_id}`} className="font-semibold text-[#0b72a8]">
                                            {name}
                                        </Link>
                                    ) : (
                                        <b>{name}</b>
                                    )}
                                    {r.planned_date ? (
                                        <span className="m-mu">
                                            {" · "}
                                            {isAsm ? <Link href={`/asm/pjp?week=${r.planned_date}`}>planned {dayLabel(r.planned_date)}</Link> : `planned ${dayLabel(r.planned_date)}`}
                                        </span>
                                    ) : null}
                                </p>
                                <span className="m-cs mt-2">
                                    {showPeople && r.owner_name ? <Chip tone="sky">{r.owner_name}</Chip> : null}
                                    {r.plan_status ? <Chip>Now: {STATUS_LABEL[r.plan_status as keyof typeof STATUS_LABEL] ?? r.plan_status}</Chip> : r.entity_type === "pjp_stop" ? <Chip>Removed</Chip> : null}
                                    {r.plan_status && r.purpose ? <Chip>{PURPOSE_LABEL[r.purpose as keyof typeof PURPOSE_LABEL] ?? r.purpose}</Chip> : null}
                                </span>
                            </article>
                        );
                    })}
                </TeamCards>
            </div>
        );
    }
    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-200 bg-white p-3">
                {fields}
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
