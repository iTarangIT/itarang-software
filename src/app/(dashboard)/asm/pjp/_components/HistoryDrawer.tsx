"use client";

import { useQuery } from "@tanstack/react-query";
import { Sheet } from "./Sheet";
import Link from "next/link";
import { ACTION_LABEL, SOURCE_LABEL, api, changeDetail, fmtWhen, type AuditRow } from "./pjpClient";

type Row = AuditRow & { dealer_name?: string | null };

export function HistoryList({ rows }: { rows: Row[] }) {
    if (rows.length === 0) return <p className="text-sm text-gray-500">No changes yet.</p>;
    return (
        <ul className="divide-y divide-gray-100">
            {rows.map((r) => (
                <li key={r.id} className="py-2 text-sm">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                        <span className="font-medium text-gray-900">
                            {ACTION_LABEL[r.action] ?? r.action}
                            {r.dealer_name ? <span className="font-normal text-gray-600"> · {r.dealer_name}</span> : null}
                        </span>
                        <span className="text-xs text-gray-500">{fmtWhen(r.created_at)}</span>
                    </div>
                    <div className="text-xs text-gray-600">
                        by {r.performed_by_name ?? (r.source === "auto" ? "system" : "–")} · {SOURCE_LABEL[r.source ?? ""] ?? r.source ?? "–"}
                        {changeDetail(r.action, r.old_data, r.new_data) ? ` · ${changeDetail(r.action, r.old_data, r.new_data)}` : ""}
                    </div>
                </li>
            ))}
        </ul>
    );
}

export function HistoryDrawer({ open, onClose, weekStart, owner = null }: { open: boolean; onClose: () => void; weekStart: string; owner?: string | null }) {
    const q = useQuery({
        queryKey: ["pjp-history", weekStart, owner],
        queryFn: () => api<{ rows: Row[] }>(`/api/pjp/history?start=${weekStart}${owner ? `&owner=${encodeURIComponent(owner)}` : ""}`),
        enabled: open,
    });
    return (
        <Sheet open={open} onClose={onClose} title="This week's changes">
            <Link href="/leads/team/pjp" className="mb-3 inline-block text-xs font-medium text-emerald-700 hover:underline">
                Search by date, dealer or change type and download CSV →
            </Link>
            {q.isLoading ? <p className="text-sm text-gray-500">Loading…</p> : q.error ? <p className="text-sm text-rose-600">{(q.error as Error).message}</p> : <HistoryList rows={q.data?.rows ?? []} />}
        </Sheet>
    );
}
