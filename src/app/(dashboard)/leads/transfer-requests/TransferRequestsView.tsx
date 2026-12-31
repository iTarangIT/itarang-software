"use client";

import { useState } from "react";
import Link from "next/link";
import { Seg } from "@/components/asm-mobile/kit";
import { useAsmMobile } from "@/components/asm-mobile/useAsmMobile";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, X } from "lucide-react";
import { STATUS_LABEL, type TransferRequestStatus } from "@/lib/leads/transferRequestRules";

type Row = {
    id: string;
    lead_id: string;
    dealer_name: string | null;
    city: string | null;
    requested_by: string;
    requested_by_name: string | null;
    requested_by_role: string | null;
    from_owner_id: string | null;
    from_owner_name: string | null;
    from_owner_role: string | null;
    status: TransferRequestStatus;
    note: string | null;
    context: { source?: string; planned_date?: string | null; purpose?: string | null } | null;
    decided_by_name: string | null;
    decided_at: string | null;
    decision_note: string | null;
    created_at: string;
    can_decide?: boolean;
    can_cancel?: boolean;
};

type Tab = "decide" | "mine";

async function call<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
    const { json, ...rest } = init ?? {};
    const res = await fetch(path, { ...rest, headers: { "content-type": "application/json" }, body: json === undefined ? undefined : JSON.stringify(json), cache: "no-store" });
    const body = (await res.json().catch(() => null)) as { success?: boolean; data?: T; error?: { message?: string } } | null;
    if (!res.ok || body?.success === false) throw new Error(body?.error?.message ?? `Request failed (${res.status})`);
    return body!.data as T;
}

const roleWord = (r: string | null | undefined) => {
    const x = (r ?? "").toLowerCase();
    return x === "asm" ? "ASM" : x === "inside_sales_rep" ? "ISR" : x === "sales_head" ? "Sales Head" : x ? x.replace(/_/g, " ") : "";
};
const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const tone: Record<TransferRequestStatus, string> = {
    pending: "bg-sky-100 text-sky-800",
    approved: "bg-emerald-100 text-emerald-800",
    declined: "bg-rose-100 text-rose-700",
    cancelled: "bg-gray-100 text-gray-600",
};

export function TransferRequestsView({ me, initialTab }: { me: string; initialTab: Tab }) {
    const phone = useAsmMobile();
    const qc = useQueryClient();
    const [tab, setTab] = useState<Tab>(initialTab);
    const [busy, setBusy] = useState<string | null>(null);
    const [noteFor, setNoteFor] = useState<{ id: string; action: "decline" | "approve" } | null>(null);
    const [note, setNote] = useState("");

    const q = useQuery({
        queryKey: ["transfer-requests", tab],
        queryFn: () => call<{ enabled: boolean; rows: Row[] }>(`/api/leads/transfer-requests?scope=${tab === "mine" ? "mine" : "all"}`),
        retry: false,
    });
    const rows = q.data?.rows ?? [];
    const open = rows.filter((r) => r.status === "pending");
    const closed = rows.filter((r) => r.status !== "pending");

    async function act(id: string, action: "approve" | "decline" | "cancel", withNote?: string | null) {
        setBusy(id);
        try {
            await call(`/api/leads/transfer-requests/${id}`, { method: "POST", json: { action, note: withNote ?? null } });
            toast.success(action === "approve" ? "Lead transferred to the requester." : action === "decline" ? "Request declined." : "Request withdrawn.");
            setNoteFor(null);
            setNote("");
            qc.invalidateQueries({ queryKey: ["transfer-requests"] });
            qc.invalidateQueries({ queryKey: ["pjp-transfer-requests"] });
        } catch (e) {
            toast.error((e as Error).message);
        } finally {
            setBusy(null);
        }
    }

    const Card = ({ r }: { r: Row }) => {
        const mine = r.requested_by === me;
        const leadHref = `/leads/${r.lead_id}`;
        return (
            <li className="rounded-xl border border-gray-200 bg-white p-3 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                        <div className="flex items-center gap-2">
                            <Link href={leadHref} className="truncate font-medium text-gray-900 hover:underline">
                                {r.dealer_name ?? "Lead"}
                            </Link>
                            {r.city ? <span className="text-xs text-gray-500">{r.city}</span> : null}
                            <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${tone[r.status]}`}>{STATUS_LABEL[r.status]}</span>
                        </div>
                        <div className="mt-1 text-sm text-gray-700">
                            <span className="font-medium">{mine ? "You" : r.requested_by_name ?? "Someone"}</span>
                            {!mine && roleWord(r.requested_by_role) ? ` (${roleWord(r.requested_by_role)})` : ""} asked for this lead, currently with{" "}
                            <span className="font-medium">{r.from_owner_id === me ? "you" : r.from_owner_name ?? "another owner"}</span>
                            {r.from_owner_id !== me && roleWord(r.from_owner_role) ? ` (${roleWord(r.from_owner_role)})` : ""}.
                            {r.context?.planned_date ? ` Planned visit: ${r.context.planned_date}.` : ""}
                            {r.context?.source === "pjp" ? " From the PJP plan." : ""}
                        </div>
                        {r.note ? <div className="mt-1 text-sm text-gray-600">“{r.note}”</div> : null}
                        <div className="mt-1 text-xs text-gray-500">
                            Asked {when(r.created_at)}
                            {r.decided_at ? ` · ${STATUS_LABEL[r.status]} by ${r.decided_by_name ?? "—"} ${when(r.decided_at)}` : ""}
                            {r.decision_note ? ` · “${r.decision_note}”` : ""}
                        </div>
                    </div>
                    {r.status === "pending" ? (
                        <div className={phone ? "m-grow flex w-full items-center gap-2" : "flex shrink-0 items-center gap-2"}>
                            {r.can_decide ? (
                                <>
                                    <button
                                        type="button"
                                        disabled={busy === r.id}
                                        onClick={() => setNoteFor({ id: r.id, action: "approve" })}
                                        className="inline-flex min-h-[40px] items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
                                    >
                                        <Check className="h-4 w-4" /> Approve
                                    </button>
                                    <button
                                        type="button"
                                        disabled={busy === r.id}
                                        onClick={() => setNoteFor({ id: r.id, action: "decline" })}
                                        className="inline-flex min-h-[40px] items-center gap-1 rounded-md border border-rose-300 bg-white px-3 py-1.5 text-sm font-medium text-rose-700 disabled:opacity-50"
                                    >
                                        <X className="h-4 w-4" /> Decline
                                    </button>
                                </>
                            ) : null}
                            {r.can_cancel ? (
                                <button
                                    type="button"
                                    disabled={busy === r.id}
                                    onClick={() => act(r.id, "cancel")}
                                    className="min-h-[40px] rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700 disabled:opacity-50"
                                >
                                    Withdraw
                                </button>
                            ) : null}
                        </div>
                    ) : null}
                </div>
                {noteFor?.id === r.id ? (
                    <div className="mt-3 rounded-md border border-gray-200 bg-gray-50 p-3">
                        <label className="block text-sm text-gray-700">
                            {noteFor.action === "approve" ? "Note to the requester (optional)" : "Why not? (optional, the requester sees it)"}
                            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm" />
                        </label>
                        <div className="mt-2 flex items-center justify-end gap-2">
                            <button type="button" onClick={() => setNoteFor(null)} className="min-h-[40px] rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700">
                                Back
                            </button>
                            <button
                                type="button"
                                disabled={busy === r.id}
                                onClick={() => act(r.id, noteFor.action, note)}
                                className={`min-h-[40px] rounded-md px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50 ${noteFor.action === "approve" ? "bg-emerald-600" : "bg-rose-600"}`}
                            >
                                {busy === r.id ? "Saving…" : noteFor.action === "approve" ? "Confirm transfer" : "Confirm decline"}
                            </button>
                        </div>
                    </div>
                ) : null}
            </li>
        );
    };

    return (
        <div className="space-y-4">
            {phone && (
                <Seg
                    label="Requests"
                    value={tab}
                    options={[
                        ["decide", "For me to decide"],
                        ["mine", "My requests"],
                    ]}
                    onChange={setTab}
                />
            )}
            <div className="m-hide flex gap-1 rounded-lg border border-gray-200 bg-gray-50 p-1 text-sm">
                {(["decide", "mine"] as Tab[]).map((t) => (
                    <button
                        key={t}
                        type="button"
                        onClick={() => setTab(t)}
                        className={`min-h-[40px] flex-1 rounded-md px-3 font-medium ${tab === t ? "bg-white text-gray-900 shadow-sm" : "text-gray-600"}`}
                    >
                        {t === "decide" ? "For me to decide" : "My requests"}
                    </button>
                ))}
            </div>

            {q.isLoading ? <div className="h-24 animate-pulse rounded-xl bg-gray-100" /> : null}
            {q.error ? <p className="text-sm text-rose-700">{(q.error as Error).message}</p> : null}

            {q.data ? (
                <>
                    <section>
                        <h2 className="text-sm font-semibold text-gray-800">Open · {open.length}</h2>
                        {open.length === 0 ? (
                            <p className="mt-1 text-sm text-gray-500">{tab === "mine" ? "You have no open requests." : "Nothing waiting for you."}</p>
                        ) : (
                            <ul className="mt-2 space-y-2">
                                {open.map((r) => (
                                    <Card key={r.id} r={r} />
                                ))}
                            </ul>
                        )}
                    </section>
                    {closed.length > 0 ? (
                        <section>
                            <h2 className="text-sm font-semibold text-gray-800">Last 30 days · {closed.length}</h2>
                            <ul className="mt-2 space-y-2">
                                {closed.map((r) => (
                                    <Card key={r.id} r={r} />
                                ))}
                            </ul>
                        </section>
                    ) : null}
                </>
            ) : null}
        </div>
    );
}
