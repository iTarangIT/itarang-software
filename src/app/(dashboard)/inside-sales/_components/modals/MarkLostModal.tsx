"use client";

import { useState } from "react";
import { toast } from "sonner";
import { TapSelect } from "@/components/asm-mobile/fields";
import { Modal } from "../Modal";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { HighImpactConfirmDialog } from "../HighImpactConfirmDialog";
import { LOST_REASON, canGiveLostReason, isHighImpactLostReason, type LostReason } from "@/lib/lifecycle/transitions";

type Props = {
    open: boolean;
    onClose: () => void;
    leadId: string;
    onSuccess: () => void;
    /** ID 76: pre-filled from a Lost-type call or visit outcome. */
    defaultReason?: LostReason | null;
    /** ID 233: "Test lead" is offered only to Admin, Sales Head and CEO. */
    viewerRole?: string | null;
};

// Exported for "Change Lost reason" (ChangeLostReasonButton, ID 136), which
// offers the same list.
export const LOST_REASON_LABELS: Record<LostReason, string> = {
    not_interested: "Not interested",
    price_high: "Price too high",
    bad_experience_with_trontek: "Bad experience with Trontek",
    loan_procedure_issue: "Loan procedure issue",
    business_closed: "Business closed",
    non_operational_location: "Non-operational location",
    rejected_by_us_credit: "Rejected by us — credit",
    rejected_by_us_geography: "Rejected by us — geography",
    duplicate_lead: "Duplicate lead",
    other: "Other (notes required)",
    // ID 126: what Number Repair's "Repair failed → Lost" records.
    invalid_contact: "Number not working (could not be repaired)",
    onboarding_dropout: "Onboarding dropout (admin only)",
    // ID 214: set by the system when Dealer Validation rejects the onboarding.
    onboarding_rejected: "Onboarding rejected",
    lost_to_competition: "Lost to competition (name the competitor)",
    moved_to_other_business: "Moved to other business",
    test_lead: "Test lead (left out of every count)",
};

export function MarkLostModal({ open, onClose, leadId, onSuccess, defaultReason, viewerRole }: Props) {
    const [reason, setReason] = useState<LostReason | "">(defaultReason ?? "");
    const [competitor, setCompetitor] = useState("");
    const [notes, setNotes] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [confirmingHighImpact, setConfirmingHighImpact] = useState(false);

    const handleClose = () => {
        if (submitting) return;
        setReason("");
        setNotes("");
        setCompetitor("");
        setConfirmingHighImpact(false);
        onClose();
    };

    const submit = async (confirmedHighImpact = false) => {
        if (!reason) {
            toast.error("Pick a Lost reason.");
            return;
        }
        if (reason === "other" && !notes.trim()) {
            toast.error("Add notes when the reason is Other.");
            return;
        }
        if (reason === "lost_to_competition" && !competitor.trim()) {
            toast.error("Name the competitor.");
            return;
        }
        if (reason === "onboarding_dropout") {
            toast.error("Only Admin can choose Onboarding dropout.");
            return;
        }
        if (isHighImpactLostReason(reason) && !confirmedHighImpact) {
            setConfirmingHighImpact(true);
            return;
        }
        setSubmitting(true);
        try {
            const res = await fetch(`/api/inside-sales/lead/${encodeURIComponent(leadId)}/mark-lost`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    lost_reason: reason,
                    lost_reason_notes: notes.trim() || null,
                    confirmed_high_impact: confirmedHighImpact || undefined,
                    competitor_name: reason === "lost_to_competition" ? competitor.trim() : undefined,
                }),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json?.error?.message ?? "Failed to mark lost");
            toast.success("Lead marked Lost.");
            handleClose();
            onSuccess();
        } catch (err) {
            toast.error((err as Error).message);
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <>
            <Modal
                open={open && !confirmingHighImpact}
                onClose={handleClose}
                title="Mark Lost"
                width="sm"
                closeOnBackdrop={!submitting}
                footer={
                    <>
                        <Button type="button" variant="outline" onClick={handleClose} disabled={submitting}>Cancel</Button>
                        <Button
                            type="button"
                            onClick={() => submit(false)}
                            disabled={submitting}
                            className="bg-rose-600 hover:bg-rose-700 text-white"
                        >
                            {submitting ? "Saving…" : "Mark Lost"}
                        </Button>
                    </>
                }
            >
                <div className="space-y-4">
                    <div>
                        <Label>Lost reason <span className="text-rose-600">*</span></Label>
                        <TapSelect
                            className="mt-1 w-full rounded-md border border-gray-200 px-3 py-2 text-sm bg-white"
                            value={reason}
                            onChange={(e) => setReason(e.target.value as LostReason | "")}
                        >
                            <option value="">— select —</option>
                            {LOST_REASON.filter((r) => r !== "onboarding_dropout" && r !== "onboarding_rejected" && canGiveLostReason(r, viewerRole)).map((r) => (
                                <option key={r} value={r}>{LOST_REASON_LABELS[r]}</option>
                            ))}
                        </TapSelect>
                    </div>
                    {reason === "lost_to_competition" && (
                        <div>
                            <Label>Competitor <span className="text-rose-600">*</span></Label>
                            <input
                                className="mt-1 w-full rounded-md border border-gray-200 px-3 py-2 text-sm"
                                value={competitor}
                                onChange={(e) => setCompetitor(e.target.value)}
                                placeholder="e.g. the brand or dealer they went with"
                            />
                        </div>
                    )}
                    <div>
                        <Label>Notes {reason === "other" && <span className="text-rose-600">*</span>}</Label>
                        <textarea
                            className="mt-1 w-full rounded-md border border-gray-200 px-3 py-2 text-sm min-h-[64px]"
                            value={notes}
                            onChange={(e) => setNotes(e.target.value)}
                        />
                    </div>
                </div>
            </Modal>
            <HighImpactConfirmDialog
                open={confirmingHighImpact}
                reason={reason || null}
                loading={submitting}
                onCancel={() => setConfirmingHighImpact(false)}
                onConfirm={() => submit(true)}
            />
        </>
    );
}
