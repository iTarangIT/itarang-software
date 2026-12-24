"use client";

// Settings → AI callbacks (D8). Who takes the callbacks Priya promises on
// UNOWNED leads (in turn — a lead with an owner keeps its owner), and whether
// the lead is pushed into that ISR's own NeoDove campaign 15 minutes before the
// promised time. The push stays off until the one-off NeoDove test passes.

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, Loader2, X } from "lucide-react";

import { Button } from "@/components/ui/button";

type Settings = {
    ownerIds: string[];
    neodovePush: boolean;
    alertFallback?: boolean;
    updatedAt: string | null;
};
type OnTime = { userId: string; name: string | null; due: number; onTime: number; pct: number | null };
// /api/admin/users answers user_id. This read `id` before 5 Nov 2026: every
// option had no value, so the picker saved the option TEXT ("Name (role)") as
// an owner id and the round-robin could never assign anyone.
type UserOption = { user_id: string; name: string | null; role: string | null };

const QUERY_KEY = ["callback-loop-settings"];

export function CallbackLoopForm() {
    const qc = useQueryClient();
    const [draft, setDraft] = useState<{ ownerIds: string[]; neodovePush: boolean; alertFallback: boolean } | null>(null);
    const [pick, setPick] = useState("");
    const [saving, setSaving] = useState(false);

    const settingsQ = useQuery({
        queryKey: QUERY_KEY,
        queryFn: async () => {
            const res = await fetch("/api/admin/settings/callback-loop", { cache: "no-store" });
            const json = await res.json();
            if (!res.ok || !json.success) throw new Error(json?.error?.message ?? "Failed to load");
            return json.data as { settings: Settings; onTime: OnTime[] };
        },
    });
    const usersQ = useQuery({
        queryKey: ["callback-loop-users"],
        queryFn: async () => {
            const res = await fetch("/api/admin/users?roles=inside_sales_rep,asm", { cache: "no-store" });
            const json = await res.json();
            return (json?.data?.users ?? []) as UserOption[];
        },
    });

    if (settingsQ.isLoading) {
        return (
            <div className="flex items-center gap-2 py-8 text-sm text-ink-muted">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading…
            </div>
        );
    }
    if (settingsQ.error || !settingsQ.data) {
        return <div className="py-8 text-sm text-red-600">Failed to load the callback settings.</div>;
    }

    const saved = settingsQ.data.settings;
    const onTime = settingsQ.data.onTime ?? [];
    const current = draft ?? { ownerIds: saved.ownerIds, neodovePush: saved.neodovePush, alertFallback: saved.alertFallback === true };
    const users = usersQ.data ?? [];
    const nameOf = (id: string) => users.find((u) => u.user_id === id)?.name ?? id;
    const dirty = draft !== null;

    const update = (next: Partial<typeof current>) => setDraft({ ...current, ...next });
    const move = (i: number, d: -1 | 1) => {
        const ids = [...current.ownerIds];
        const j = i + d;
        if (j < 0 || j >= ids.length) return;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        update({ ownerIds: ids });
    };

    async function save() {
        setSaving(true);
        try {
            const res = await fetch("/api/admin/settings/callback-loop", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(current),
            });
            const json = await res.json();
            if (!res.ok || !json.success) throw new Error(json?.error?.message ?? "Save failed");
            setDraft(null);
            qc.invalidateQueries({ queryKey: QUERY_KEY });
            toast.success("Saved.");
        } catch (err) {
            toast.error(err instanceof Error ? err.message : "Save failed");
        } finally {
            setSaving(false);
        }
    }

    return (
        <div className="space-y-5">
            <div>
                <h3 className="text-sm font-semibold text-ink">AI-call callbacks</h3>
                <p className="mt-1 text-xs text-ink-muted">
                    When Priya promises a callback, raises a complaint, or qualifies a dealer, the lead stays with
                    its current owner. A lead with no owner waits in Ready to assign for the Sales Head, unless
                    people are added below: then it goes to the next person on the list, in turn. The owner gets a
                    reminder with the call brief 15 minutes before the promised time, and the Sales Head is told if
                    there is no call 30 minutes after it.
                </p>
            </div>

            <div className="space-y-2">
                <p className="text-xs font-medium text-ink">Callback owners (in turn)</p>
                {current.ownerIds.length === 0 ? (
                    <p className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-ink-muted">
                        Nobody — leads with no owner go to Ready to assign, and the Sales Head assigns them.
                    </p>
                ) : (
                    <ol className="space-y-1">
                        {current.ownerIds.map((id, i) => (
                            <li
                                key={id}
                                className="flex items-center gap-2 rounded-md border border-border bg-surface-subtle px-3 py-1.5 text-xs text-ink"
                            >
                                <span className="w-4 text-ink-muted">{i + 1}.</span>
                                <span className="flex-1">{nameOf(id)}</span>
                                <button type="button" onClick={() => move(i, -1)} aria-label="Move up" className="text-ink-muted hover:text-ink">
                                    <ArrowUp className="h-3 w-3" />
                                </button>
                                <button type="button" onClick={() => move(i, 1)} aria-label="Move down" className="text-ink-muted hover:text-ink">
                                    <ArrowDown className="h-3 w-3" />
                                </button>
                                <button
                                    type="button"
                                    onClick={() => update({ ownerIds: current.ownerIds.filter((x) => x !== id) })}
                                    aria-label={`Remove ${nameOf(id)}`}
                                    className="text-ink-muted hover:text-red-600"
                                >
                                    <X className="h-3 w-3" />
                                </button>
                            </li>
                        ))}
                    </ol>
                )}
                <div className="flex gap-2">
                    <select
                        value={pick}
                        onChange={(e) => setPick(e.target.value)}
                        className="flex-1 rounded-md border border-border bg-surface px-3 py-2 text-sm"
                    >
                        <option value="">Add an ISR…</option>
                        {users
                            .filter((u) => !current.ownerIds.includes(u.user_id))
                            .map((u) => (
                                <option key={u.user_id} value={u.user_id}>
                                    {u.name ?? u.user_id}
                                    {u.role ? ` (${u.role.replace(/_/g, " ")})` : ""}
                                </option>
                            ))}
                    </select>
                    <Button
                        type="button"
                        variant="outline"
                        disabled={!pick}
                        onClick={() => {
                            update({ ownerIds: [...current.ownerIds, pick] });
                            setPick("");
                        }}
                    >
                        Add
                    </Button>
                </div>
            </div>

            <label className="flex items-start gap-2 text-sm text-ink">
                <input
                    type="checkbox"
                    className="mt-1"
                    checked={current.neodovePush}
                    onChange={(e) => update({ neodovePush: e.target.checked })}
                />
                <span>
                    Push callbacks to NeoDove
                    <span className="block text-xs text-ink-muted">
                        As soon as a callback is assigned, the lead is sent to the ISR&apos;s own NeoDove campaign
                        with the brief (retried 15 minutes before it is due if that did not go through). Turn on only
                        after the one-off test: an owned test lead reaches her NeoDove list and her call comes back
                        under her name.
                    </span>
                </span>
            </label>

            <label className="flex items-start gap-2 text-sm text-ink">
                <input
                    type="checkbox"
                    className="mt-1"
                    checked={current.alertFallback}
                    onChange={(e) => update({ alertFallback: e.target.checked })}
                />
                <span>
                    Missed-callback alert by bell and email too (until WhatsApp is approved)
                    <span className="block text-xs text-ink-muted">
                        30 minutes after a missed callback, the ISR&apos;s manager also gets a bell and an email (the Sales
                        Head already does). Use it until Meta approves the WhatsApp template: plain WhatsApp reaches only
                        people who messaged the CRM number in the last 24 hours. Waiting for Kartik&apos;s OK.
                    </span>
                </span>
            </label>

            <div className="space-y-2">
                <p className="text-xs font-medium text-ink">Promised callbacks made within 30 minutes — last 7 days</p>
                {onTime.length === 0 ? (
                    <p className="text-xs text-ink-muted">No callback fell due in the last 7 days.</p>
                ) : (
                    <table className="w-full text-xs">
                        <thead className="text-left text-ink-muted">
                            <tr>
                                <th className="py-1 font-medium">Owner</th>
                                <th className="py-1 font-medium text-right">Due</th>
                                <th className="py-1 font-medium text-right">On time</th>
                                <th className="py-1 font-medium text-right">%</th>
                            </tr>
                        </thead>
                        <tbody>
                            {onTime.map((r) => (
                                <tr key={r.userId} className="border-t border-border">
                                    <td className="py-1">{r.name ?? r.userId}</td>
                                    <td className="py-1 text-right tabular-nums">{r.due}</td>
                                    <td className="py-1 text-right tabular-nums">{r.onTime}</td>
                                    <td className="py-1 text-right tabular-nums">{r.pct == null ? "—" : `${r.pct}%`}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
                <p className="text-[11px] text-ink-muted">
                    On time = a call or visit logged between 15 minutes before and 30 minutes after the time Priya promised.
                </p>
            </div>

            <div className="flex items-center gap-3">
                <Button onClick={save} disabled={!dirty || saving}>
                    {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                    Save
                </Button>
                {dirty && (
                    <button type="button" className="text-sm text-ink-muted hover:text-ink" onClick={() => setDraft(null)}>
                        Discard
                    </button>
                )}
                {saved.updatedAt && (
                    <span className="text-[11px] text-ink-muted">
                        Last changed {new Date(saved.updatedAt).toLocaleString("en-IN")}
                    </span>
                )}
            </div>
        </div>
    );
}
