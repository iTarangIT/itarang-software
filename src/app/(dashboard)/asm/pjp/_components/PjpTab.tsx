"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRightLeft, CheckCircle2, ChevronLeft, ChevronRight, Flag, History, Lock, Plus, Send, Undo2, X } from "lucide-react";
import { STATUS_LABEL, type TransferRequestStatus } from "@/lib/leads/transferRequestRules";
import {
    LOCK_MESSAGE,
    OFF_REASONS,
    OFF_REASON_LABEL,
    PAST_MESSAGE,
    PURPOSE_LABEL,
    REVIEW_LABEL,
    addDays,
    canSubmitWeek,
    dayName,
    weekLabel,
    weekOf,
    type DayFlag,
    type OffReason,
    type PjpPurpose,
} from "@/lib/pjp/pjpRules";
import { ApiError, api, type EnrichedDay, type EnrichedStop, type StopRow, type Suggestion, type WeekDay, type WeekResponse } from "./pjpClient";
import { Chip, FilterChip, IconButton, Loading, MTop } from "@/components/asm-mobile/kit";
import { useAsmMobile } from "@/components/asm-mobile/useAsmMobile";
import { StopCard } from "./StopCard";
import { AddStopSheet, type Prefill } from "./AddStopSheet";
import { StopActionsSheet } from "./StopActionsSheet";
import { HistoryDrawer } from "./HistoryDrawer";
import { Sheet } from "./Sheet";

type SheetState =
    | { kind: "add"; date?: string | null; prefill?: Prefill | null }
    | { kind: "actions"; stop: EnrichedStop }
    | { kind: "off"; date: string }
    | { kind: "history" }
    | null;

/**
 * One component, two layouts at the 640 px Tailwind `sm` breakpoint: six-day
 * grid on the desktop, day strip + bottom sheets on the phone. Everything the
 * ASM does goes through /api/pjp/*, which holds the lock and the audit trail.
 */
export function PjpTab({
    canEdit,
    todayIst,
    initialWeek,
    me,
    owner,
    people,
}: {
    canEdit: boolean;
    todayIst: string;
    initialWeek: string;
    /** The viewer. */
    me: string;
    /** Whose plan is on screen (5 Dec: a team member's, read only, or the viewer's own). */
    owner: string;
    /** The member picker: the viewer + the ASMs with a plan in their team scope. */
    people: Array<{ id: string; name: string }>;
}) {
    const phone = useAsmMobile();
    const router = useRouter();
    const sp = useSearchParams();
    const qc = useQueryClient();
    const [weekStart, setWeekStart] = useState(initialWeek);
    const [day, setDay] = useState<string>(() => (weekOf(todayIst).start === initialWeek ? todayIst : initialWeek));
    const [sheet, setSheet] = useState<SheetState>(null);
    const viewingOther = owner !== me;
    const ownerQs = viewingOther ? `&owner=${encodeURIComponent(owner)}` : "";

    const q = useQuery({
        queryKey: ["pjp-week", weekStart, owner],
        queryFn: () => api<WeekResponse>(`/api/pjp/week?start=${weekStart}${ownerQs}`),
        retry: false,
    });
    const refresh = () => qc.invalidateQueries({ queryKey: ["pjp-week"] });

    // E-402 — the "Transfer approved" bell opens /asm/pjp?add_lead=<id>&name=…:
    // straight into Add stop with that lead picked.
    const addLead = sp.get("add_lead");
    const addLeadName = sp.get("name");
    useEffect(() => {
        if (!addLead || !canEdit) return;
        setSheet({ kind: "add", prefill: { kind: "lead", id: addLead, name: addLeadName || "Lead" } });
        router.replace("/asm/pjp");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [addLead]);

    // The phone's "Add a PJP stop" quick action: /asm/pjp?add=1.
    const addNow = sp.get("add") === "1";
    useEffect(() => {
        if (!addNow) return;
        if (canEdit) setSheet({ kind: "add", date: todayIst });
        router.replace("/asm/pjp");
    }, [addNow, canEdit, todayIst, router]);

    function goWeek(start: string) {
        setWeekStart(start);
        setDay(weekOf(todayIst).start === start ? todayIst : start);
        router.replace(`/asm/pjp?week=${start}${ownerQs}`);
    }

    // 5 Dec — team PJP: the page re-renders for the picked member (edit rights come from the server).
    function goOwner(id: string) {
        router.push(id === me ? `/asm/pjp?week=${weekStart}` : `/asm/pjp?week=${weekStart}&owner=${encodeURIComponent(id)}`);
    }

    const data = q.data;
    const days = data?.days ?? [];
    const selected = useMemo(() => days.find((d) => d.date === day) ?? days[0], [days, day]);
    const empty = days.every((d) => d.stops.length === 0);

    async function checkin(stop: StopRow) {
        try {
            const { url } = await api<{ url: string }>(`/api/pjp/checkin-url?stop=${stop.id}`);
            router.push(url);
        } catch (e) {
            toast.error((e as Error).message);
        }
    }

    async function setOff(date: string, reason: OffReason | null) {
        try {
            await api("/api/pjp/days-off", { method: "POST", json: { date, reason } });
            toast.success(reason ? `${dayName(date)} marked ${OFF_REASON_LABEL[reason]}` : `${dayName(date)} is a working day again`);
            refresh();
            setSheet(null);
        } catch (e) {
            toast.error((e as Error).message);
        }
    }

    if (q.error) {
        const err = q.error as ApiError;
        return (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                {err.status === 503 ? "PJP is not set up on this server yet (E-401)." : err.message}
            </div>
        );
    }

    const summary = data?.summary;
    const target = data?.targets.target_per_day ?? 0;
    const lockText = (lock: WeekDay["lock"]) => (lock === "today" ? LOCK_MESSAGE : lock === "past" ? PAST_MESSAGE : null);
    // 5 Dec: a stop can be added to today (a closed shop → another one); only a past day refuses.
    const addDisabledReason = selected ? (selected.lock === "past" ? lockText(selected.lock) : selected.off ? "Day is Off – unmark it first." : null) : null;

    const sheets = (
        <>
            <AddStopSheet
                open={sheet?.kind === "add"}
                onClose={() => setSheet(null)}
                days={days}
                suggestions={data?.suggestions ?? []}
                initialDate={sheet?.kind === "add" ? (sheet.date ?? (selected?.lock === "open" ? selected.date : null)) : null}
                prefill={sheet?.kind === "add" ? (sheet.prefill ?? null) : null}
                onSaved={refresh}
            />
            {sheet?.kind === "actions" ? (
                <StopActionsSheet
                    stop={sheet.stop}
                    lock={days.find((d) => d.date === sheet.stop.planned_date)?.lock ?? "open"}
                    days={days}
                    canEdit={canEdit}
                    reportEnabled={data?.review_enabled ?? false}
                    onClose={() => setSheet(null)}
                    onChanged={refresh}
                />
            ) : null}
            <HistoryDrawer open={sheet?.kind === "history"} onClose={() => setSheet(null)} weekStart={weekStart} owner={viewingOther ? owner : null} />
            <Sheet open={sheet?.kind === "off"} onClose={() => setSheet(null)} title={sheet?.kind === "off" ? `Mark ${dayName(sheet.date)} off` : ""}>
                <div className="space-y-2">
                    {OFF_REASONS.map((r) => (
                        <button
                            key={r}
                            type="button"
                            onClick={() => sheet?.kind === "off" && setOff(sheet.date, r)}
                            className="flex min-h-[44px] w-full items-center rounded-md border border-gray-200 px-3 text-left text-sm font-medium text-gray-800 hover:bg-gray-50"
                        >
                            {OFF_REASON_LABEL[r]}
                        </button>
                    ))}
                </div>
            </Sheet>
        </>
    );

    if (phone) {
        const thisWeek = weekOf(todayIst).start;
        const live = selected?.stops.filter((s) => s.plan_status !== "rescheduled").length ?? 0;
        return (
            <div className="grid gap-3.5">
                <MTop
                    title={weekLabel(weekStart)}
                    sub={data ? `${data.targets.planned} of ${data.targets.target_week} planned${summary ? ` · ${summary.verified} verified` : ""}` : undefined}
                    right={
                        <>
                            <IconButton icon={History} label="Plan history" onClick={() => setSheet({ kind: "history" })} />
                            {canEdit ? <IconButton icon={Plus} label="Add stop" onClick={() => setSheet({ kind: "add", date: addDisabledReason ? null : selected?.date })} /> : null}
                        </>
                    }
                >
                    {days.length > 0 ? (
                        <div className="m-strip" role="group" aria-label="Day">
                            {days.map((d) => {
                                const n = d.stops.filter((s) => s.plan_status !== "rescheduled").length;
                                const on = d.date === selected?.date;
                                return (
                                    <button key={d.date} type="button" className={on ? "on" : ""} aria-pressed={on} aria-label={`${dayName(d.date)} ${Number(d.date.slice(8))}, ${d.off ? "off" : `${n} stops`}`} onClick={() => setDay(d.date)}>
                                        {dayName(d.date).slice(0, 3)}
                                        <b>{Number(d.date.slice(8))}</b>
                                        {d.off ? (
                                            "Off"
                                        ) : (
                                            <u className={target > 0 && n < target ? "lo" : ""}>
                                                <i style={{ width: `${target > 0 ? Math.min(100, (n / target) * 100) : n ? 100 : 0}%` }} />
                                            </u>
                                        )}
                                    </button>
                                );
                            })}
                        </div>
                    ) : null}
                </MTop>
                <div className="m-hs">
                    <FilterChip onClick={() => goWeek(addDays(weekStart, -7))} aria-label="Previous week">
                        <ChevronLeft className="h-4 w-4" /> Last week
                    </FilterChip>
                    {thisWeek !== weekStart ? <FilterChip onClick={() => goWeek(thisWeek)}>This week</FilterChip> : null}
                    <FilterChip onClick={() => goWeek(addDays(weekStart, 7))} aria-label="Next week">
                        Next week <ChevronRight className="h-4 w-4" />
                    </FilterChip>
                </div>
                {people.length > 1 || viewingOther ? (
                    <select value={owner} onChange={(e) => goOwner(e.target.value)} aria-label="Whose plan">
                        {people.map((p) => (
                            <option key={p.id} value={p.id}>
                                {p.id === me ? `${p.name} (me)` : p.name}
                            </option>
                        ))}
                    </select>
                ) : null}
                {q.isLoading ? <Loading /> : null}
                {canEdit ? <TransferRequestsNote onAdd={(p) => setSheet({ kind: "add", prefill: p })} /> : null}
                {data && canEdit && data.suggestions.length > 0 ? <SuggestionsCard rows={data.suggestions} onAdd={(s) => setSheet({ kind: "add", prefill: s })} /> : null}
                {data && !canEdit && empty ? <p className="m-empty">No plan for this week yet.</p> : null}
                {data && selected ? (
                    <>
                        <div className="m-row">
                            <h2 className="m-h3">
                                {selected.off ? "Day off" : selected.lock === "today" ? "Today" : `${dayName(selected.date)} ${Number(selected.date.slice(8))}`}{" "}
                                {selected.off ? null : <span className="m-mu font-medium">{target > 0 ? `${live} of ${target} stops` : `${live} stops`}</span>}
                            </h2>
                            {selected.lock === "today" && canEdit ? (
                                <Chip tone="amber">
                                    <Lock className="h-3 w-3" /> Can&apos;t move stops
                                </Chip>
                            ) : selected.lock === "past" ? (
                                <Chip tone="em">Done</Chip>
                            ) : null}
                        </div>
                        {selected.off ? (
                            <div className="m-k text-center">
                                <p className="py-4 text-base">{OFF_REASON_LABEL[selected.off.reason as OffReason] ?? selected.off.reason}</p>
                                {canEdit && selected.lock === "open" ? (
                                    <button type="button" className="m-tx" onClick={() => void setOff(selected.date, null)}>
                                        Make it a working day
                                    </button>
                                ) : null}
                            </div>
                        ) : null}
                        {selected.stops.map((s) => (
                            <StopCard key={s.id} stop={s} lock={selected.lock} canEdit={canEdit} onCheckin={checkin} onMore={(x) => setSheet({ kind: "actions", stop: x })} />
                        ))}
                        {!selected.off && selected.stops.length === 0 ? <p className="m-empty !py-6">{selected.lock === "past" ? "Nothing was planned." : "No stops yet."}</p> : null}
                        {canEdit && !addDisabledReason ? (
                            <button type="button" className="m-b fw" onClick={() => setSheet({ kind: "add", date: selected.date })}>
                                <Plus /> Add stop
                            </button>
                        ) : null}
                        {canEdit && !selected.off && selected.lock === "open" && !selected.stops.some((s) => s.plan_status === "planned") ? (
                            <button type="button" className="m-tx" onClick={() => setSheet({ kind: "off", date: selected.date })}>
                                Mark this day off
                            </button>
                        ) : null}
                    </>
                ) : null}
                {data ? <ReviewBar data={data} weekStart={weekStart} todayIst={todayIst} canEdit={canEdit} onChanged={refresh} /> : null}
                {sheets}
            </div>
        );
    }

    return (
        <div className="space-y-4 pb-24 sm:pb-0">
            {/* Week header */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gray-200 bg-white px-3 py-2 shadow-sm">
                <div className="flex items-center gap-1">
                    <button type="button" onClick={() => goWeek(addDays(weekStart, -7))} className="rounded-md p-2 hover:bg-gray-100" aria-label="Previous week">
                        <ChevronLeft className="h-5 w-5" />
                    </button>
                    <div className="min-w-[8rem] text-center">
                        <div className="text-sm font-semibold text-gray-900">{weekLabel(weekStart)}</div>
                        <div className="text-[11px] text-gray-500">
                            {data?.plan ? (data.plan.status === "completed" ? "Closed" : "Active") : "No plan yet"}
                            {summary
                                ? ` · ${summary.planned} planned · ${summary.verified} verified${summary.adherence_pct !== null ? ` · ${summary.adherence_pct}%` : ""}`
                                : ""}
                        </div>
                    </div>
                    <button type="button" onClick={() => goWeek(addDays(weekStart, 7))} className="rounded-md p-2 hover:bg-gray-100" aria-label="Next week">
                        <ChevronRight className="h-5 w-5" />
                    </button>
                    {weekOf(todayIst).start !== weekStart ? (
                        <button
                            type="button"
                            onClick={() => goWeek(weekOf(todayIst).start)}
                            className="ml-1 rounded-md border border-gray-200 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                        >
                            This week
                        </button>
                    ) : null}
                </div>
                <div className="flex items-center gap-2">
                    {people.length > 1 || viewingOther ? (
                        <label className="text-xs text-gray-600">
                            <span className="sr-only">Whose plan</span>
                            <select
                                value={owner}
                                onChange={(e) => goOwner(e.target.value)}
                                className="min-h-[36px] rounded-md border border-gray-200 bg-white px-2 py-1 text-xs font-medium text-gray-800"
                                aria-label="Whose plan"
                            >
                                {people.map((p) => (
                                    <option key={p.id} value={p.id}>
                                        {p.id === me ? `${p.name} (me)` : p.name}
                                    </option>
                                ))}
                            </select>
                        </label>
                    ) : null}
                    <button
                        type="button"
                        onClick={() => setSheet({ kind: "history" })}
                        className="inline-flex items-center gap-1 rounded-md border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                    >
                        <History className="h-3.5 w-3.5" /> History
                    </button>
                    {canEdit ? (
                        <button
                            type="button"
                            onClick={() => setSheet({ kind: "add" })}
                            className="hidden items-center gap-1 rounded-md bg-brand-sky px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 sm:inline-flex"
                        >
                            <Plus className="h-4 w-4" /> Add stop
                        </button>
                    ) : null}
                </div>
            </div>

            {q.isLoading ? <div className="h-40 animate-pulse rounded-xl bg-gray-100" /> : null}

            {/* E-403 — target vs planned, new vs repeat, and the review loop */}
            {data ? <ReviewBar data={data} weekStart={weekStart} todayIst={todayIst} canEdit={canEdit} onChanged={refresh} /> : null}

            {canEdit ? <TransferRequestsNote onAdd={(p) => setSheet({ kind: "add", prefill: p })} /> : null}

            {/* Suggestions (empty week only) */}
            {data && canEdit && data.suggestions.length > 0 ? (
                <SuggestionsCard rows={data.suggestions} onAdd={(s) => setSheet({ kind: "add", prefill: s })} />
            ) : null}
            {data && !canEdit && empty ? <p className="text-sm text-gray-500">No plan for this week yet. PJP is planned by the ASM in their own login.</p> : null}

            {/* Desktop: six-day grid */}
            {data ? (
                <div className="hidden gap-3 sm:grid sm:grid-cols-3 lg:grid-cols-6">
                    {days.map((d) => (
                        <DayColumn
                            key={d.date}
                            d={d}
                            target={target}
                            canEdit={canEdit}
                            onAdd={() => setSheet({ kind: "add", date: d.date })}
                            onOff={() => setSheet({ kind: "off", date: d.date })}
                            onWorking={() => setOff(d.date, null)}
                            onCheckin={checkin}
                            onMore={(s) => setSheet({ kind: "actions", stop: s })}
                        />
                    ))}
                </div>
            ) : null}

            {/* Phone: day strip + one day */}
            {data && selected ? (
                <div className="sm:hidden">
                    <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
                        {days.map((d) => {
                            const active = d.date === selected.date;
                            return (
                                <button
                                    key={d.date}
                                    type="button"
                                    onClick={() => setDay(d.date)}
                                    className={`flex min-w-[3.6rem] flex-col items-center rounded-lg border px-2 py-1.5 text-xs ${
                                        active
                                            ? "border-brand-sky bg-sky-50 text-sky-900"
                                            : d.off
                                              ? "border-dashed border-gray-300 bg-gray-50 text-gray-500"
                                              : "border-gray-200 bg-white text-gray-700"
                                    } ${d.lock === "past" ? "opacity-70" : ""}`}
                                >
                                    <span className="font-medium">{dayName(d.date)}</span>
                                    <span className="text-[11px]">{d.date.slice(8)}</span>
                                    <span className="mt-0.5 flex items-center gap-0.5 text-[10px] text-gray-500">
                                        {d.lock === "today" ? <Lock className="h-3 w-3" /> : null}
                                        {d.off ? "Off" : `${d.stops.length}`}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                    <DayPanel
                        d={selected}
                        target={target}
                        canEdit={canEdit}
                        onCheckin={checkin}
                        onMore={(s) => setSheet({ kind: "actions", stop: s })}
                        onOff={() => setSheet({ kind: "off", date: selected.date })}
                        onWorking={() => setOff(selected.date, null)}
                    />
                    {canEdit ? (
                        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-gray-200 bg-white/95 p-3 backdrop-blur sm:hidden">
                            {addDisabledReason ? <p className="mb-1 text-center text-[11px] text-amber-700">{addDisabledReason}</p> : null}
                            <button
                                type="button"
                                disabled={Boolean(addDisabledReason)}
                                onClick={() => setSheet({ kind: "add", date: selected.date })}
                                className="inline-flex min-h-[48px] w-full items-center justify-center gap-1.5 rounded-lg bg-brand-sky px-4 text-sm font-semibold text-white disabled:bg-gray-300"
                            >
                                <Plus className="h-4 w-4" /> Add stop · {dayName(selected.date)}
                            </button>
                        </div>
                    ) : null}
                </div>
            ) : null}

            {sheets}
        </div>
    );
}

function DayHeader({ d, target = 0 }: { d: WeekDay & { flag?: DayFlag }; target?: number }) {
    const live = d.stops.filter((s) => s.plan_status !== "rescheduled").length;
    // E-403 (9): red flag when a working day carries fewer stops than the daily target.
    const short = !d.off && target > 0 && (d.flag === "short" || d.flag === "none" || (d.flag === undefined && live < target));
    return (
        <div className="flex items-center justify-between">
            <div className="flex items-center gap-1">
                <span className={`text-sm font-semibold ${d.lock === "today" ? "text-sky-900" : "text-gray-900"}`}>{dayName(d.date)}</span>
                <span className="text-xs text-gray-500">{d.date.slice(8)}</span>
                {target > 0 && !d.off ? (
                    <span
                        className={`ml-1 inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium ${short ? "bg-rose-100 text-rose-700" : "bg-emerald-50 text-emerald-700"}`}
                        title={short ? `Below the daily target of ${target} visits` : `Meets the daily target of ${target} visits`}
                    >
                        {short ? <Flag className="h-3 w-3" /> : null}
                        {live}/{target}
                    </span>
                ) : null}
            </div>
            {d.lock === "today" ? (
                <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800" title={LOCK_MESSAGE}>
                    <Lock className="h-3 w-3" /> Today
                </span>
            ) : d.lock === "past" ? (
                <span className="text-[10px] text-gray-400">done</span>
            ) : null}
        </div>
    );
}

type DayBodyProps = {
    d: EnrichedDay;
    /** E-403: visits per day the ASM should carry (0 = unknown). */
    target?: number;
    canEdit: boolean;
    onCheckin: (s: StopRow) => void;
    onMore: (s: EnrichedStop) => void;
    onOff: () => void;
    onWorking: () => void;
    onAdd?: () => void;
};

function DayBody({ d, canEdit, onCheckin, onMore, onOff, onWorking, onAdd }: DayBodyProps) {
    const planned = d.stops.filter((s) => s.plan_status === "planned").length;
    return (
        <>
            {d.off ? (
                <div className="rounded-md border border-dashed border-gray-300 bg-[repeating-linear-gradient(45deg,#f9fafb,#f9fafb_6px,#f3f4f6_6px,#f3f4f6_12px)] p-3 text-center text-xs text-gray-600">
                    Off · {OFF_REASON_LABEL[d.off.reason as OffReason] ?? d.off.reason}
                    {canEdit && d.lock === "open" ? (
                        <button type="button" onClick={onWorking} className="mt-1 block w-full text-[11px] font-medium text-brand-sky hover:underline">
                            Working day
                        </button>
                    ) : null}
                </div>
            ) : null}
            <div className="space-y-2">
                {d.stops.map((s) => (
                    <StopCard key={s.id} stop={s} lock={d.lock} canEdit={canEdit} onCheckin={onCheckin} onMore={onMore} />
                ))}
            </div>
            {!d.off && d.stops.length === 0 ? (
                <p className="py-3 text-center text-xs text-gray-400">{d.lock === "past" ? "Nothing planned" : "No stops yet"}</p>
            ) : null}
            {canEdit && d.lock !== "past" && !d.off ? (
                <div className="flex items-center justify-between gap-2 pt-1">
                    {onAdd ? (
                        <button type="button" onClick={onAdd} className="inline-flex items-center gap-1 text-xs font-medium text-brand-sky hover:underline">
                            <Plus className="h-3.5 w-3.5" /> Add
                        </button>
                    ) : (
                        <span />
                    )}
                    {planned === 0 && d.lock === "open" ? (
                        <button type="button" onClick={onOff} className="text-xs font-medium text-gray-500 hover:underline">
                            Mark Off
                        </button>
                    ) : null}
                </div>
            ) : null}
        </>
    );
}

function DayColumn(props: DayBodyProps & { onAdd: () => void }) {
    const { d } = props;
    return (
        <section
            className={`flex min-h-[14rem] flex-col gap-2 rounded-xl border p-2.5 ${
                d.lock === "today" ? "border-sky-300 bg-sky-50/40" : d.lock === "past" ? "border-gray-200 bg-gray-50" : "border-gray-200 bg-white"
            }`}
        >
            <DayHeader d={d} target={props.target} />
            {d.lock === "today" && props.canEdit ? <p className="text-[11px] text-amber-800">Today: check in, cancel, or add a new stop. No moving.</p> : null}
            <DayBody {...props} />
        </section>
    );
}

function DayPanel(props: Omit<DayBodyProps, "onAdd">) {
    const { d } = props;
    const verified = d.stops.filter((s) => s.plan_status === "verified").length;
    const pending = d.stops.filter((s) => s.plan_status === "planned").length;
    return (
        <section className="mt-3 space-y-2 rounded-xl border border-gray-200 bg-white p-3">
            <DayHeader d={d} target={props.target} />
            <p className="text-[11px] text-gray-500">
                {d.stops.length} stops · {verified} verified · {pending} pending
            </p>
            {d.lock === "today" && props.canEdit ? (
                <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800">
                    <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {LOCK_MESSAGE}
                </div>
            ) : null}
            <DayBody {...props} />
        </section>
    );
}

type MyRequest = { id: string; lead_id: string; dealer_name: string | null; city: string | null; status: TransferRequestStatus; from_owner_name: string | null; decided_by_name: string | null; decision_note: string | null; created_at: string };

/** E-402 — the ASM's own transfer requests: what is waiting, what was approved (add it now), what was declined. */
function TransferRequestsNote({ onAdd }: { onAdd: (p: Prefill) => void }) {
    const q = useQuery({
        queryKey: ["pjp-transfer-requests"],
        queryFn: () => api<{ enabled: boolean; rows: MyRequest[] }>("/api/leads/transfer-requests?scope=mine"),
        retry: false,
        staleTime: 30_000,
    });
    // 5 Dec — the × in the corner hides the card for the requests shown now (remembered in this
    // browser); a new request, or a decision on a pending one, brings it back.
    const DISMISS_KEY = "pjp-transfer-note-dismissed";
    const [dismissed, setDismissed] = useState<string[]>([]);
    useEffect(() => {
        try {
            setDismissed(JSON.parse(window.localStorage.getItem(DISMISS_KEY) ?? "[]") as string[]);
        } catch {
            setDismissed([]);
        }
    }, []);
    const rows = (q.data?.rows ?? [])
        .filter((r) => r.status !== "cancelled" && !dismissed.includes(`${r.id}:${r.status}`))
        .slice(0, 6);
    if (!q.data?.enabled || rows.length === 0) return null;
    const dismiss = () => {
        const next = [...dismissed, ...rows.map((r) => `${r.id}:${r.status}`)].slice(-50);
        setDismissed(next);
        try {
            window.localStorage.setItem(DISMISS_KEY, JSON.stringify(next));
        } catch {
            /* private mode — the card simply comes back next visit */
        }
    };
    const tone: Record<TransferRequestStatus, string> = {
        pending: "bg-sky-100 text-sky-800",
        approved: "bg-emerald-100 text-emerald-800",
        declined: "bg-rose-100 text-rose-700",
        cancelled: "bg-gray-100 text-gray-600",
    };
    return (
        <div className="relative rounded-xl border border-violet-200 bg-violet-50/60 p-3">
            <button
                type="button"
                onClick={dismiss}
                aria-label="Hide these transfer requests"
                title="Hide (comes back when something new happens)"
                className="absolute right-2 top-2 rounded-md p-1.5 text-violet-700 hover:bg-violet-100"
            >
                <X className="h-4 w-4" />
            </button>
            <h2 className="flex items-center gap-1.5 pr-8 text-sm font-semibold text-violet-900">
                <ArrowRightLeft className="h-4 w-4" /> Lead transfer requests
            </h2>
            <ul className="mt-2 divide-y divide-violet-100">
                {rows.map((r) => (
                    <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-sm">
                        <span className="min-w-0">
                            <span className="font-medium text-gray-900">{r.dealer_name ?? "Lead"}</span>
                            <span className="text-xs text-gray-500">
                                {r.city ? ` · ${r.city}` : ""}
                                {r.status === "pending" ? ` · with ${r.from_owner_name ?? "the owner"} — waiting for the owner, Sales Head, Admin or CEO` : ""}
                                {r.status === "approved" ? ` · approved by ${r.decided_by_name ?? "management"}` : ""}
                                {r.status === "declined" ? ` · declined by ${r.decided_by_name ?? "management"}${r.decision_note ? `: ${r.decision_note}` : ""}` : ""}
                            </span>
                        </span>
                        <span className="flex items-center gap-2">
                            <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${tone[r.status]}`}>{STATUS_LABEL[r.status]}</span>
                            {r.status === "approved" ? (
                                <button
                                    type="button"
                                    onClick={() => onAdd({ kind: "lead", id: r.lead_id, name: r.dealer_name ?? "Lead" })}
                                    className="rounded-md border border-emerald-300 bg-white px-2 py-1 text-xs font-medium text-emerald-800 hover:bg-emerald-50"
                                >
                                    Add to plan
                                </button>
                            ) : null}
                        </span>
                    </li>
                ))}
            </ul>
        </div>
    );
}

function SuggestionsCard({ rows, onAdd }: { rows: Suggestion[]; onAdd: (p: Prefill) => void }) {
    return (
        <section className="rounded-xl border border-sky-200 bg-sky-50/60 p-3">
            <h2 className="text-sm font-semibold text-sky-900">Suggested visits this week</h2>
            <p className="text-xs text-sky-800/80">Not visited last week, visits booked or due this week, and dealers not seen for 30 days — none of them on the plan yet.</p>
            <ul className="mt-2 divide-y divide-sky-100">
                {rows.slice(0, 8).map((s, i) => {
                    const kind = s.account_id ? "account" : "lead";
                    const id = s.account_id ?? s.dealer_lead_id ?? "";
                    return (
                        <li key={`${kind}:${id}:${i}`} className="flex items-center justify-between gap-2 py-1.5 text-sm">
                            <div className="min-w-0">
                                <span className="font-medium text-gray-900">{s.dealer_name}</span>
                                <span className="text-gray-600">
                                    {s.purpose ? ` · ${PURPOSE_LABEL[s.purpose as PjpPurpose]}` : ""} · {s.note}
                                </span>
                            </div>
                            {id ? (
                                <button
                                    type="button"
                                    onClick={() => onAdd({ kind, id, name: s.dealer_name, purpose: s.purpose })}
                                    className="shrink-0 rounded-md border border-sky-300 bg-white px-2 py-1 text-xs font-medium text-sky-800 hover:bg-sky-100"
                                >
                                    Add
                                </button>
                            ) : null}
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}

const REVIEW_CLASS: Record<string, string> = {
    not_submitted: "bg-gray-100 text-gray-700",
    submitted: "bg-sky-100 text-sky-800",
    approved: "bg-emerald-100 text-emerald-800",
    changes_requested: "bg-rose-100 text-rose-700",
};

/**
 * E-403 — one strip under the week header: planned vs target (8/9), new vs
 * repeat (10), and the review loop (7): the ASM submits, the manager approves
 * or sends back with a note. The plan is live regardless.
 */
function ReviewBar({ data, weekStart, todayIst, canEdit, onChanged }: { data: WeekResponse; weekStart: string; todayIst: string; canEdit: boolean; onChanged: () => void }) {
    const [busy, setBusy] = useState(false);
    const phone = useAsmMobile();
    const [sendBack, setSendBack] = useState(false);
    const [note, setNote] = useState("");
    const t = data.targets;
    const nr = data.new_repeat;
    const plan = data.plan;
    const review = plan?.review_status ?? "not_submitted";
    const stops = data.days.flatMap((d) => d.stops).filter((s) => s.plan_status !== "rescheduled").length;
    const submit = plan ? canSubmitWeek(plan, stops, data.week_end, todayIst) : ({ ok: false, reason: "Pehle kam se kam ek stop add karo." } as const);
    const shortDays = t.short_days.length + t.empty_days.length;

    async function doSubmit() {
        setBusy(true);
        try {
            await api("/api/pjp/week/submit", { method: "POST", json: { week_start: weekStart } });
            toast.success("Week submitted for review — your manager has been told.");
            onChanged();
        } catch (e) {
            toast.error((e as Error).message);
        } finally {
            setBusy(false);
        }
    }
    async function decide(action: "approved" | "changes_requested") {
        if (!plan) return;
        setBusy(true);
        try {
            await api(`/api/pjp/plans/${plan.id}/review`, { method: "POST", json: { action, note: note.trim() || null } });
            toast.success(action === "approved" ? "Plan approved" : "Plan sent back with your note");
            setSendBack(false);
            setNote("");
            onChanged();
        } catch (e) {
            toast.error((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    if (phone) {
        const canSend = canEdit && review !== "approved" && review !== "submitted";
        return (
            <section className="m-k">
                <div className="m-row">
                    <h2 className="m-h3">{canSend && data.review_enabled ? "Send the week for review" : "This week"}</h2>
                    {data.review_enabled && plan ? <Chip tone={review === "approved" ? "em" : review === "submitted" ? "sky" : review === "changes_requested" ? "rose" : "gray"}>{REVIEW_LABEL[review] ?? review}</Chip> : null}
                </div>
                <p className="m-mu mt-1">
                    {shortDays > 0 ? `${shortDays} day${shortDays === 1 ? " is" : "s are"} below ${t.target_per_day} stops. ` : ""}New {nr.new}, repeat {nr.repeat}.
                </p>
                {plan?.review_note && (review === "changes_requested" || review === "approved") ? <p className="mt-2">“{plan.review_note}”</p> : null}
                {data.review_enabled && plan && canSend ? (
                    <>
                        {submit.ok ? null : <p className="m-mu mt-2">{submit.reason}</p>}
                        <button type="button" className="m-b pr fw mt-3" disabled={busy || !submit.ok} onClick={doSubmit}>
                            <Send /> {review === "changes_requested" ? "Submit again" : "Submit week"}
                        </button>
                    </>
                ) : null}
                {data.can_review && review === "submitted" ? (
                    <div className="m-bs">
                        <button type="button" className="m-b pr" disabled={busy} onClick={() => decide("approved")}>
                            Approve
                        </button>
                        <button type="button" className="m-b rose" disabled={busy} onClick={() => setSendBack((v) => !v)}>
                            Send back
                        </button>
                    </div>
                ) : null}
                {sendBack ? (
                    <div className="mt-3 grid gap-2">
                        <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="What should change? (required)" aria-label="What should change?" />
                        <button type="button" className="m-b red" disabled={busy || note.trim().length === 0} onClick={() => decide("changes_requested")}>
                            Send
                        </button>
                    </div>
                ) : null}
            </section>
        );
    }

    return (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs shadow-sm">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-gray-700">
                <span title="Visits per working day from this month's dealer-visit target (default 4 when none is set)">
                    Target <strong>{t.target_per_day}/day</strong> · {t.working_days} working days = {t.target_week}
                </span>
                <span className={t.planned < t.target_week ? "font-medium text-rose-700" : "font-medium text-emerald-700"}>
                    Planned {t.planned}/{t.target_week}
                </span>
                {shortDays > 0 ? (
                    <span className="inline-flex items-center gap-1 rounded bg-rose-100 px-1.5 py-0.5 font-medium text-rose-700">
                        <Flag className="h-3 w-3" /> {shortDays} day{shortDays === 1 ? "" : "s"} below target
                    </span>
                ) : null}
                <span>
                    New <strong>{nr.new}</strong> ({nr.new_done} done) · Repeat <strong>{nr.repeat}</strong> ({nr.repeat_done} done)
                </span>
            </div>
            {data.review_enabled && plan ? (
                <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded px-1.5 py-0.5 font-medium ${REVIEW_CLASS[review] ?? ""}`} title={plan.review_note ? `Note: ${plan.review_note}` : undefined}>
                        {REVIEW_LABEL[review] ?? review}
                    </span>
                    {plan.review_note && (review === "changes_requested" || review === "approved") ? <span className="max-w-[18rem] truncate text-gray-600" title={plan.review_note}>“{plan.review_note}”</span> : null}
                    {canEdit && review !== "approved" && review !== "submitted" ? (
                        <button
                            type="button"
                            disabled={busy || !submit.ok}
                            title={submit.ok ? "Send this week to your manager for review" : submit.reason}
                            onClick={doSubmit}
                            className="inline-flex items-center gap-1 rounded-md bg-brand-sky px-2.5 py-1.5 font-semibold text-white disabled:bg-gray-300"
                        >
                            <Send className="h-3.5 w-3.5" /> {review === "changes_requested" ? "Submit again" : "Submit week"}
                        </button>
                    ) : null}
                    {data.can_review && review === "submitted" ? (
                        <>
                            <button type="button" disabled={busy} onClick={() => decide("approved")} className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1.5 font-semibold text-white disabled:opacity-50">
                                <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                            </button>
                            <button type="button" disabled={busy} onClick={() => setSendBack((v) => !v)} className="inline-flex items-center gap-1 rounded-md border border-rose-300 bg-white px-2.5 py-1.5 font-semibold text-rose-700 disabled:opacity-50">
                                <Undo2 className="h-3.5 w-3.5" /> Send back
                            </button>
                        </>
                    ) : null}
                    {sendBack ? (
                        <div className="flex w-full items-center gap-2">
                            <input
                                value={note}
                                onChange={(e) => setNote(e.target.value)}
                                maxLength={1000}
                                placeholder="What should change? (required)"
                                className="min-w-0 flex-1 rounded-md border border-gray-300 px-2 py-1.5 text-sm"
                            />
                            <button type="button" disabled={busy || note.trim().length === 0} onClick={() => decide("changes_requested")} className="rounded-md bg-rose-600 px-2.5 py-1.5 font-semibold text-white disabled:opacity-50">
                                Send
                            </button>
                        </div>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
