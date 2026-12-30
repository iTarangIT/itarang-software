"use client";

import Link from "next/link";
import {
    ArrowRight,
    MessageSquarePlus,
    Receipt,
    Send,
    Repeat,
    AlertCircle,
    CheckCircle2,
    XCircle,
    UserPlus2,
} from "lucide-react";
import { CLAIM_ROLES, type LeadDetailBundle } from "@/lib/inside-sales/types";
import { isOpen, isTerminal, type LeadStatus } from "@/lib/lifecycle/transitions";
import type { ActiveModal } from "./LeadDetailView";
import { CallNowButton } from "@/components/leads/call-now-button";
import { UnownedMarkLostButton } from "./UnownedMarkLostButton";
import { LeadMoreMenu, type MoreMenuItem } from "./LeadMoreMenu";
import { CorrectLeadGstinButton } from "@/components/leads/CorrectLeadGstinButton";
import { GSTIN_CORRECTION_MANAGER_ROLES } from "@/lib/leads/correctLeadGstinRules";
import { canReassignToIsr, canTransferAnyLead, managerMayTransferStatus } from "@/lib/leads/access";

type Props = {
    bundle: LeadDetailBundle;
    isOwner: boolean;
    viewerRole: string;
    onAction: (modal: ActiveModal) => void;
    /** Refresh the lead after an action that has no modal (Call now). */
    onChanged?: () => void;
    /** ID 155: the viewer manages the current owner and may move the lead within their team. */
    canTeamReassign?: boolean;
    /** ID 221: the owner has someone in their team to give the lead to. */
    canOwnerReassign?: boolean;
};

export function LeadActionBar({
    bundle,
    isOwner,
    viewerRole,
    onAction,
    onChanged,
    canTeamReassign = false,
    canOwnerReassign = false,
}: Props) {
    const lead = bundle.lead;
    const status = lead.lead_status as LeadStatus | null;
    const isUnassigned = !lead.current_owner_id && !(status && isTerminal(status));
    const open = status ? isOpen(status) : false;
    const isAdmin = viewerRole === "admin" || viewerRole === "ceo";
    // ID 124: a Won lead has no Mark Won — a GSTIN typo is fixed with Correct
    // GSTIN, which updates the lead and its onboarding application together.
    const isWon = status === "Won";
    const correctGstin = (
        <CorrectLeadGstinButton leadId={lead.id} currentGstin={lead.gstin ?? null} onDone={onChanged} />
    );

    // Claim banner shows when lead is unassigned — only to the roles the claim
    // route accepts (CLAIM_ROLES). A manager reaching this page (Open lead page)
    // saw the button and got "Forbidden" on click; they assign from Leads.
    const canClaim = (CLAIM_ROLES as readonly string[]).includes(viewerRole);
    // ID 179: Admin / Sales Head / CEO reassign from the lead page too, with the
    // Leads page's Reassign rules (the same endpoint).
    const canIsrReassign = canReassignToIsr(viewerRole);
    if (isUnassigned && !canClaim) {
        return (
            <div className="sticky bottom-0 z-10 bg-white border-t border-gray-200 px-6 py-3 text-xs text-gray-500 flex flex-wrap items-center gap-3">
                <span>
                    <span className="font-medium text-gray-700">Unassigned lead.</span>{" "}
                    {canIsrReassign ? "Give it to an inside sales rep." : "Assign it to a rep from Leads (select the lead → Reassign)."}
                </span>
                {canIsrReassign && (
                    <ActionButton icon={Repeat} onClick={() => onAction("reassign_isr")}>
                        Reassign to ISR
                    </ActionButton>
                )}
                <UnownedMarkLostButton lead={lead} viewerRole={viewerRole} onClick={() => onAction("mark_lost")} compact />
            </div>
        );
    }
    if (isUnassigned) {
        return (
            <div className="sticky bottom-0 z-10 bg-white border-t border-gray-200 px-6 py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <div className="text-sm text-gray-700">
                    <span className="font-medium">Unassigned lead.</span> Claim it to start working.
                </div>
                <div className="flex flex-wrap items-center gap-3">
                    <UnownedMarkLostButton lead={lead} viewerRole={viewerRole} onClick={() => onAction("mark_lost")} />
                    <button
                        type="button"
                        onClick={() => onAction("claim")}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 transition"
                    >
                        <UserPlus2 className="h-4 w-4" />
                        Claim lead
                    </button>
                </div>
            </div>
        );
    }

    // Non-owner — show informational state with no buttons (CEO / admin / other rep).
    if (!isOwner) {
        const helper = isAdmin
            ? "View only. Reassign the lead to make changes."
            : "Read-only — you are not the current owner.";
        // The Sales Head / admin may still correct a Won lead's GSTIN (ID 124).
        const managerCanFixGstin = isWon && (GSTIN_CORRECTION_MANAGER_ROLES as readonly string[]).includes(viewerRole);
        // Sales Head / Partner / CEO / Admin may hand any open lead to an ASM —
        // ID 179: not a Won lead, nor one already with an ASM (the transfer
        // route refuses both the same way).
        const managerCanTransfer = managerMayTransferStatus(status, open) && canTransferAnyLead(viewerRole);
        return (
            <div className="sticky bottom-0 z-10 bg-white border-t border-gray-200 px-6 py-3 text-xs text-gray-500 flex flex-wrap items-center gap-3">
                <span>
                    {canTeamReassign
                        ? "Your team member's lead — you can move it within your team."
                        : managerCanTransfer
                          ? "Not your lead — you can still transfer it to an ASM."
                          : helper}
                </span>
                {canTeamReassign && (
                    <ActionButton icon={Repeat} onClick={() => onAction("reassign")}>
                        Reassign within team
                    </ActionButton>
                )}
                {managerCanTransfer && (
                    <ActionButton icon={Send} onClick={() => onAction("transfer_asm")}>
                        Transfer to ASM
                    </ActionButton>
                )}
                {canIsrReassign && (
                    <ActionButton icon={Repeat} onClick={() => onAction("reassign_isr")}>
                        Reassign to ISR
                    </ActionButton>
                )}
                {managerCanFixGstin && correctGstin}
            </div>
        );
    }

    // Owner action bar. Lost / Transfer are not gated on the current status — a
    // rep can re-transfer a lead, the same freedom the status dropdown gives.
    // Mark Won and Escalate stay open-only: their routes refuse a Lost /
    // Converted lead, so the button would only ever produce an error.
    //
    // ID 246: grouped by stage — the work buttons on the left, the decision on
    // the right, the rest under More. Each action keeps its handler, its
    // show/hide rule and its disabled reason (244_246 workflows).
    const continueOnboarding =
        (status === "Won" || status === "Converted") &&
        Boolean(lead.dealer_onboarding_application_id) &&
        (lead.onboarding_status ?? "draft").toLowerCase() === "draft";

    const more: MoreMenuItem[] = [
        {
            key: "commercials",
            label: "Update quote",
            icon: Receipt,
            onClick: () => onAction("commercials"),
            hint: "Share a brochure, give or revise a quote, or change terms.",
        },
        { key: "transfer_asm", label: "Transfer to ASM", icon: Send, onClick: () => onAction("transfer_asm") },
    ];
    // ID 221: only to someone in the owner's team; nobody under them = no item (Transfer to ASM stays).
    if (canOwnerReassign) more.push({ key: "reassign", label: "Reassign", icon: Repeat, onClick: () => onAction("reassign") });
    more.push({
        key: "escalate",
        label: "Escalate",
        icon: AlertCircle,
        tone: "amber",
        onClick: () => onAction("escalate"),
        disabled: !open,
        disabledReason: !open ? "This lead is closed" : undefined,
    });

    return (
        <div className="sticky bottom-0 z-10 bg-white border-t border-gray-200 px-4 sm:px-6 py-2.5 flex flex-wrap items-center gap-2">
            {continueOnboarding && (
                <Link
                    href={`/dealer-onboarding?applicationId=${lead.dealer_onboarding_application_id}`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700"
                >
                    Continue onboarding
                    <ArrowRight className="h-3.5 w-3.5" />
                </Link>
            )}
            <ActionButton primary={!continueOnboarding} icon={MessageSquarePlus} onClick={() => onAction("touchpoint")}>
                Log activity
            </ActionButton>
            {/* ID 83: the owner asks the NeoDove calling team to ring this dealer
                next. The call that follows is marked "called on your behalf". */}
            <CallNowButton
                leadId={lead.id}
                leadName={lead.shop_name || lead.dealer_name || "this lead"}
                disabled={!open}
                onQueued={onChanged}
            />
            <div className="ml-auto flex flex-wrap items-center gap-2">
                {isWon ? (
                    correctGstin
                ) : (
                    <ActionButton
                        icon={CheckCircle2}
                        tone="emerald"
                        onClick={() => onAction("mark_converted")}
                        disabled={!open}
                        disabledReason={
                            !open ? `Lead is ${status === "Lost" ? "Lost — reactivate it first" : "closed"}` : undefined
                        }
                    >
                        Mark Won
                    </ActionButton>
                )}
                {/* ID 115.4: a Won lead goes to Lost only through the admin
                    onboarding drop-out review — the server refuses it here. */}
                {status !== "Won" && (
                    <ActionButton icon={XCircle} tone="rose" onClick={() => onAction("mark_lost")}>
                        Mark Lost
                    </ActionButton>
                )}
                <LeadMoreMenu items={more} />
            </div>
        </div>
    );
}

function ActionButton({
    children,
    icon: Icon,
    primary,
    tone = "blue",
    onClick,
    disabled,
    disabledReason,
}: {
    children: React.ReactNode;
    icon: React.ComponentType<{ className?: string }>;
    primary?: boolean;
    tone?: "blue" | "emerald" | "rose" | "amber" | "gray";
    onClick: () => void;
    disabled?: boolean;
    disabledReason?: string;
}) {
    const tones: Record<string, string> = {
        blue: primary ? "bg-blue-600 text-white hover:bg-blue-700" : "border-blue-200 text-blue-700 hover:bg-blue-50",
        emerald: "border-emerald-200 text-emerald-700 hover:bg-emerald-50",
        rose: "border-rose-200 text-rose-700 hover:bg-rose-50",
        amber: "border-amber-200 text-amber-700 hover:bg-amber-50",
        gray: "border-gray-200 text-gray-700 hover:bg-gray-50",
    };
    const base = primary ? "" : "bg-white border";
    return (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            title={disabled ? disabledReason : undefined}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition ${base} ${tones[tone]} disabled:opacity-50 disabled:cursor-not-allowed`}
        >
            <Icon className="h-3.5 w-3.5" />
            {children}
        </button>
    );
}
