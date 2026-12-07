"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Download, Loader2, MessageSquare, Mic, X } from "lucide-react";
import {
    CHANNEL_LABEL,
    ENGAGEMENT_LABEL,
    istDayOf,
    istTimeOf,
    minutesText,
    type EmployeeDay,
    type Engagement,
    type PersonSummary,
    type WaChannel,
    type WaEvent,
} from "@/lib/adoption/waAdoptionRules";
import type { WaAdoptionReport } from "@/lib/adoption/waAdoptionStore";

type Channel = WaChannel | "all";
type Who = "employees" | "all";

const ENGAGEMENT_CLASS: Record<Engagement, string> = {
    active: "bg-emerald-50 text-emerald-700 border-emerald-200",
    opened: "bg-amber-50 text-amber-700 border-amber-200",
    pushed: "bg-slate-50 text-slate-600 border-slate-200",
    none: "bg-slate-50 text-slate-500 border-slate-200",
};

const addDays = (day: string, n: number) => {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};

const dayText = (day: string) =>
    new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

const roleText = (r: string | null) => (r ? r.replace(/_/g, " ") : "");

async function getJson<T>(url: string): Promise<T> {
    const res = await fetch(url, { cache: "no-store" });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.success) throw new Error(body?.error?.message ?? `Request failed (${res.status})`);
    return body.data as T;
}

export function WaAdoptionView() {
    const today = istDayOf(new Date());
    const [from, setFrom] = useState(addDays(today, -6));
    const [to, setTo] = useState(today);
    const [channel, setChannel] = useState<Channel>("all");
    const [who, setWho] = useState<Who>("employees");
    const [person, setPerson] = useState<string>("all");
    const [thread, setThread] = useState<EmployeeDay | null>(null);

    const params = new URLSearchParams({ from, to, channel, who });
    const q = useQuery({
        queryKey: ["wa-adoption", from, to, channel, who],
        queryFn: () => getJson<WaAdoptionReport>(`/api/admin/adoption/whatsapp?${params.toString()}`),
    });

    const report = q.data;
    const people = useMemo(() => report?.people ?? [], [report]);
    const days = useMemo(() => {
        const all = report?.days ?? [];
        return person === "all" ? all : all.filter((d) => d.personKey === person);
    }, [report, person]);

    const preset = (n: number) => {
        setFrom(addDays(today, -(n - 1)));
        setTo(today);
    };

    return (
        <div className="space-y-5">
            {/* Filters */}
            <div className="rounded-xl border border-border bg-surface shadow-card p-4 flex flex-wrap items-end gap-3">
                <label className="text-xs text-ink-muted">
                    From
                    <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="mt-1 block rounded-md border border-border bg-white px-2 py-1.5 text-sm text-ink" />
                </label>
                <label className="text-xs text-ink-muted">
                    To
                    <input type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} className="mt-1 block rounded-md border border-border bg-white px-2 py-1.5 text-sm text-ink" />
                </label>
                <div className="flex gap-1 pb-0.5">
                    {[
                        [1, "Today"],
                        [7, "7 days"],
                        [30, "30 days"],
                    ].map(([n, label]) => (
                        <button key={String(n)} type="button" onClick={() => preset(Number(n))} className="rounded-md border border-border px-2 py-1.5 text-xs text-ink hover:bg-slate-50">
                            {label}
                        </button>
                    ))}
                </div>
                <label className="text-xs text-ink-muted">
                    Number
                    <select value={channel} onChange={(e) => setChannel(e.target.value as Channel)} className="mt-1 block rounded-md border border-border bg-white px-2 py-1.5 text-sm text-ink">
                        <option value="all">Both numbers</option>
                        <option value="assistant">{CHANNEL_LABEL.assistant}</option>
                        <option value="onboarding">{CHANNEL_LABEL.onboarding}</option>
                    </select>
                </label>
                <label className="text-xs text-ink-muted">
                    People
                    <select value={who} onChange={(e) => setWho(e.target.value as Who)} className="mt-1 block rounded-md border border-border bg-white px-2 py-1.5 text-sm text-ink">
                        <option value="employees">Employees</option>
                        <option value="all">Employees + dealers</option>
                    </select>
                </label>
                <label className="text-xs text-ink-muted">
                    Employee
                    <select value={person} onChange={(e) => setPerson(e.target.value)} className="mt-1 block rounded-md border border-border bg-white px-2 py-1.5 text-sm text-ink min-w-[180px]">
                        <option value="all">Everyone</option>
                        {people.map((p) => (
                            <option key={p.personKey} value={p.personKey}>
                                {p.name}
                            </option>
                        ))}
                    </select>
                </label>
                <a
                    href={`/api/admin/adoption/whatsapp?${params.toString()}&format=xlsx`}
                    className="ml-auto inline-flex items-center gap-1.5 rounded-md border border-border bg-white px-3 py-1.5 text-sm font-medium text-ink hover:bg-slate-50"
                >
                    <Download className="h-4 w-4" /> Download Excel
                </a>
            </div>

            {q.isLoading && (
                <div className="flex items-center gap-2 text-sm text-ink-muted">
                    <Loader2 className="h-4 w-4 animate-spin" /> Loading…
                </div>
            )}
            {q.isError && <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{(q.error as Error).message}</div>}

            {report && (
                <>
                    {/* Tiles */}
                    <div className="grid gap-3 grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
                        <Tile label="People using it" value={`${report.totals.expectedUsed} / ${report.totals.peopleExpected}`} hint="set up to use it" />
                        <Tile label="Sessions" value={report.totals.sessions} hint={`${report.byChannel.assistant.sessions} assistant · ${report.byChannel.onboarding.sessions} onboarding`} />
                        <Tile label="Total time" value={minutesText(report.totals.minutes)} />
                        <Tile label="Questions asked" value={report.totals.questions} hint="typed or spoken" />
                        <Tile label="Actively using" value={report.totals.activeDays} hint="employee-days" />
                        <Tile label="Opened only" value={report.totals.openedDays} hint="employee-days" />
                    </div>

                    {/* People */}
                    <section className="rounded-xl border border-border bg-surface shadow-card overflow-hidden">
                        <header className="px-4 py-3 border-b border-border flex items-baseline justify-between">
                            <h2 className="text-sm font-semibold text-ink">People · {report.range.from} to {report.range.to}</h2>
                            <span className="text-xs text-ink-muted">Totals over the range. Greyed rows are set up but never used it.</span>
                        </header>
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead className="bg-slate-50 text-xs uppercase tracking-wide text-ink-muted">
                                    <tr>
                                        <Th>Employee</Th>
                                        <Th>Number(s)</Th>
                                        <Th num>Days used</Th>
                                        <Th num>Active days</Th>
                                        <Th num>Sessions</Th>
                                        <Th num>Total time</Th>
                                        <Th num>Questions</Th>
                                        <Th num>Taps</Th>
                                        <Th num>Uploads</Th>
                                        <Th>Last used</Th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {people.length === 0 && (
                                        <tr>
                                            <td colSpan={10} className="px-4 py-6 text-center text-ink-muted">Nothing in this range.</td>
                                        </tr>
                                    )}
                                    {people.map((p) => (
                                        <PersonRow key={p.personKey} p={p} days={report.range.days} selected={person === p.personKey} onSelect={() => setPerson(person === p.personKey ? "all" : p.personKey)} />
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </section>

                    {/* Employee × Date */}
                    <section className="rounded-xl border border-border bg-surface shadow-card overflow-hidden">
                        <header className="px-4 py-3 border-b border-border flex items-baseline justify-between">
                            <h2 className="text-sm font-semibold text-ink">Employee × date</h2>
                            <span className="text-xs text-ink-muted">Click a row for the full conversation of that day.</span>
                        </header>
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead className="bg-slate-50 text-xs uppercase tracking-wide text-ink-muted">
                                    <tr>
                                        <Th>Employee</Th>
                                        <Th>Date</Th>
                                        <Th>Number</Th>
                                        <Th num>Sessions</Th>
                                        <Th num>Total duration</Th>
                                        <Th>Questions asked</Th>
                                        <Th num>Taps / uploads</Th>
                                        <Th>Status</Th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {days.length === 0 && (
                                        <tr>
                                            <td colSpan={8} className="px-4 py-6 text-center text-ink-muted">No messages in this range.</td>
                                        </tr>
                                    )}
                                    {days.map((d) => (
                                        <DayRow key={`${d.actorKey}|${d.channel}|${d.day}`} d={d} onOpen={() => setThread(d)} />
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </section>

                    <p className="text-xs text-ink-muted">
                        Session = messages with no gap over 30 minutes between them; a run with no reply from the person is not a session.
                        Duration = first to last message of each session, at least 1 minute. Question = a typed message or voice note with words
                        in it. Actively using = 2+ questions, or a tool call / confirmed action / upload, or 5+ button taps in the day.
                    </p>
                </>
            )}

            {thread && <ThreadDrawer d={thread} onClose={() => setThread(null)} />}
        </div>
    );
}

function Tile({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
    return (
        <div className="rounded-xl border border-border bg-surface shadow-card p-3">
            <div className="text-[11px] uppercase tracking-wide text-ink-muted">{label}</div>
            <div className="text-xl font-semibold text-ink mt-0.5">{value}</div>
            {hint && <div className="text-[11px] text-ink-muted mt-0.5">{hint}</div>}
        </div>
    );
}

function Th({ children, num }: { children: React.ReactNode; num?: boolean }) {
    return <th className={`px-3 py-2 font-medium ${num ? "text-right" : "text-left"}`}>{children}</th>;
}

function PersonRow({ p, days, selected, onSelect }: { p: PersonSummary; days: number; selected: boolean; onSelect: () => void }) {
    const silent = p.daysUsed === 0;
    return (
        <tr onClick={onSelect} className={`border-t border-border cursor-pointer hover:bg-slate-50 ${selected ? "bg-brand/5" : ""} ${silent ? "text-ink-muted" : "text-ink"}`}>
            <td className="px-3 py-2">
                <div className="font-medium">{p.name}</div>
                <div className="text-xs text-ink-muted">
                    {roleText(p.role)}
                    {p.expected ? "" : " · not set up"}
                </div>
            </td>
            <td className="px-3 py-2 text-xs">{p.channels.map((c) => CHANNEL_LABEL[c]).join(", ") || "—"}</td>
            <td className="px-3 py-2 text-right">
                {p.daysUsed} <span className="text-xs text-ink-muted">/ {days}</span>
            </td>
            <td className="px-3 py-2 text-right">{p.daysActive}</td>
            <td className="px-3 py-2 text-right">{p.sessions}</td>
            <td className="px-3 py-2 text-right">{minutesText(p.minutes)}</td>
            <td className="px-3 py-2 text-right">{p.questions}</td>
            <td className="px-3 py-2 text-right">{p.taps}</td>
            <td className="px-3 py-2 text-right">{p.media}</td>
            <td className="px-3 py-2 text-xs">{p.lastUsed ? dayText(p.lastUsed) : silent ? "never in range" : "—"}</td>
        </tr>
    );
}

function DayRow({ d, onOpen }: { d: EmployeeDay; onOpen: () => void }) {
    const [open, setOpen] = useState(false);
    const shown = open ? d.questions : d.questions.slice(0, 2);
    return (
        <tr className="border-t border-border align-top hover:bg-slate-50">
            <td className="px-3 py-2 cursor-pointer" onClick={onOpen}>
                <div className="font-medium text-ink">{d.name}</div>
                <div className="text-xs text-ink-muted">{roleText(d.role)}</div>
            </td>
            <td className="px-3 py-2 whitespace-nowrap cursor-pointer" onClick={onOpen}>{dayText(d.day)}</td>
            <td className="px-3 py-2 text-xs cursor-pointer" onClick={onOpen}>{CHANNEL_LABEL[d.channel]}</td>
            <td className="px-3 py-2 text-right cursor-pointer" onClick={onOpen}>{d.sessions}</td>
            <td className="px-3 py-2 text-right whitespace-nowrap cursor-pointer" onClick={onOpen}>{minutesText(d.minutes)}</td>
            <td className="px-3 py-2 max-w-[420px]">
                {d.questions.length === 0 ? (
                    <span className="text-xs text-ink-muted">{d.inbound > 0 ? `No typed question — ${d.taps} tap${d.taps === 1 ? "" : "s"}, ${d.media} upload${d.media === 1 ? "" : "s"}` : "Only received messages"}</span>
                ) : (
                    <ul className="space-y-0.5">
                        {shown.map((qq) => (
                            <li key={qq.at} className="text-xs text-ink flex gap-1.5">
                                <span className="text-ink-muted tabular-nums shrink-0">{istTimeOf(qq.at)}</span>
                                {qq.kind === "voice" && <Mic className="h-3 w-3 mt-0.5 shrink-0 text-ink-muted" />}
                                <span className="break-words">{qq.text}</span>
                            </li>
                        ))}
                        {d.questions.length > 2 && (
                            <li>
                                <button type="button" onClick={() => setOpen(!open)} className="inline-flex items-center gap-0.5 text-xs text-brand hover:underline">
                                    {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                                    {open ? "Show less" : `+${d.questions.length - 2} more`}
                                </button>
                            </li>
                        )}
                    </ul>
                )}
            </td>
            <td className="px-3 py-2 text-right whitespace-nowrap cursor-pointer" onClick={onOpen}>
                {d.taps} / {d.media}
            </td>
            <td className="px-3 py-2 cursor-pointer" onClick={onOpen}>
                <span className={`inline-block rounded-full border px-2 py-0.5 text-[11px] whitespace-nowrap ${ENGAGEMENT_CLASS[d.engagement]}`}>{ENGAGEMENT_LABEL[d.engagement]}</span>
            </td>
        </tr>
    );
}

function ThreadDrawer({ d, onClose }: { d: EmployeeDay; onClose: () => void }) {
    const q = useQuery({
        queryKey: ["wa-adoption-thread", d.actorKey, d.channel, d.day],
        queryFn: () => getJson<{ events: WaEvent[] }>(`/api/admin/adoption/whatsapp/thread?actor=${encodeURIComponent(d.actorKey)}&channel=${d.channel}&day=${d.day}`),
    });
    return (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={onClose}>
            <aside className="h-full w-full max-w-xl bg-white shadow-xl flex flex-col" onClick={(e) => e.stopPropagation()}>
                <header className="px-4 py-3 border-b border-border flex items-start justify-between gap-3">
                    <div>
                        <h3 className="text-sm font-semibold text-ink flex items-center gap-1.5">
                            <MessageSquare className="h-4 w-4" /> {d.name} · {dayText(d.day)}
                        </h3>
                        <p className="text-xs text-ink-muted mt-0.5">
                            {CHANNEL_LABEL[d.channel]} · {d.sessions} session{d.sessions === 1 ? "" : "s"} · {minutesText(d.minutes)} · {ENGAGEMENT_LABEL[d.engagement]}
                        </p>
                    </div>
                    <button type="button" onClick={onClose} className="rounded-md p-1 text-ink-muted hover:bg-slate-100" aria-label="Close">
                        <X className="h-4 w-4" />
                    </button>
                </header>
                <div className="flex-1 overflow-y-auto p-4 space-y-2 bg-slate-50">
                    {q.isLoading && (
                        <div className="flex items-center gap-2 text-sm text-ink-muted">
                            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
                        </div>
                    )}
                    {q.isError && <div className="text-sm text-red-700">{(q.error as Error).message}</div>}
                    {q.data?.events.map((e, i) => (
                        <div key={`${e.at}-${i}`} className={`flex ${e.direction === "in" ? "justify-start" : "justify-end"}`}>
                            <div className={`max-w-[85%] rounded-lg px-3 py-1.5 text-sm shadow-sm ${e.direction === "in" ? "bg-white text-ink" : "bg-emerald-50 text-emerald-900"}`}>
                                <div className="text-[10px] text-ink-muted mb-0.5 flex items-center gap-1">
                                    {istTimeOf(e.at)} · {e.direction === "in" ? d.name : "CRM"} · {e.kind}
                                    {e.kind === "voice" && <Mic className="h-3 w-3" />}
                                </div>
                                <div className="whitespace-pre-wrap break-words">{e.text?.trim() || <span className="italic text-ink-muted">({e.kind})</span>}</div>
                            </div>
                        </div>
                    ))}
                    {q.data && q.data.events.length === 0 && <div className="text-sm text-ink-muted">No messages.</div>}
                </div>
            </aside>
        </div>
    );
}
