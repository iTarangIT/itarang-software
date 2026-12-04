"use client";

import { useQuery } from "@tanstack/react-query";
import { Sheet } from "./Sheet";
import { ACTION_LABEL, SOURCE_LABEL, api, fmtWhen, type AuditRow } from "./pjpClient";

type Row = AuditRow & { dealer_name?: string | null };

function detail(r: Row): string {
    const n = (r.new_data ?? {}) as Record<string, unknown>;
    const o = (r.old_data ?? {}) as Record<string, unknown>;
    const bits: string[] = [];
    if (r.action === "pjp_stop_add" && n.planned_date) bits.push(`${n.dealer ?? ""} on ${n.planned_date} · ${n.purpose ?? ""}`);
    if (r.action === "pjp_stop_drop") bits.push(String(n.reason_text ?? n.reason ?? ""), n.moved_to_date ? `→ ${n.moved_to_date}` : "");
    if (r.action === "pjp_stop_move") bits.push(`${o.planned_date ?? "?"} → ${n.planned_date ?? "?"}`);
    if (r.action === "pjp_stop_purpose") bits.push(`${o.purpose ?? ""} → ${n.purpose ?? ""}`.trim() === "→" ? `remark: ${n.remark ?? ""}` : `${o.purpose ?? ""} → ${n.purpose ?? ""}`);
    if (r.action === "pjp_day_off") bits.push(`${n.date}: ${n.reason ?? "working day"}`);
    if (r.action === "pjp_stop_matched") bits.push(String(n.plan_status ?? ""));
    if (r.action === "pjp_week_close") bits.push(`adherence ${(n as { adherence_pct?: number | null }).adherence_pct ?? "–"}%`);
    return bits.filter(Boolean).join(" ");
}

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
                        {detail(r) ? ` · ${detail(r)}` : ""}
                    </div>
                </li>
            ))}
        </ul>
    );
}

export function HistoryDrawer({ open, onClose, weekStart }: { open: boolean; onClose: () => void; weekStart: string }) {
    const q = useQuery({
        queryKey: ["pjp-history", weekStart],
        queryFn: () => api<{ rows: Row[] }>(`/api/pjp/history?start=${weekStart}`),
        enabled: open,
    });
    return (
        <Sheet open={open} onClose={onClose} title="This week's changes">
            {q.isLoading ? <p className="text-sm text-gray-500">Loading…</p> : q.error ? <p className="text-sm text-rose-600">{(q.error as Error).message}</p> : <HistoryList rows={q.data?.rows ?? []} />}
        </Sheet>
    );
}
