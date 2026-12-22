"use client";

// BRD §0.11 — admin bulk actions on selected leads. Surfaces when leads are
// checked in the alert panels. Desktop-only (mobile is read-only in V1).

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { bulkSkipWarning, type BulkResult } from "@/lib/leads/bulkSkipText";
import { readProgressStream } from "@/lib/api/progressStream";
import {
    Download,
    FileSpreadsheet,
    Loader2,
    Repeat,
    Route,
    X,
    XCircle,
} from "lucide-react";
import { Modal } from "@/app/(dashboard)/inside-sales/_components/Modal";
import { Button } from "@/components/ui/button";
import {
    HIGH_IMPACT_LOST_REASONS,
    LOST_REASON,
} from "@/lib/lifecycle/transitions";
import type { UserOption } from "@/lib/admin/types";
import { userOptionRole } from "@/lib/admin/userOptionLabel";
import { lostReasonWords } from "@/lib/leads/lostReasons";

type Mode = null | "reassign" | "mark_lost";

// Reassign targets, split so nobody has to read "(asm)" / "(inside_sales_rep)"
// off a mixed list. `partner` sits with ISR: assignLeadOwner gives it the same
// path (owner + Assigned_Not_Contacted), not the ASM transfer.
const TARGET_GROUPS = {
    isr: { label: "ISR", roles: "inside_sales_rep,partner" },
    // trontek=all: Trontek executives too, the ones without a login shown but not offered.
    asm: { label: "ASM", roles: "asm&trontek=all" },
} as const;
type TargetGroup = keyof typeof TARGET_GROUPS;

export function BulkActionBar({
    selectedIds,
    onClear,
    onActionDone,
    reassignSignal,
}: {
    selectedIds: string[];
    onClear: () => void;
    onActionDone: () => void;
    /**
     * R-15 — bump to open the reassign dialog straight away (the needs-attention
     * list's per-row Reassign button). Undefined / 0 = never auto-open.
     */
    reassignSignal?: number;
}) {
    const [mode, setMode] = useState<Mode>(null);
    useEffect(() => {
        if (reassignSignal) setMode("reassign");
    }, [reassignSignal]);
    const [targetUserId, setTargetUserId] = useState("");
    const [targetGroup, setTargetGroup] = useState<TargetGroup>("isr");
    // Reassign is two clicks: Apply shows "Assign N leads to X?", Confirm sends.
    const [confirming, setConfirming] = useState(false);
    const [lostReason, setLostReason] = useState<string>(LOST_REASON[0]);
    const [reason, setReason] = useState("");
    // ID 57 — the two answers the single-lead Mark Lost asks for.
    const [competitorName, setCompetitorName] = useState("");
    const [confirmedHighImpact, setConfirmedHighImpact] = useState(false);
    const [busy, setBusy] = useState(false);
    // Leads done so far in the running Reassign / Mark Lost; null = not running.
    const [progress, setProgress] = useState<number | null>(null);
    // Which download is in flight, so the spinner lands on the button that was
    // actually clicked — `busy` alone is shared with the modal and would spin
    // both export buttons at once.
    const [downloading, setDownloading] = useState<
        null | "export" | "export_touchpoints" | "export_tracking"
    >(null);

    // Keyed by group, never the bare ["admin-user-options"] the default-list
    // pickers share (see LEAD_ASSIGNEE_ROLES in lib/leads/access.ts).
    const usersQuery = useQuery<{ success: true; data: { users: UserOption[] } }>({
        queryKey: ["admin-user-options", "bulk", targetGroup],
        enabled: mode === "reassign",
        queryFn: async () => {
            const res = await fetch(
                `/api/admin/users?roles=${TARGET_GROUPS[targetGroup].roles}`,
                { cache: "no-store" },
            );
            if (!res.ok) throw new Error("Failed to load users");
            return res.json();
        },
        staleTime: 5 * 60 * 1000,
    });
    const users = usersQuery.data?.data.users ?? [];
    const targetUser = users.find((u) => u.user_id === targetUserId) ?? null;
    const n = selectedIds.length;
    const leadsWord = `${n.toLocaleString("en-IN")} lead${n === 1 ? "" : "s"}`;

    function closeModal() {
        setMode(null);
        setConfirming(false);
    }

    const highImpact = (HIGH_IMPACT_LOST_REASONS as readonly string[]).includes(
        lostReason,
    );

    // Both exports are the same download: POST the selection, take the file
    // back as a blob, hand it to a synthetic anchor. The response also carries
    // Content-Disposition, but with a blob: URL the client-side `download`
    // attribute is what names the saved file.
    async function downloadExport(
        action: "export" | "export_touchpoints" | "export_tracking",
        filename: string,
    ) {
        setBusy(true);
        setDownloading(action);
        try {
            const res = await fetch("/api/admin/leads/bulk", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action, lead_ids: selectedIds }),
            });
            if (!res.ok) {
                // Failures come back as JSON (withErrorHandler), successes as a
                // file — so only try to read a message when it isn't the file.
                let message = "Export failed";
                try {
                    const json = await res.json();
                    message = json?.error?.message ?? message;
                } catch {
                    /* non-JSON body — keep the generic message */
                }
                throw new Error(message);
            }
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = filename;
            a.click();
            URL.revokeObjectURL(url);
            toast.success(
                `Downloaded ${filename} — ${selectedIds.length} lead${
                    selectedIds.length === 1 ? "" : "s"
                }.`,
            );
        } catch (e) {
            toast.error((e as Error).message);
        } finally {
            setBusy(false);
            setDownloading(null);
        }
    }

    async function submit() {
        if (mode === "reassign" && !targetUserId) {
            toast.error("Pick a user to reassign to.");
            return;
        }
        if (reason.trim().length < 5) {
            toast.error("Enter a reason (min 5 characters).");
            return;
        }
        if (mode === "mark_lost" && lostReason === "lost_to_competition" && !competitorName.trim()) {
            toast.error("Name the competitor.");
            return;
        }
        if (mode === "mark_lost" && highImpact && !confirmedHighImpact) {
            toast.error("Tick the confirmation for this high-impact reason.");
            return;
        }
        if (mode === "reassign" && !confirming) {
            setConfirming(true);
            return;
        }
        setBusy(true);
        setProgress(0);
        try {
            const res = await fetch("/api/admin/leads/bulk", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    action: mode,
                    stream: true,
                    lead_ids: selectedIds,
                    target_user_id:
                        mode === "reassign" ? targetUserId : undefined,
                    lost_reason: mode === "mark_lost" ? lostReason : undefined,
                    competitor_name:
                        mode === "mark_lost" && lostReason === "lost_to_competition"
                            ? competitorName.trim()
                            : undefined,
                    confirmed_high_impact:
                        mode === "mark_lost" && highImpact ? confirmedHighImpact : undefined,
                    reason: reason.trim(),
                }),
            });
            const data = await readProgressStream<BulkResult>(res, (done) => setProgress(done));
            // ID 233: the done count in green; every skipped lead named, with its
            // reason, in a yellow warning that stays until closed.
            toast.success(
                mode === "mark_lost"
                    ? `${data.affected} marked lost.`
                    : `Done — ${data.affected} updated.`,
            );
            const skipWarning = bulkSkipWarning(data);
            if (skipWarning) toast.warning(skipWarning, { duration: Infinity, closeButton: true });
            closeModal();
            setReason("");
            setTargetUserId("");
            setCompetitorName("");
            setConfirmedHighImpact(false);
            onActionDone();
        } catch (e) {
            toast.error((e as Error).message);
        } finally {
            setBusy(false);
            setProgress(null);
        }
    }

    return (
        <>
            <div className="hidden md:flex items-center gap-2 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2">
                <span className="text-sm font-semibold text-brand-800">
                    {selectedIds.length} selected
                </span>
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setMode("reassign")}
                >
                    <Repeat className="h-3.5 w-3.5 mr-1" />
                    Reassign
                </Button>
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setMode("mark_lost")}
                >
                    <XCircle className="h-3.5 w-3.5 mr-1" />
                    Mark Lost
                </Button>
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => downloadExport("export", "leads_export.csv")}
                    disabled={busy}
                >
                    {downloading === "export" ? (
                        <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                    ) : (
                        <Download className="h-3.5 w-3.5 mr-1" />
                    )}
                    Export CSV
                </Button>
                {/* The CSV above is the lead ROWS. This is their activity log —
                    every touchpoint and status change of every selected lead,
                    in one workbook. */}
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                        downloadExport(
                            "export_touchpoints",
                            "lead_touchpoint_history.xlsx",
                        )
                    }
                    disabled={busy}
                    title="Download the touchpoint history of every selected lead as an Excel workbook"
                >
                    {downloading === "export_touchpoints" ? (
                        <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                    ) : (
                        <FileSpreadsheet className="h-3.5 w-3.5 mr-1" />
                    )}
                    Export Touchpoints
                </Button>
                {/* E-295. The journey, not the log: who held each lead, for
                    how long, and what they did while holding it — HOLD and
                    ACTION rows per lead, oldest first. */}
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                        downloadExport("export_tracking", "lead-tracking.csv")
                    }
                    disabled={busy}
                    title="Download the ownership journey of every selected lead — who held it, for how long, what they did — as one CSV"
                >
                    {downloading === "export_tracking" ? (
                        <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                    ) : (
                        <Route className="h-3.5 w-3.5 mr-1" />
                    )}
                    Lead Tracking CSV
                </Button>
                <button
                    type="button"
                    onClick={onClear}
                    className="ml-1 text-brand-500 hover:text-brand-700"
                    aria-label="Clear selection"
                >
                    <X className="h-4 w-4" />
                </button>
            </div>

            <Modal
                open={mode !== null}
                onClose={closeModal}
                title={
                    mode === "reassign"
                        ? "Bulk Reassign"
                        : "Bulk Mark Lost"
                }
                subtitle={`${leadsWord} selected`}
                width="sm"
                footer={
                    <>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() =>
                                confirming ? setConfirming(false) : closeModal()
                            }
                            disabled={busy}
                        >
                            {confirming ? "Back" : "Cancel"}
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            onClick={submit}
                            disabled={busy}
                        >
                            {busy && (
                                <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                            )}
                            {progress !== null
                                ? `${progress.toLocaleString("en-IN")} of ${n.toLocaleString("en-IN")} done`
                                : mode !== "reassign"
                                ? "Apply"
                                : confirming
                                  ? "Confirm"
                                  : `Assign ${leadsWord}${
                                        targetUser
                                            ? ` to ${targetUser.name ?? targetUser.email}`
                                            : ""
                                    }`}
                        </Button>
                    </>
                }
            >
                <div className="space-y-4">
                    {progress !== null && (
                        <div role="status">
                            <div className="h-2 overflow-hidden rounded-full bg-brand-50">
                                <div
                                    className="h-full bg-brand-600 transition-all"
                                    style={{ width: `${n ? Math.min(100, (progress / n) * 100) : 0}%` }}
                                />
                            </div>
                            <p className="mt-1.5 text-xs text-ink-muted">
                                A large selection can take several minutes. Keep this
                                page open to see the result.
                            </p>
                        </div>
                    )}
                    {mode === "reassign" && confirming && (
                        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                            Assign <strong>{leadsWord}</strong> to{" "}
                            <strong>
                                {targetUser?.name ?? targetUser?.email ?? "the selected user"}
                            </strong>{" "}
                            ({TARGET_GROUPS[targetGroup].label})? Each lead gets a
                            touchpoint with your reason. Leads with a booked field
                            visit stay with their ASM.
                        </div>
                    )}
                    {mode === "reassign" && !confirming && (
                        <div>
                            <label className="block text-xs font-medium text-ink-muted mb-1">
                                Reassign to
                            </label>
                            <div
                                role="radiogroup"
                                aria-label="Assign to role"
                                className="mb-2 inline-flex rounded-md border border-border p-0.5"
                            >
                                {(Object.keys(TARGET_GROUPS) as TargetGroup[]).map((g) => (
                                    <button
                                        key={g}
                                        type="button"
                                        role="radio"
                                        aria-checked={targetGroup === g}
                                        onClick={() => {
                                            setTargetGroup(g);
                                            setTargetUserId("");
                                        }}
                                        className={`rounded px-3 py-1 text-xs font-semibold ${
                                            targetGroup === g
                                                ? "bg-brand-600 text-white"
                                                : "text-ink-muted hover:bg-brand-50"
                                        }`}
                                    >
                                        {TARGET_GROUPS[g].label}
                                    </button>
                                ))}
                            </div>
                            <select
                                value={targetUserId}
                                onChange={(e) =>
                                    setTargetUserId(e.target.value)
                                }
                                className="w-full h-9 rounded-md border border-border px-2 text-sm"
                            >
                                <option value="">
                                    {usersQuery.isLoading
                                        ? "Loading…"
                                        : `Select an ${TARGET_GROUPS[targetGroup].label}…`}
                                </option>
                                {users.map((u) => (
                                    <option key={u.user_id} value={u.user_id} disabled={u.noLogin}>
                                        {u.name ?? u.email} ({userOptionRole(u)})
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}
                    {mode === "mark_lost" && (
                        <div>
                            <label className="block text-xs font-medium text-ink-muted mb-1">
                                Lost reason
                            </label>
                            <select
                                value={lostReason}
                                onChange={(e) => setLostReason(e.target.value)}
                                className="w-full h-9 rounded-md border border-border px-2 text-sm"
                            >
                                {LOST_REASON.filter(
                                    (r) => r !== "onboarding_dropout",
                                ).map((r) => (
                                    <option key={r} value={r}>
                                        {lostReasonWords(r)}
                                    </option>
                                ))}
                            </select>
                            {highImpact && (
                                <label className="mt-1.5 flex items-start gap-2 text-[11px] text-danger">
                                    <input
                                        type="checkbox"
                                        className="mt-0.5"
                                        checked={confirmedHighImpact}
                                        onChange={(e) => setConfirmedHighImpact(e.target.checked)}
                                    />
                                    <span>
                                        High-impact reason — applies to every
                                        selected lead. Already-terminal leads are
                                        skipped. I confirm.
                                    </span>
                                </label>
                            )}
                            {lostReason === "lost_to_competition" && (
                                <input
                                    type="text"
                                    value={competitorName}
                                    onChange={(e) => setCompetitorName(e.target.value)}
                                    maxLength={200}
                                    placeholder="Competitor name"
                                    className="mt-2 w-full h-9 rounded-md border border-border px-2 text-sm"
                                />
                            )}
                        </div>
                    )}
                    {!confirming && (
                    <div>
                        <label className="block text-xs font-medium text-ink-muted mb-1">
                            Reason <span className="text-ink-muted">(required)</span>
                        </label>
                        <textarea
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            rows={3}
                            placeholder="Recorded as a touchpoint on every affected lead."
                            className="w-full rounded-md border border-border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-100"
                        />
                    </div>
                    )}
                </div>
            </Modal>
        </>
    );
}
