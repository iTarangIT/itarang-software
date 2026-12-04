"use client";

import { MapPin, MoreHorizontal } from "lucide-react";
import { PURPOSE_LABEL, STATUS_LABEL, isPurpose, type StopStatus } from "@/lib/pjp/pjpRules";
import { STATUS_CLASS, type StopRow } from "./pjpClient";

export function StopCard({
    stop,
    lock,
    canEdit,
    onCheckin,
    onMore,
}: {
    stop: StopRow;
    lock: "past" | "today" | "open";
    canEdit: boolean;
    onCheckin: (stop: StopRow) => void;
    onMore: (stop: StopRow) => void;
}) {
    const status = stop.plan_status as StopStatus;
    const checkin = canEdit && lock === "today" && status === "planned";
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
                        {stop.source === "whatsapp" ? <span className="text-[11px] text-gray-500">· WA</span> : null}
                    </div>
                    {stop.remark ? <div className="mt-1 truncate text-xs text-gray-600">{stop.remark}</div> : null}
                    {stop.skip_reason && status !== "planned" ? <div className="mt-1 text-xs text-gray-500">{stop.skip_reason}</div> : null}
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
        </div>
    );
}
