"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Lock, MapPin } from "lucide-react";
import {
    DROP_REASONS,
    DROP_REASON_LABEL,
    LOCK_MESSAGE,
    PAST_MESSAGE,
    PJP_PURPOSES,
    PURPOSE_LABEL,
    STATUS_LABEL,
    isPurpose,
    shortDate,
    type DropReason,
    type PjpPurpose,
    type StopStatus,
} from "@/lib/pjp/pjpRules";
import { Sheet } from "./Sheet";
import { HistoryList } from "./HistoryDrawer";
import { SOURCE_LABEL, STATUS_CLASS, api, fmtWhen, type AuditRow, type StopRow, type WeekDay } from "./pjpClient";

type Mode = "menu" | "move" | "purpose" | "remark" | "drop" | "history";

export function StopActionsSheet({
    stop,
    lock,
    days,
    canEdit,
    onClose,
    onChanged,
}: {
    stop: StopRow | null;
    lock: "past" | "today" | "open";
    days: WeekDay[];
    canEdit: boolean;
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

    useEffect(() => {
        setMode("menu");
        setReason(null);
        setRemark(stop?.remark ?? "");
        setPurpose(isPurpose(stop?.purpose) ? stop.purpose : null);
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
    const last = hist?.[0];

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

            {mode === "menu" ? (
                <div className="space-y-2">
                    {canEdit && lock === "today" && planned ? (
                        <Btn tone="primary" onClick={checkin}>
                            <span className="inline-flex items-center gap-2">
                                <MapPin className="h-4 w-4" /> Check-in (GPS + photo)
                            </span>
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
        </Sheet>
    );
}
