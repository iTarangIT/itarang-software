"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Loader2, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import type { OperatorRow, StaffOption, TranscriptTarget } from "./types";

export function OperatorTable({
    operators,
    staff = [],
    loading,
    canWrite,
    trontek = false,
    onOpenTranscript,
    selectedId,
    onSelect,
    onChanged,
    onEdit,
    onDeleted,
}: {
    operators: OperatorRow[];
    /** E-390 — iTarang team members a number can be linked to. */
    staff?: StaffOption[];
    loading: boolean;
    canWrite: boolean;
    /** On Trontek's own page: no iTarang sales person, no company label. */
    trontek?: boolean;
    onOpenTranscript: (t: TranscriptTarget) => void;
    selectedId: string | null;
    onSelect: (o: OperatorRow) => void;
    onChanged: () => void;
    onEdit: (o: OperatorRow) => void;
    onDeleted: (id: string) => void;
}) {
    const [busyId, setBusyId] = useState<string | null>(null);

    async function toggleActive(op: OperatorRow) {
        setBusyId(op.id);
        try {
            const res = await fetch(`/api/admin/whatsapp-operators/${op.id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ isActive: !op.isActive }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(json?.error?.message || "Update failed");
            }
            toast.success(
                op.isActive
                    ? `${op.displayName} can no longer onboard from WhatsApp`
                    : `${op.displayName} re-activated`,
            );
            onChanged();
        } catch (err) {
            toast.error(
                err instanceof Error
                    ? err.message
                    : "Couldn't update this operator",
            );
        } finally {
            setBusyId(null);
        }
    }

    async function remove(op: OperatorRow) {
        const ok = await confirmDialog({
            title: `Delete ${op.displayName}?`,
            message: `+${op.waPhone} is removed from the onboarding team and can no longer onboard dealers on WhatsApp. This can't be undone.`,
            confirmText: "Delete",
            variant: "danger",
        });
        if (!ok) return;
        setBusyId(op.id);
        try {
            const res = await fetch(`/api/admin/whatsapp-operators/${op.id}`, { method: "DELETE" });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json?.error?.message || "Couldn't delete this number");
            toast.success(`${op.displayName} deleted`);
            onDeleted(op.id);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : "Couldn't delete this number");
        } finally {
            setBusyId(null);
        }
    }

    // E-390 — link the number to the sales person who uses it; Customer KYC on
    // WhatsApp then lists the dealers that person owns (Account ownership).
    async function setSalesPerson(op: OperatorRow, userId: string) {
        setBusyId(op.id);
        try {
            const res = await fetch(`/api/admin/whatsapp-operators/${op.id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ userId: userId || null }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json?.error?.message || "Update failed");
            toast.success(userId ? "Sales person linked" : "Sales person unlinked");
            onChanged();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : "Couldn't link the sales person");
        } finally {
            setBusyId(null);
        }
    }

    async function toggleAi(op: OperatorRow) {
        const next = !op.ai?.enabled;
        setBusyId(op.id);
        try {
            const res = await fetch(`/api/admin/whatsapp-operators/${op.id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ aiEnabled: next }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json?.error?.message || "Update failed");
            toast.success(`AI Assistant ${next ? "on" : "off"} for ${op.displayName}`);
            onChanged();
        } catch (err) {
            toast.error(err instanceof Error ? err.message : "Couldn't change the AI Assistant");
        } finally {
            setBusyId(null);
        }
    }

    const showAi = !trontek && operators.some((o) => o.ai);

    if (loading) {
        return (
            <div className="px-4 py-10 flex items-center justify-center text-ink-muted">
                <Loader2 className="h-5 w-5 animate-spin" />
            </div>
        );
    }

    if (operators.length === 0) {
        return (
            <div className="px-4 py-10 text-center text-sm text-ink-muted">
                No onboarding operators yet.
                <br />
                Add a team member&apos;s WhatsApp number to let them onboard
                dealers from their own phone.
            </div>
        );
    }

    return (
        <div className="overflow-x-auto">
            <table className="w-full text-sm">
                <thead>
                    <tr className="text-left text-xs uppercase tracking-wide text-ink-muted border-b border-border">
                        <th className="px-4 py-2 font-medium">Team member</th>
                        <th className="px-4 py-2 font-medium">WhatsApp</th>
                        <th className="px-4 py-2 font-medium text-right">
                            In progress
                        </th>
                        <th className="px-4 py-2 font-medium text-right">
                            Submitted
                        </th>
                        <th className="px-4 py-2 font-medium text-right">
                            Approved
                        </th>
                        {!trontek && (
                            <th className="px-4 py-2 font-medium" title="Customer KYC lists the dealers this person owns">
                                Sales person
                            </th>
                        )}
                        {showAi && (
                            <th className="px-4 py-2 font-medium" title="Use the AI Assistant on the Onboarding number">
                                AI Assistant
                            </th>
                        )}
                        <th className="px-4 py-2 font-medium">Status</th>
                        <th className="px-4 py-2" />
                    </tr>
                </thead>
                <tbody>
                    {operators.map((op) => (
                        <tr
                            key={op.id}
                            onClick={() => onSelect(op)}
                            className={`border-b border-border last:border-0 cursor-pointer transition-colors ${
                                selectedId === op.id
                                    ? "bg-surface-muted"
                                    : "hover:bg-surface-muted/60"
                            }`}
                        >
                            <td className="px-4 py-2.5">
                                <div className="font-medium text-ink">
                                    {op.displayName}
                                </div>
                                {op.trontek && !trontek && (
                                    <div className="text-xs text-ink-muted">Trontek</div>
                                )}
                                {op.email && (
                                    <div className="text-xs text-ink-muted">
                                        {op.email}
                                    </div>
                                )}
                            </td>
                            <td className="px-4 py-2.5 font-mono text-xs text-ink">
                                +{op.waPhone}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums">
                                {op.counts.draft}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums">
                                {op.counts.submitted}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums">
                                {op.counts.approved}
                            </td>
                            {!trontek && (
                            <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
                                {canWrite ? (
                                    <select
                                        className="max-w-[12rem] rounded border border-border bg-surface px-2 py-1 text-xs"
                                        value={op.userId ?? ""}
                                        disabled={busyId === op.id}
                                        onChange={(e) => void setSalesPerson(op, e.target.value)}
                                    >
                                        <option value="">— not linked —</option>
                                        {staff.map((s) => (
                                            <option key={s.id} value={s.id}>
                                                {s.name}
                                                {s.role ? ` (${s.role})` : ""}
                                            </option>
                                        ))}
                                    </select>
                                ) : (
                                    <span className="text-xs text-ink-muted">
                                        {staff.find((s) => s.id === op.userId)?.name ?? "—"}
                                    </span>
                                )}
                            </td>
                            )}
                            {showAi && (
                                <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
                                    {op.ai ? (
                                        <>
                                            {canWrite ? (
                                                <label className="inline-flex items-center gap-2 text-xs text-ink">
                                                    <input
                                                        type="checkbox"
                                                        checked={op.ai.enabled}
                                                        disabled={busyId === op.id}
                                                        onChange={() => void toggleAi(op)}
                                                        aria-label={`AI Assistant for ${op.displayName}`}
                                                    />
                                                    {op.ai.enabled ? "On" : "Off"}
                                                </label>
                                            ) : (
                                                <span className="text-xs text-ink">{op.ai.enabled ? "On" : "Off"}</span>
                                            )}
                                            <div className="text-xs text-ink-muted">
                                                {op.ai.linkedTo ? `Linked to ${op.ai.linkedTo}` : "Number not linked"}
                                            </div>
                                        </>
                                    ) : (
                                        <span className="text-xs text-ink-muted">—</span>
                                    )}
                                </td>
                            )}
                            <td className="px-4 py-2.5">
                                <span
                                    className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                                        op.isActive
                                            ? "bg-success/10 text-success"
                                            : "bg-ink-muted/10 text-ink-muted"
                                    }`}
                                >
                                    {op.isActive ? "Active" : "Deactivated"}
                                </span>
                            </td>
                            <td
                                className="px-4 py-2.5 text-right"
                                onClick={(e) => e.stopPropagation()}
                            >
                                {op.chatSessionId && (
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() =>
                                            onOpenTranscript({
                                                sessionId: op.chatSessionId!,
                                                title: `${op.displayName}'s chat`,
                                                subtitle: `+${op.waPhone}`,
                                            })
                                        }
                                    >
                                        <MessageSquare className="mr-1 h-3.5 w-3.5" />
                                        View chat
                                    </Button>
                                )}
                                {canWrite && (
                                    <div className="flex justify-end gap-2">
                                    {/* A Trontek salesperson is edited by their own manager. */}
                                    {!op.trontek && (
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            disabled={busyId === op.id}
                                            onClick={() => onEdit(op)}
                                        >
                                            Edit
                                        </Button>
                                    )}
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        disabled={busyId === op.id}
                                        onClick={() => toggleActive(op)}
                                    >
                                        {busyId === op.id ? (
                                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                        ) : op.isActive ? (
                                            "Deactivate"
                                        ) : (
                                            "Re-activate"
                                        )}
                                    </Button>
                                    {!op.trontek && (
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            className="text-danger"
                                            disabled={busyId === op.id || op.counts.total > 0}
                                            title={
                                                op.counts.total > 0
                                                    ? `Has ${op.counts.total} dealer file(s). Deactivate instead, so the files keep who onboarded them.`
                                                    : undefined
                                            }
                                            onClick={() => void remove(op)}
                                        >
                                            Delete
                                        </Button>
                                    )}
                                    </div>
                                )}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
