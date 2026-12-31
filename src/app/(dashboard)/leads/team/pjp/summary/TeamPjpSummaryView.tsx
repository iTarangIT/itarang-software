"use client";

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Flag, Undo2 } from "lucide-react";
import {
    ACHIEVED_LABEL,
    OFF_REASON_LABEL,
    PURPOSE_LABEL,
    REVIEW_LABEL,
    STATUS_LABEL,
    addDays,
    dayName,
    isPurpose,
    istToday,
    shortDate,
    weekLabel,
    weekOf,
    type OffReason,
    type StopStatus,
} from "@/lib/pjp/pjpRules";
import type { EnrichedDay, EnrichedStop, TeamWeekRow } from "@/lib/pjp/pjpReview";
import { Chip, FilterChip } from "@/components/asm-mobile/kit";
import { useAsmMobile } from "@/components/asm-mobile/useAsmMobile";
import { TeamCards } from "../../TeamMobile";
import { Shell, selectCls, td, th, useQueryState, useTeamFetch } from "../../TeamViews";

type Resp = { week_start: string; today: string; rows: TeamWeekRow[]; review_enabled: boolean; all: boolean; me: string };

const REVIEW_CLASS: Record<string, string> = {
    not_submitted: "bg-gray-100 text-gray-700",
    submitted: "bg-sky-100 text-sky-800",
    approved: "bg-emerald-100 text-emerald-800",
    changes_requested: "bg-rose-100 text-rose-700",
};
const STATUS_CLASS: Record<string, string> = {
    planned: "bg-gray-100 text-gray-700",
    verified: "bg-emerald-100 text-emerald-800",
    partial: "bg-amber-100 text-amber-800",
    rescheduled: "bg-sky-100 text-sky-800",
    not_visited: "bg-rose-100 text-rose-700",
    off_plan: "bg-violet-100 text-violet-800",
};
const ACHIEVED_CLASS: Record<string, string> = { yes: "bg-emerald-100 text-emerald-800", partial: "bg-amber-100 text-amber-800", no: "bg-rose-100 text-rose-700" };

async function post(path: string, json: unknown): Promise<void> {
    const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json) });
    const body = (await res.json().catch(() => null)) as { success?: boolean; error?: { message?: string } } | null;
    if (!res.ok || body?.success === false) throw new Error(body?.error?.message ?? `Request failed (${res.status})`);
}

export function TeamPjpSummaryView({ me }: { me: string }) {
    const phone = useAsmMobile();
    const q = useQueryState();
    const today = istToday();
    const week = q.get("week") || weekOf(today).start;
    const member = q.get("member");
    const [bump, setBump] = useState(0);
    const url = `/api/pjp/team?week=${week}${member ? `&member=${encodeURIComponent(member)}` : ""}&_=${bump}`;
    const { data, error, loading } = useTeamFetch<Resp>(url);
    const rows = data?.rows ?? [];
    const [open, setOpen] = useState<string | null>(member || null);
    const refresh = () => setBump((n) => n + 1);

    const waiting = rows.filter((r) => r.plan?.review_status === "submitted").length;
    const notSubmitted = rows.filter((r) => !r.plan || r.plan.review_status === "not_submitted").length;

    if (phone) {
        const thisWeek = weekOf(today).start;
        return (
            <div className="grid gap-3.5">
                <div>
                    <h2 className="m-h3">{weekLabel(week)}</h2>
                    {data ? (
                        <p className="m-mu">
                            {waiting} waiting for review · {notSubmitted} not submitted
                        </p>
                    ) : null}
                </div>
                <div className="m-hs">
                    <FilterChip onClick={() => q.set({ week: addDays(week, -7) })}>
                        <ChevronLeft className="h-4 w-4" /> Last week
                    </FilterChip>
                    {week !== thisWeek ? <FilterChip onClick={() => q.set({ week: "" })}>This week</FilterChip> : null}
                    <FilterChip onClick={() => q.set({ week: addDays(week, 7) })}>
                        Next week <ChevronRight className="h-4 w-4" />
                    </FilterChip>
                    {member ? <FilterChip onClick={() => q.set({ member: "" })}>All ASMs</FilterChip> : null}
                </div>
                <TeamCards loading={loading} error={error} count={rows.length} empty="No ASM in your team scope.">
                    {rows.map((r) => (
                        <SummaryRow key={r.owner.id} r={r} me={me} today={data?.today ?? today} open={open === r.owner.id} onToggle={() => setOpen(open === r.owner.id ? null : r.owner.id)} onChanged={refresh} reviewEnabled={data?.review_enabled ?? false} />
                    ))}
                </TeamCards>
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-200 bg-white p-3">
                <div className="flex items-center gap-1">
                    <button type="button" onClick={() => q.set({ week: addDays(week, -7) })} className="rounded-md p-2 hover:bg-gray-100" aria-label="Previous week">
                        <ChevronLeft className="h-5 w-5" />
                    </button>
                    <div className="min-w-[9rem] text-center">
                        <div className="text-sm font-semibold text-gray-900">{weekLabel(week)}</div>
                        <div className="text-[11px] text-gray-500">{week === weekOf(today).start ? "This week" : week > today ? "Upcoming" : "Past"}</div>
                    </div>
                    <button type="button" onClick={() => q.set({ week: addDays(week, 7) })} className="rounded-md p-2 hover:bg-gray-100" aria-label="Next week">
                        <ChevronRight className="h-5 w-5" />
                    </button>
                    {week !== weekOf(today).start ? (
                        <button type="button" onClick={() => q.set({ week: "" })} className="ml-1 rounded-md border border-gray-200 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50">
                            This week
                        </button>
                    ) : null}
                </div>
                {rows.length > 1 || member ? (
                    <label className="text-xs text-gray-600">
                        <span className="block">ASM</span>
                        <select className={selectCls} value={member} onChange={(e) => q.set({ member: e.target.value })}>
                            <option value="">All ASMs</option>
                            {(data?.rows ?? []).map((r) => (
                                <option key={r.owner.id} value={r.owner.id}>
                                    {r.owner.name}
                                </option>
                            ))}
                        </select>
                    </label>
                ) : null}
                <div className="ml-auto flex flex-wrap gap-2 text-xs">
                    {data ? (
                        <>
                            <span className="rounded bg-sky-100 px-2 py-1 font-medium text-sky-800">{waiting} waiting for review</span>
                            <span className="rounded bg-gray-100 px-2 py-1 font-medium text-gray-700">{notSubmitted} not submitted</span>
                        </>
                    ) : null}
                </div>
            </div>

            <Shell loading={loading} error={error} count={rows.length}>
                <table className="min-w-full divide-y divide-gray-100">
                    <thead className="bg-gray-50">
                        <tr>
                            <th className={th}>ASM</th>
                            <th className={th}>Review</th>
                            <th className={th}>Planned / target</th>
                            <th className={th}>Done</th>
                            <th className={th}>New / repeat</th>
                            <th className={th}>Outcomes</th>
                            <th className={th}>Coming weeks</th>
                            <th className={th}></th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                        {rows.map((r) => (
                            <SummaryRow key={r.owner.id} r={r} me={me} today={data?.today ?? today} open={open === r.owner.id} onToggle={() => setOpen(open === r.owner.id ? null : r.owner.id)} onChanged={refresh} reviewEnabled={data?.review_enabled ?? false} />
                        ))}
                        {!loading && rows.length === 0 ? (
                            <tr>
                                <td colSpan={8} className="px-3 py-8 text-center text-sm text-gray-500">
                                    No ASM in your team scope.
                                </td>
                            </tr>
                        ) : null}
                    </tbody>
                </table>
            </Shell>
        </div>
    );
}

function SummaryRow({ r, me, today, open, onToggle, onChanged, reviewEnabled }: { r: TeamWeekRow; me: string; today: string; open: boolean; onToggle: () => void; onChanged: () => void; reviewEnabled: boolean }) {
    const [busy, setBusy] = useState(false);
    const phone = useAsmMobile();
    const [sendBack, setSendBack] = useState(false);
    const [note, setNote] = useState("");
    const w = r.week;
    const review = r.plan?.review_status ?? "not_submitted";
    const s = w?.summary;
    const t = w?.targets;
    const shortDays = t ? t.short_days.length + t.empty_days.length : 0;
    const stops = w ? w.days.flatMap((d) => d.stops) : [];
    const visited = stops.filter((x) => ["verified", "partial", "off_plan"].includes(x.plan_status));
    const outcomes = { yes: 0, partial: 0, no: 0, none: 0 };
    for (const x of visited) {
        const d = x.outcome?.done;
        if (d === "yes" || d === "partial" || d === "no") outcomes[d]++;
        else outcomes.none++;
    }

    async function decide(action: "approved" | "changes_requested") {
        if (!r.plan) return;
        setBusy(true);
        try {
            await post(`/api/pjp/plans/${r.plan.id}/review`, { action, note: note.trim() || null });
            toast.success(action === "approved" ? `Approved ${r.owner.name}'s week` : "Sent back with your note");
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
        const pct = t && t.target_week > 0 ? Math.min(100, (t.planned / t.target_week) * 100) : 0;
        return (
            <article className="m-k">
                <div className="flex items-start justify-between gap-2">
                    <Link href={`/asm/pjp?week=${w?.week_start ?? ""}${r.owner.id !== me ? `&owner=${encodeURIComponent(r.owner.id)}` : ""}`} className="m-nm">
                        {r.owner.name}
                    </Link>
                    <Chip tone={review === "approved" ? "em" : review === "submitted" ? "sky" : review === "changes_requested" ? "rose" : "gray"}>{r.plan ? REVIEW_LABEL[review] ?? review : "No plan"}</Chip>
                </div>
                {t ? (
                    <>
                        <span className="m-pbar" aria-hidden>
                            <i style={{ width: `${pct}%`, background: t.planned < t.target_week ? "#d97706" : "#059669" }} />
                        </span>
                        <p>
                            <b>
                                {t.planned} of {t.target_week} planned
                            </b>
                            {s ? <span className="m-mu"> · {s.verified} verified, {s.not_visited} not visited</span> : null}
                        </p>
                    </>
                ) : null}
                {shortDays > 0 ? (
                    <p className="m-late text-sm">
                        {shortDays} day{shortDays === 1 ? "" : "s"} below target
                    </p>
                ) : null}
                {w ? (
                    <p className="m-mu">
                        New {w.new_repeat.new}, repeat {w.new_repeat.repeat}
                        {visited.length ? ` · outcomes: ${outcomes.yes} done, ${outcomes.partial} partly, ${outcomes.no} not done, ${outcomes.none} no report` : ""}
                    </p>
                ) : null}
                {r.upcoming.map((u) => (
                    <p key={u.week_start} className="m-mu">
                        {weekLabel(u.week_start)}: {u.stops ? `${u.stops} stops, ${u.days} days` : "nothing yet"}
                    </p>
                ))}
                {r.plan?.review_note ? <p className="mt-1.5">“{r.plan.review_note}”</p> : null}
                {reviewEnabled && r.can_review && review === "submitted" ? (
                    <div className="m-bs">
                        <button type="button" className="m-b pr s" disabled={busy} onClick={() => decide("approved")}>
                            Approve
                        </button>
                        <button type="button" className="m-b rose s" disabled={busy} onClick={() => setSendBack((v) => !v)}>
                            Send back
                        </button>
                    </div>
                ) : null}
                {sendBack ? (
                    <div className="mt-3 grid gap-2">
                        <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="What should change?" aria-label="What should change?" />
                        <button type="button" className="m-b red" disabled={busy || !note.trim()} onClick={() => decide("changes_requested")}>
                            Send
                        </button>
                    </div>
                ) : null}
                {w ? (
                    <button type="button" className="m-tx" aria-expanded={open} onClick={onToggle}>
                        {open ? "Hide days" : "Show days"}
                    </button>
                ) : null}
                {open && w ? (
                    <div className="grid gap-3">
                        {w.days.map((d) => (
                            <DayCard key={d.date} d={d} target={w.targets.target_per_day} today={today} />
                        ))}
                    </div>
                ) : null}
            </article>
        );
    }

    return (
        <>
            <tr className={`hover:bg-gray-50/60 ${open ? "bg-gray-50/60" : ""}`}>
                <td className={`${td} whitespace-nowrap`}>
                    <Link href={`/asm/pjp?week=${w?.week_start ?? ""}${r.owner.id !== me ? `&owner=${encodeURIComponent(r.owner.id)}` : ""}`} className="font-medium text-emerald-700 hover:underline">
                        {r.owner.name}
                    </Link>
                    {r.plan?.submitted_at ? <div className="text-[11px] text-gray-500">submitted {new Date(r.plan.submitted_at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</div> : null}
                </td>
                <td className={`${td} whitespace-nowrap`}>
                    <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${REVIEW_CLASS[review] ?? ""}`}>{r.plan ? REVIEW_LABEL[review] ?? review : "No plan"}</span>
                    {r.plan?.review_note ? (
                        <div className="max-w-[14rem] truncate text-[11px] text-gray-500" title={r.plan.review_note}>
                            “{r.plan.review_note}”
                        </div>
                    ) : null}
                    {reviewEnabled && r.can_review && review === "submitted" ? (
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                            <button type="button" disabled={busy} onClick={() => decide("approved")} className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white disabled:opacity-50">
                                <CheckCircle2 className="h-3 w-3" /> Approve
                            </button>
                            <button type="button" disabled={busy} onClick={() => setSendBack((v) => !v)} className="inline-flex items-center gap-1 rounded-md border border-rose-300 bg-white px-2 py-1 text-[11px] font-semibold text-rose-700 disabled:opacity-50">
                                <Undo2 className="h-3 w-3" /> Send back
                            </button>
                            {sendBack ? (
                                <div className="mt-1 flex w-full items-center gap-1">
                                    <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="What should change?" className="min-w-0 flex-1 rounded-md border border-gray-300 px-2 py-1 text-xs" />
                                    <button type="button" disabled={busy || !note.trim()} onClick={() => decide("changes_requested")} className="rounded-md bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white disabled:opacity-50">
                                        Send
                                    </button>
                                </div>
                            ) : null}
                        </div>
                    ) : null}
                </td>
                <td className={`${td} whitespace-nowrap`}>
                    {t ? (
                        <>
                            <span className={t.planned < t.target_week ? "font-medium text-rose-700" : "font-medium text-emerald-700"}>
                                {t.planned} / {t.target_week}
                            </span>
                            <div className="text-[11px] text-gray-500">
                                {t.target_per_day}/day · {t.working_days} days
                            </div>
                            {shortDays > 0 ? (
                                <span className="mt-0.5 inline-flex items-center gap-1 rounded bg-rose-100 px-1.5 py-0.5 text-[11px] font-medium text-rose-700">
                                    <Flag className="h-3 w-3" /> {shortDays} day{shortDays === 1 ? "" : "s"} below target
                                </span>
                            ) : null}
                        </>
                    ) : (
                        <span className="text-gray-400">—</span>
                    )}
                </td>
                <td className={`${td} whitespace-nowrap`}>
                    {s ? (
                        <>
                            <span className="font-medium text-gray-900">{s.verified}</span> verified
                            <div className="text-[11px] text-gray-500">
                                {s.partial} partial · {s.not_visited} not visited · {s.off_plan} off-plan{s.adherence_pct !== null ? ` · ${s.adherence_pct}%` : ""}
                            </div>
                        </>
                    ) : (
                        <span className="text-gray-400">—</span>
                    )}
                </td>
                <td className={`${td} whitespace-nowrap`}>
                    {w ? (
                        <>
                            New <span className="font-medium">{w.new_repeat.new}</span> ({w.new_repeat.new_done} done)
                            <div className="text-[11px] text-gray-500">
                                Repeat {w.new_repeat.repeat} ({w.new_repeat.repeat_done} done)
                            </div>
                        </>
                    ) : (
                        <span className="text-gray-400">—</span>
                    )}
                </td>
                <td className={`${td} whitespace-nowrap`}>
                    {visited.length ? (
                        <div className="flex flex-wrap gap-1 text-[11px]">
                            {outcomes.yes ? <span className={`rounded px-1.5 py-0.5 font-medium ${ACHIEVED_CLASS.yes}`}>{outcomes.yes} done</span> : null}
                            {outcomes.partial ? <span className={`rounded px-1.5 py-0.5 font-medium ${ACHIEVED_CLASS.partial}`}>{outcomes.partial} partly</span> : null}
                            {outcomes.no ? <span className={`rounded px-1.5 py-0.5 font-medium ${ACHIEVED_CLASS.no}`}>{outcomes.no} not done</span> : null}
                            {outcomes.none ? <span className="rounded bg-gray-100 px-1.5 py-0.5 text-gray-600">{outcomes.none} no report</span> : null}
                        </div>
                    ) : (
                        <span className="text-gray-400">—</span>
                    )}
                </td>
                <td className={`${td} whitespace-nowrap text-[11px] text-gray-600`}>
                    {r.upcoming.map((u) => (
                        <div key={u.week_start}>
                            {weekLabel(u.week_start)}: {u.stops ? `${u.stops} stops · ${u.days} days` : "nothing yet"}
                        </div>
                    ))}
                </td>
                <td className={`${td} whitespace-nowrap`}>
                    {w ? (
                        <button type="button" onClick={onToggle} className="inline-flex items-center gap-1 rounded-md border border-gray-200 px-2 py-1 text-xs text-gray-700 hover:bg-gray-50">
                            {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />} Days
                        </button>
                    ) : null}
                </td>
            </tr>
            {open && w ? (
                <tr>
                    <td colSpan={8} className="bg-gray-50 px-3 py-3">
                        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                            {w.days.map((d) => (
                                <DayCard key={d.date} d={d} target={w.targets.target_per_day} today={today} />
                            ))}
                        </div>
                    </td>
                </tr>
            ) : null}
        </>
    );
}

function DayCard({ d, target, today }: { d: EnrichedDay; target: number; today: string }) {
    const live = d.stops.filter((s) => s.plan_status !== "rescheduled").length;
    const short = !d.off && live < target;
    return (
        <section className={`rounded-xl border bg-white p-2.5 ${d.date === today ? "border-sky-300" : "border-gray-200"}`}>
            <div className="flex items-center justify-between">
                <div className="text-sm font-semibold text-gray-900">
                    {dayName(d.date)} <span className="text-xs font-normal text-gray-500">{d.date.slice(8)}</span>
                </div>
                {d.off ? (
                    <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-600">Off · {OFF_REASON_LABEL[d.off.reason as OffReason] ?? d.off.reason}</span>
                ) : (
                    <span className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium ${short ? "bg-rose-100 text-rose-700" : "bg-emerald-50 text-emerald-700"}`}>
                        {short ? <Flag className="h-3 w-3" /> : null}
                        {live}/{target}
                    </span>
                )}
            </div>
            <div className="mt-2 space-y-2">
                {d.stops.length === 0 && !d.off ? <p className="text-xs text-gray-400">Nothing planned</p> : null}
                {d.stops.map((s) => (
                    <StopLine key={s.id} s={s} />
                ))}
            </div>
        </section>
    );
}

function StopLine({ s }: { s: EnrichedStop }) {
    const status = s.plan_status as StopStatus;
    const visited = status === "verified" || status === "partial" || status === "off_plan";
    const report = s.visit_report;
    const comment = report?.summary || s.visit_remarks || null;
    return (
        <div className="rounded-md border border-gray-100 p-2 text-xs">
            <div className="flex flex-wrap items-center gap-1">
                {s.dealer_lead_id ? (
                    <Link href={`/leads/${s.dealer_lead_id}`} className="font-medium text-emerald-700 hover:underline">
                        {s.dealer_name ?? "Dealer"}
                    </Link>
                ) : (
                    <span className="font-medium text-gray-900">{s.dealer_name ?? "Dealer"}</span>
                )}
                <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[11px] font-medium text-sky-800">{isPurpose(s.purpose) ? PURPOSE_LABEL[s.purpose] : s.purpose}</span>
                <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${STATUS_CLASS[status] ?? ""}`}>{STATUS_LABEL[status] ?? status}</span>
                <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${s.visit_kind === "new" ? "bg-teal-50 text-teal-800" : "bg-gray-100 text-gray-700"}`}>{s.visit_kind === "new" ? "New" : "Repeat"}</span>
            </div>
            <div className="mt-1 text-gray-600">
                {s.prev_visit ? (
                    <>
                        Last visit {shortDate(s.prev_visit.date)}
                        {s.prev_visit.by ? ` by ${s.prev_visit.by}` : ""}
                        {s.prev_visit.remarks ? <span className="text-gray-700"> · “{s.prev_visit.remarks}”</span> : null}
                    </>
                ) : (
                    "First visit to this dealer"
                )}
            </div>
            {s.remark ? <div className="mt-0.5 text-gray-600">Plan: {s.remark}</div> : null}
            {s.skip_reason && status !== "planned" ? <div className="mt-0.5 text-gray-500">Reason: {s.skip_reason}</div> : null}
            {visited ? (
                <div className="mt-1 flex flex-wrap items-center gap-1">
                    <span className="text-gray-500">{s.outcome.question}:</span>
                    {s.outcome.done ? <span className={`rounded px-1.5 py-0.5 font-medium ${ACHIEVED_CLASS[s.outcome.done] ?? ""}`}>{ACHIEVED_LABEL[s.outcome.done]}</span> : <span className="text-gray-400">no report</span>}
                    {s.outcome.detail && s.outcome.from === "activity" ? <span className="text-gray-600">· {s.outcome.detail}</span> : null}
                </div>
            ) : null}
            {comment ? <div className="mt-1 text-gray-800">“{comment}”</div> : null}
            {report?.completed.length ? <div className="text-emerald-800">Done: {report.completed.join("; ")}</div> : null}
            {report?.pending.length ? <div className="text-amber-800">Pending: {report.pending.join("; ")}</div> : null}
            {report?.next_step ? <div className="text-gray-700">Next: {report.next_step}</div> : null}
            {s.activities.length ? (
                <ul className="mt-1 list-disc pl-4 text-gray-600">
                    {s.activities.slice(0, 6).map((a, i) => (
                        <li key={i}>
                            {a.label}
                            {a.detail ? ` — ${a.detail.length > 90 ? `${a.detail.slice(0, 90)}…` : a.detail}` : ""}
                            {a.by ? <span className="text-gray-400"> · {a.by}</span> : null}
                        </li>
                    ))}
                    {s.activities.length > 6 ? <li>+{s.activities.length - 6} more</li> : null}
                </ul>
            ) : null}
        </div>
    );
}
