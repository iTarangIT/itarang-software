"use client";

import { CircleCheck, CircleX, MapPin, MoreHorizontal } from "lucide-react";
import { CallIcon, Chip } from "@/components/asm-mobile/kit";
import { useAsmMobile } from "@/components/asm-mobile/useAsmMobile";
import { ACHIEVED_LABEL, PURPOSE_LABEL, STATUS_LABEL, VISIT_KIND_LABEL, isPurpose, shortDate, type StopStatus } from "@/lib/pjp/pjpRules";
import { STATUS_CLASS, type EnrichedStop, type StopRow } from "./pjpClient";

export const ACHIEVED_CLASS: Record<string, string> = {
    yes: "bg-emerald-100 text-emerald-800",
    partial: "bg-amber-100 text-amber-800",
    no: "bg-rose-100 text-rose-700",
};

/** E-403: the card shows new / repeat, the previous visit's date + comment, the day's activity and the outcome. */
export function StopCard({
    stop,
    lock,
    canEdit,
    onCheckin,
    onMore,
}: {
    stop: EnrichedStop;
    lock: "past" | "today" | "open";
    canEdit: boolean;
    onCheckin: (stop: StopRow) => void;
    onMore: (stop: EnrichedStop) => void;
}) {
    const status = stop.plan_status as StopStatus;
    const checkin = canEdit && lock === "today" && status === "planned";
    const visited = status === "verified" || status === "partial" || status === "off_plan";
    const kind = stop.visit_kind ?? null;
    const prev = stop.prev_visit ?? null;
    const outcome = stop.outcome ?? null;
    const acts = stop.activities ?? [];
    const report = stop.visit_report ?? null;
    const comment = report?.summary || stop.visit_remarks || null;
    const phone = useAsmMobile();
    if (phone) {
        return (
            <article className="m-k">
                <button type="button" className="block w-full text-left" onClick={() => onMore(stop)}>
                    <span className="flex justify-between gap-2">
                        <span className="m-nm">{stop.dealer_name ?? "Dealer"}</span>
                        {visited ? (
                            <CircleCheck className="h-5 w-5 shrink-0 text-emerald-700" aria-hidden />
                        ) : status === "not_visited" ? (
                            <CircleX className="h-5 w-5 shrink-0 text-rose-700" aria-hidden />
                        ) : (
                            <MoreHorizontal className="h-5 w-5 shrink-0 text-gray-500" aria-hidden />
                        )}
                    </span>
                    <span className="m-cs mt-2">
                        <Chip tone="sky">{isPurpose(stop.purpose) ? PURPOSE_LABEL[stop.purpose] : stop.purpose}</Chip>
                        {kind ? <Chip tone={kind === "new" ? "teal" : "gray"}>{kind === "new" ? "New" : "Repeat"}</Chip> : null}
                        {status !== "planned" ? <Chip tone={status === "verified" ? "em" : status === "not_visited" ? "rose" : status === "partial" ? "amber" : "vio"}>{STATUS_LABEL[status] ?? status}</Chip> : null}
                        {visited && outcome?.done ? <Chip tone={outcome.done === "yes" ? "em" : outcome.done === "partial" ? "amber" : "rose"}>{outcome.question}: {ACHIEVED_LABEL[outcome.done]}</Chip> : null}
                    </span>
                    {stop.remark ? <span className="m-mu mt-2 block">{stop.remark}</span> : null}
                    {stop.skip_reason && status !== "planned" ? <span className="m-mu mt-1 block">{stop.skip_reason}</span> : null}
                    {prev && !visited ? (
                        <span className="m-mu mt-1 block">
                            Last visit {shortDate(prev.date)}
                            {prev.remarks ? ` · “${prev.remarks.length > 70 ? `${prev.remarks.slice(0, 70)}…` : prev.remarks}”` : ""}
                        </span>
                    ) : null}
                    {comment ? <span className="mt-2 block">“{comment.length > 110 ? `${comment.slice(0, 110)}…` : comment}”</span> : null}
                    {canEdit && visited && !report ? <span className="mt-2 block text-sm font-semibold text-[#a04b04]">Visit report pending. Tap to add it.</span> : null}
                </button>
                {checkin ? (
                    <div className="m-bs">
                        <button type="button" className="m-b pr s" onClick={() => onCheckin(stop)}>
                            <MapPin /> Check in
                        </button>
                        {stop.dealer_lead_id ? <CallIcon small leadId={stop.dealer_lead_id} name={stop.dealer_name ?? "this lead"} /> : null}
                    </div>
                ) : null}
            </article>
        );
    }
    return (
        <div className="rounded-lg border border-gray-200 bg-white p-2.5 shadow-sm">
            <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-gray-900">{stop.dealer_name ?? "Dealer"}</div>
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                        <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[11px] font-medium text-sky-800">
                            {isPurpose(stop.purpose) ? PURPOSE_LABEL[stop.purpose] : stop.purpose}
                        </span>
                        <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${STATUS_CLASS[status] ?? "bg-gray-100 text-gray-700"}`}>
                            {STATUS_LABEL[status] ?? status}
                        </span>
                        {kind ? (
                            <span
                                className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${kind === "new" ? "bg-teal-50 text-teal-800" : "bg-gray-100 text-gray-700"}`}
                                title={prev ? `Last visit ${shortDate(prev.date)}${prev.by ? ` by ${prev.by}` : ""}` : "First visit to this dealer"}
                            >
                                {kind === "new" ? "New" : "Repeat"}
                            </span>
                        ) : null}
                        {stop.source === "whatsapp" ? <span className="text-[11px] text-gray-500">· WA</span> : null}
                    </div>
                    {stop.remark ? <div className="mt-1 truncate text-xs text-gray-600">{stop.remark}</div> : null}
                    {stop.skip_reason && status !== "planned" ? <div className="mt-1 text-xs text-gray-500">{stop.skip_reason}</div> : null}
                    {prev ? (
                        <div className="mt-1 text-[11px] text-gray-500" title={prev.remarks ?? undefined}>
                            Last visit {shortDate(prev.date)}
                            {prev.remarks ? <span className="text-gray-600"> · “{prev.remarks.length > 70 ? `${prev.remarks.slice(0, 70)}…` : prev.remarks}”</span> : null}
                        </div>
                    ) : kind === "new" ? (
                        <div className="mt-1 text-[11px] text-teal-700">{VISIT_KIND_LABEL.new} · never visited before</div>
                    ) : null}
                    {visited && outcome ? (
                        <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px]">
                            <span className="text-gray-500">{outcome.question}:</span>
                            {outcome.done ? (
                                <span className={`rounded px-1.5 py-0.5 font-medium ${ACHIEVED_CLASS[outcome.done] ?? ""}`}>{ACHIEVED_LABEL[outcome.done]}</span>
                            ) : (
                                <span className="text-gray-400">no report yet</span>
                            )}
                        </div>
                    ) : null}
                    {comment ? <div className="mt-1 text-xs text-gray-700">“{comment.length > 110 ? `${comment.slice(0, 110)}…` : comment}”</div> : null}
                    {acts.length > 0 ? (
                        <div className="mt-1 text-[11px] text-gray-500" title={acts.map((a) => a.label).join(" · ")}>
                            {acts.length} activit{acts.length === 1 ? "y" : "ies"} on the lead that day · {acts.slice(0, 2).map((a) => a.label).join(", ")}
                            {acts.length > 2 ? "…" : ""}
                        </div>
                    ) : null}
                </div>
                <button
                    type="button"
                    onClick={() => onMore(stop)}
                    className="shrink-0 rounded-md p-2 text-gray-500 hover:bg-gray-100"
                    aria-label="Stop actions"
                >
                    <MoreHorizontal className="h-4 w-4" />
                </button>
            </div>
            {checkin ? (
                <button
                    type="button"
                    onClick={() => onCheckin(stop)}
                    className="mt-2 inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-md bg-brand-sky px-3 py-2 text-sm font-semibold text-white hover:opacity-90"
                >
                    <MapPin className="h-4 w-4" /> Check-in
                </button>
            ) : null}
            {canEdit && visited && !report ? <p className="mt-1.5 text-[11px] text-amber-700">Visit report pending — tap ⋯ → Visit report (or send a voice note on WhatsApp).</p> : null}
        </div>
    );
}
