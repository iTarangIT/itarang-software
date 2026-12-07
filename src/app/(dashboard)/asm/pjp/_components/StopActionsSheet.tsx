"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Lock, MapPin } from "lucide-react";
import {
    ACHIEVED,
    ACHIEVED_LABEL,
    DROP_REASONS,
    DROP_REASON_LABEL,
    LOCK_MESSAGE,
    PAST_MESSAGE,
    PJP_PURPOSES,
    PURPOSE_LABEL,
    STATUS_LABEL,
    isPurpose,
    shortDate,
    type Achieved,
    type DropReason,
    type PjpPurpose,
    type StopStatus,
} from "@/lib/pjp/pjpRules";
import { Sheet } from "./Sheet";
import { HistoryList } from "./HistoryDrawer";
import { ACHIEVED_CLASS } from "./StopCard";
import { SOURCE_LABEL, STATUS_CLASS, api, fmtWhen, type AuditRow, type EnrichedStop, type WeekDay } from "./pjpClient";

type Mode = "menu" | "move" | "purpose" | "remark" | "drop" | "history" | "report" | "details";

export function StopActionsSheet({
    stop,
    lock,
    days,
    canEdit,
    reportEnabled = true,
    onClose,
    onChanged,
}: {
    stop: EnrichedStop | null;
    lock: "past" | "today" | "open";
    days: WeekDay[];
    canEdit: boolean;
    /** E-403 applied on this server (the visit report can be stored). */
    reportEnabled?: boolean;
    onClose: () => void;
    onChanged: () => void;
}) {
    const router = useRouter();
    const [mode, setMode] = useState<Mode>("menu");
    const [busy, setBusy] = useState(false);
    const [reason, setReason] = useState<DropReason | null>(null);
    const [remark, setRemark] = useState("");
    const [purpose, setPurpose] = useState<PjpPurpose | null>(null);
    const [hist, setHist] = useState<AuditRow[] | null>(null);
    const [reportText, setReportText] = useState("");
    const [achieved, setAchieved] = useState<Achieved | null>(null);

    useEffect(() => {
        setMode("menu");
        setReason(null);
        setRemark(stop?.remark ?? "");
        setPurpose(isPurpose(stop?.purpose) ? stop.purpose : null);
        setReportText(stop?.visit_report?.transcript ?? "");
        setAchieved(stop?.visit_report?.achieved ?? null);
        setHist(null);
        if (stop) {
            api<{ rows: AuditRow[] }>(`/api/pjp/stops/${stop.id}/history`)
                .then((r) => setHist(r.rows))
                .catch(() => setHist([]));
        }
    }, [stop]);

    if (!stop) return null;
    const status = stop.plan_status as StopStatus;
    const planned = status === "planned";
    const visited = status === "verified" || status === "partial" || status === "off_plan";
    const last = hist?.[0];
    const report = stop.visit_report ?? null;
    const prev = stop.prev_visit ?? null;
    const acts = stop.activities ?? [];
    const outcome = stop.outcome ?? null;

    async function patch(body: Record<string, unknown>, done: string) {
        setBusy(true);
        try {
            await api(`/api/pjp/stops/${stop!.id}`, { method: "PATCH", json: body });
            toast.success(done);
            onChanged();
            onClose();
        } catch (e) {
            toast.error((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function checkin() {
        setBusy(true);
        try {
            const { url } = await api<{ url: string }>(`/api/pjp/checkin-url?stop=${stop!.id}`);
            router.push(url);
        } catch (e) {
            toast.error((e as Error).message);
            setBusy(false);
        }
    }

    const Btn = ({
        children,
        onClick,
        tone = "plain",
        disabled,
    }: {
        children: React.ReactNode;
        onClick: () => void;
        tone?: "plain" | "primary" | "danger";
        disabled?: boolean;
    }) => (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled || busy}
            className={`flex min-h-[44px] w-full items-center justify-between rounded-md border px-3 py-2 text-left text-sm font-medium disabled:opacity-50 ${
                tone === "primary"
                    ? "border-brand-sky bg-brand-sky text-white"
                    : tone === "danger"
                      ? "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
                      : "border-gray-200 bg-white text-gray-800 hover:bg-gray-50"
            }`}
        >
            {children}
        </button>
    );

    const openDays = days.filter((d) => d.lock === "open" && !d.off && d.date !== stop.planned_date);

    return (
        <Sheet open onClose={onClose} title={stop.dealer_name ?? "Stop"}>
            <div className="mb-3 flex flex-wrap items-center gap-1.5 text-sm text-gray-700">
                <span>{shortDate(stop.planned_date)}</span>
                <span>·</span>
                <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[11px] font-medium text-sky-800">
                    {isPurpose(stop.purpose) ? PURPOSE_LABEL[stop.purpose] : stop.purpose}
                </span>
                <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${STATUS_CLASS[status] ?? ""}`}>{STATUS_LABEL[status] ?? status}</span>
            </div>
            {stop.remark ? <p className="mb-2 text-sm text-gray-600">{stop.remark}</p> : null}
            {stop.skip_reason ? <p className="mb-2 text-sm text-gray-600">Reason: {stop.skip_reason}</p> : null}
            {last ? (
                <p className="mb-3 text-xs text-gray-500">
                    Last changed by {last.performed_by_name ?? (last.source === "auto" ? "system" : "–")} · {SOURCE_LABEL[last.source ?? ""] ?? last.source} ·{" "}
                    {fmtWhen(last.created_at)}
                </p>
            ) : null}

            {lock === "today" && canEdit ? (
                <div className="mb-3 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800">
                    <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {LOCK_MESSAGE}
                </div>
            ) : null}
            {lock === "past" ? <p className="mb-3 text-xs text-gray-500">{PAST_MESSAGE}</p> : null}

            {/* E-403 — what the manager sees without opening the lead: last visit, outcome, the day's activity */}
            {mode === "menu" && (prev || visited || acts.length > 0) ? (
                <div className="mb-3 space-y-1 rounded-md border border-gray-100 bg-gray-50 p-2 text-xs text-gray-700">
                    <div>
                        <span className="font-medium">{stop.visit_kind === "repeat" ? "Repeat visit" : "New visit"}</span>
                        {prev ? (
                            <>
                                {" "}
                                · last visit {shortDate(prev.date)}
                                {prev.by ? ` by ${prev.by}` : ""}
                                {prev.remarks ? <div className="text-gray-600">“{prev.remarks}”</div> : null}
                            </>
                        ) : (
                            " · no earlier visit on record"
                        )}
                    </div>
                    {visited && outcome ? (
                        <div>
                            {outcome.question}:{" "}
                            {outcome.done ? <span className={`rounded px-1.5 py-0.5 font-medium ${ACHIEVED_CLASS[outcome.done] ?? ""}`}>{ACHIEVED_LABEL[outcome.done]}</span> : <span className="text-gray-500">not reported</span>}
                            {outcome.detail && outcome.from !== "report" ? <span className="text-gray-600"> · {outcome.detail}</span> : null}
                        </div>
                    ) : null}
                    {report ? (
                        <div className="space-y-0.5">
                            <div className="font-medium">Visit report {report.source === "voice" ? "(voice note)" : ""}</div>
                            <div className="text-gray-700">{report.summary}</div>
                            {report.completed.length ? <div className="text-emerald-800">Done: {report.completed.join("; ")}</div> : null}
                            {report.pending.length ? <div className="text-amber-800">Pending: {report.pending.join("; ")}</div> : null}
                            {report.next_step ? <div>Next: {report.next_step}</div> : null}
                        </div>
                    ) : stop.visit_remarks ? (
                        <div>Visit comment: “{stop.visit_remarks}”</div>
                    ) : null}
                    {acts.length > 0 ? (
                        <div>
                            <div className="font-medium">On the lead that day</div>
                            <ul className="list-disc pl-4">
                                {acts.slice(0, 8).map((a, i) => (
                                    <li key={i}>
                                        {a.label}
                                        {a.detail ? ` — ${a.detail.length > 80 ? `${a.detail.slice(0, 80)}…` : a.detail}` : ""}
                                        {a.by ? <span className="text-gray-500"> · {a.by}</span> : null}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ) : null}
                </div>
            ) : null}

            {mode === "menu" ? (
                <div className="space-y-2">
                    {canEdit && lock === "today" && planned ? (
                        <Btn tone="primary" onClick={checkin}>
                            <span className="inline-flex items-center gap-2">
                                <MapPin className="h-4 w-4" /> Check-in (GPS + photo)
                            </span>
                        </Btn>
                    ) : null}
                    {canEdit && visited && reportEnabled ? (
                        <Btn tone={report ? "plain" : "primary"} onClick={() => setMode("report")}>
                            {report ? "Edit visit report" : "Visit report — what happened?"}
                        </Btn>
                    ) : null}
                    {canEdit && lock === "open" && planned ? (
                        <>
                            <Btn onClick={() => setMode("move")}>Move to another day</Btn>
                            <Btn onClick={() => setMode("purpose")}>Change purpose</Btn>
                        </>
                    ) : null}
                    {canEdit && lock !== "past" ? <Btn onClick={() => setMode("remark")}>Add / edit remark</Btn> : null}
                    {canEdit && lock !== "past" && planned ? (
                        <Btn tone="danger" onClick={() => setMode("drop")}>
                            Cancel stop (reason)
                        </Btn>
                    ) : null}
                    <Btn onClick={() => setMode("history")}>History</Btn>
                </div>
            ) : null}

            {mode === "move" ? (
                <div className="space-y-2">
                    <p className="text-sm text-gray-700">Move to</p>
                    {openDays.length === 0 ? <p className="text-sm text-gray-500">No other open day this week.</p> : null}
                    {openDays.map((d) => (
                        <Btn key={d.date} onClick={() => patch({ op: "move", to_date: d.date }, `Moved to ${shortDate(d.date)}`)}>
                            {shortDate(d.date)}
                            <span className="text-xs text-gray-500">{d.stops.length} stop(s)</span>
                        </Btn>
                    ))}
                    <Btn onClick={() => setMode("menu")}>Back</Btn>
                </div>
            ) : null}

            {mode === "purpose" ? (
                <div className="space-y-3">
                    <div className="flex flex-wrap gap-1.5">
                        {PJP_PURPOSES.map((p) => (
                            <button
                                key={p}
                                type="button"
                                onClick={() => setPurpose(p)}
                                className={`min-h-[36px] rounded-full border px-3 py-1 text-sm ${purpose === p ? "border-brand-sky bg-sky-50 text-sky-900" : "border-gray-300 text-gray-700"}`}
                            >
                                {PURPOSE_LABEL[p]}
                            </button>
                        ))}
                    </div>
                    {purpose === "other" ? (
                        <textarea
                            value={remark}
                            onChange={(e) => setRemark(e.target.value)}
                            rows={2}
                            placeholder="Remark (required for Other)"
                            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                        />
                    ) : null}
                    <div className="flex gap-2">
                        <Btn onClick={() => setMode("menu")}>Back</Btn>
                        <Btn
                            tone="primary"
                            disabled={!purpose || (purpose === "other" && !remark.trim())}
                            onClick={() => patch({ op: "purpose", purpose, remark: purpose === "other" ? remark.trim() : undefined }, "Purpose updated")}
                        >
                            Save
                        </Btn>
                    </div>
                </div>
            ) : null}

            {mode === "remark" ? (
                <div className="space-y-3">
                    <textarea value={remark} onChange={(e) => setRemark(e.target.value)} rows={3} maxLength={500} className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm" />
                    <div className="flex gap-2">
                        <Btn onClick={() => setMode("menu")}>Back</Btn>
                        <Btn tone="primary" onClick={() => patch({ op: "remark", remark: remark.trim() }, "Remark saved")}>
                            Save
                        </Btn>
                    </div>
                </div>
            ) : null}

            {mode === "drop" ? (
                <div className="space-y-3">
                    <p className="text-sm text-gray-700">Why?</p>
                    <div className="flex flex-wrap gap-1.5">
                        {DROP_REASONS.map((r) => (
                            <button
                                key={r}
                                type="button"
                                onClick={() => setReason(r)}
                                className={`min-h-[36px] rounded-full border px-3 py-1 text-sm ${reason === r ? "border-rose-400 bg-rose-50 text-rose-800" : "border-gray-300 text-gray-700"}`}
                            >
                                {DROP_REASON_LABEL[r]}
                            </button>
                        ))}
                    </div>
                    {reason === "other" ? (
                        <textarea value={remark} onChange={(e) => setRemark(e.target.value)} rows={2} placeholder="What happened?" className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm" />
                    ) : null}
                    <p className="text-xs text-gray-500">
                        {lock === "today"
                            ? reason === "kal_jaunga"
                                ? "The stop stays as Rescheduled and is copied to the next working day."
                                : reason === "visit_kiya_tha"
                                  ? "The stop is marked Partial (visited without check-in)."
                                  : "The stop stays on today as Not visited with this reason."
                            : "The stop is removed from that day; the change stays in History."}
                    </p>
                    <div className="flex gap-2">
                        <Btn onClick={() => setMode("menu")}>Back</Btn>
                        <Btn
                            tone="danger"
                            disabled={!reason || (reason === "other" && !remark.trim())}
                            onClick={() => patch({ op: "drop", reason, remark: reason === "other" ? remark.trim() : undefined }, "Stop cancelled")}
                        >
                            Cancel stop
                        </Btn>
                    </div>
                </div>
            ) : null}

            {mode === "history" ? (
                <div className="space-y-3">
                    {hist === null ? <p className="text-sm text-gray-500">Loading…</p> : <HistoryList rows={hist} />}
                    <Btn onClick={() => setMode("menu")}>Back</Btn>
                </div>
            ) : null}

            {/* E-403 — the typed visit report (on WhatsApp a voice note does the same) */}
            {mode === "report" ? (
                <div className="space-y-3">
                    <p className="text-sm text-gray-700">What happened at {stop.dealer_name ?? "the dealer"}? What was discussed, what got done, what is pending.</p>
                    <textarea
                        value={reportText}
                        onChange={(e) => setReportText(e.target.value)}
                        rows={5}
                        maxLength={2000}
                        placeholder="e.g. 2 battery order liya, payment Friday ko. GST copy pending. Finance pitch kiya, dealer sochega."
                        className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                    />
                    <div>
                        <p className="mb-1 text-xs text-gray-600">Was the planned purpose ({isPurpose(stop.purpose) ? PURPOSE_LABEL[stop.purpose] : stop.purpose}) achieved?</p>
                        <div className="flex flex-wrap gap-1.5">
                            {ACHIEVED.map((a) => (
                                <button
                                    key={a}
                                    type="button"
                                    onClick={() => setAchieved(achieved === a ? null : a)}
                                    className={`min-h-[36px] rounded-full border px-3 py-1 text-sm ${achieved === a ? "border-brand-sky bg-sky-50 text-sky-900" : "border-gray-300 text-gray-700"}`}
                                >
                                    {ACHIEVED_LABEL[a]}
                                </button>
                            ))}
                        </div>
                    </div>
                    <p className="text-xs text-gray-500">The AI pulls out what was discussed, what is done and what is pending; your words are kept as well.</p>
                    <div className="flex gap-2">
                        <Btn onClick={() => setMode("menu")}>Back</Btn>
                        <Btn
                            tone="primary"
                            disabled={reportText.trim().length < 3}
                            onClick={() => patch({ op: "visit_report", text: reportText.trim(), achieved }, "Visit report saved")}
                        >
                            Save report
                        </Btn>
                    </div>
                </div>
            ) : null}
        </Sheet>
    );
}
