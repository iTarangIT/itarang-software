"use client";

import { isOpen, type LeadStatus, type LostReason } from "@/lib/lifecycle/transitions";
import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2, AlertTriangle } from "lucide-react";
import { useAsmMobile } from "@/components/asm-mobile/useAsmMobile";
import { BackToPrevious } from "@/components/layout/BackToPrevious";
import { roleHome } from "@/lib/nav/backTarget";
import { hasApprovedQuote, type LeadDetailBundle, type LeadDetailCommercials } from "@/lib/inside-sales/types";
import { LeadDetailHeader } from "@/app/(dashboard)/inside-sales/lead/[id]/_components/LeadDetailHeader";
import { LeadActivityPanes } from "@/app/(dashboard)/inside-sales/lead/[id]/_components/LeadActivityPanes";
import { LeadDetailRightPane } from "@/app/(dashboard)/inside-sales/lead/[id]/_components/LeadDetailRightPane";
import { ConcurrencyBanner } from "@/app/(dashboard)/inside-sales/_components/ConcurrencyBanner";
import { LogTouchpointModal } from "@/app/(dashboard)/inside-sales/_components/modals/LogTouchpointModal";
import { UpdateCommercialsModal } from "@/app/(dashboard)/inside-sales/_components/modals/UpdateCommercialsModal";
import { MarkLostModal } from "@/app/(dashboard)/inside-sales/_components/modals/MarkLostModal";
import { MarkConvertedModal } from "@/app/(dashboard)/inside-sales/_components/modals/MarkConvertedModal";
import { ReassignLeadModal, type TeamTarget } from "@/app/(dashboard)/inside-sales/_components/modals/ReassignLeadModal";
import { EscalateModal } from "@/app/(dashboard)/inside-sales/_components/modals/EscalateModal";
import { LogVisitModal } from "@/app/(dashboard)/asm/_components/modals/LogVisitModal";
import { AsmLeadActionBar } from "./AsmLeadActionBar";
import { AsmLeadMobile } from "./AsmLeadMobile";
import { useVisitNotNeeded } from "./useVisitNotNeeded";
import { LeadNextStepBox } from "@/app/(dashboard)/inside-sales/lead/[id]/_components/LeadNextStepBox";
import type { VisitNextAction } from "@/lib/asm/types";
import { canExportLeadHistory } from "@/lib/leads/access";
import { LEAD_NOT_ACCESSIBLE } from "@/app/(dashboard)/inside-sales/lead/[id]/_components/LeadDetailView";

type ActiveModal =
    | null
    | "visit"
    | "touchpoint"
    | "commercials"
    | "mark_lost"
    | "mark_converted"
    | "reassign"
    | "escalate";

type Props = {
    leadId: string;
    viewerId: string;
    viewerRole: string;
};

/** The roles GET/POST /api/inside-sales/lead/[id]/reassign accept (its MUTATE_ROLES). */
const REASSIGN_ROLES = ["inside_sales_rep", "asm", "admin", "partner", "sales_head"];

export function AsmLeadDetailView({ leadId, viewerId, viewerRole }: Props) {
    const phone = useAsmMobile();
    const router = useRouter();
    const qc = useQueryClient();
    const [activeModal, setActiveModal] = useState<ActiveModal>(null);
    // ID 216: "Revise" on a rejected quote opens Update Commercials prefilled
    // from that version; ?quote=<id> (bell / WhatsApp link) opens that version.
    const [reviseFrom, setReviseFrom] = useState<LeadDetailCommercials | null>(null);
    const [focusQuoteId, setFocusQuoteId] = useState<string | null>(null);
    useEffect(() => {
        const q = new URLSearchParams(window.location.search).get("quote");
        if (q) setFocusQuoteId(q);
    }, []);
    // ID 76: a Lost-type call outcome opens Mark Lost with the reason pre-filled.
    const [lostPrefill, setLostPrefill] = useState<LostReason | null>(null);
    const [staleInfo, setStaleInfo] = useState<{
        currentOwnerName?: string | null;
        currentUpdatedAt?: string | null;
    } | null>(null);

    const query = useQuery<{ success: true; data: LeadDetailBundle }>({
        queryKey: ["asm-lead", leadId],
        queryFn: async () => {
            const res = await fetch(`/api/inside-sales/lead/${encodeURIComponent(leadId)}`, { cache: "no-store" });
            // Same API as the IS view — a 404 is a lead the viewer no longer owns.
            if (res.status === 404) throw new Error(LEAD_NOT_ACCESSIBLE);
            if (!res.ok) throw new Error("Failed to load lead");
            return res.json();
        },
        retry: (count, err) => (err as Error).message !== LEAD_NOT_ACCESSIBLE && count < 3,
        refetchOnWindowFocus: true,
    });

    // ID 221: who the lead may go to, by name — the owner's own team, or (ID 155)
    // a manager and their team when the viewer manages the current owner.
    const ownerId = query.data?.data?.lead?.current_owner_id ?? null;
    const teamQuery = useQuery<{ can_team_reassign: boolean; can_owner_reassign?: boolean; targets: TeamTarget[] }>({
        queryKey: ["asm-lead", leadId, "team-reassign", ownerId],
        enabled: !!ownerId && REASSIGN_ROLES.includes(viewerRole),
        queryFn: async () => {
            const res = await fetch(`/api/inside-sales/lead/${encodeURIComponent(leadId)}/reassign`, { cache: "no-store" });
            const json = await res.json().catch(() => null);
            if (!res.ok || !json?.success) return { can_team_reassign: false, can_owner_reassign: false, targets: [] };
            return json.data;
        },
    });
    const canTeamReassign = Boolean(teamQuery.data?.can_team_reassign && teamQuery.data.targets.length > 0);
    const canOwnerReassign = Boolean(teamQuery.data?.can_owner_reassign && teamQuery.data.targets.length > 0);

    const invalidate = useCallback(() => {
        qc.invalidateQueries({ queryKey: ["asm-lead", leadId] });
        qc.invalidateQueries({ queryKey: ["asm-queue"] });
        qc.invalidateQueries({ queryKey: ["asm-counts"] });
        // Keep the IS rep queue / lead in sync too — they share state.
        qc.invalidateQueries({ queryKey: ["inside-sales-queue"] });
        qc.invalidateQueries({ queryKey: ["inside-sales-counts"] });
        qc.invalidateQueries({ queryKey: ["inside-sales-lead", leadId] });
    }, [qc, leadId]);

    const onActionSuccess = useCallback(() => {
        setActiveModal(null);
        setStaleInfo(null);
        invalidate();
    }, [invalidate]);
    // ID 77 Visit not needed — one handler for the action bar and the Next step box (ID 246).
    const { visitNotNeeded, savingNotNeeded } = useVisitNotNeeded(leadId, onActionSuccess);

    // Visit save chains into the lifecycle modal per BRD §0.8.
    const onVisitSuccess = useCallback(
        ({ next_action }: { next_action: VisitNextAction }) => {
            setActiveModal(null);
            invalidate();
            // A Lost / Converted lead can't be marked Won (the route refuses it),
            // so the visit's "convert" doesn't open a modal that can only fail.
            const st = query.data?.data.lead.lead_status as LeadStatus | null | undefined;
            if (next_action === "convert") {
                if (!st || isOpen(st)) setActiveModal("mark_converted");
            }
            else if (next_action === "lost") setActiveModal("mark_lost");
            else if (next_action === "escalate") setActiveModal("escalate");
        },
        [invalidate, query.data],
    );

    const onStaleConflict = useCallback(
        (info: { currentOwnerName?: string | null; currentUpdatedAt?: string | null }) => {
            setStaleInfo(info);
        },
        [],
    );

    // The phone's cards and quick actions link here with ?do=visit|touchpoint|commercials.
    // Only the owner has these actions.
    const asked = useSearchParams().get("do");
    const loadedOwner = query.data?.data ? query.data.data.lead.current_owner_id : undefined;
    useEffect(() => {
        if (!asked || loadedOwner === undefined) return;
        if (loadedOwner === viewerId && (asked === "visit" || asked === "touchpoint" || asked === "commercials")) setActiveModal(asked);
        router.replace(window.location.pathname, { scroll: false });
    }, [asked, loadedOwner, viewerId, router]);

    if (query.isLoading) {
        return (
            <div className="px-6 py-10 flex items-center justify-center text-gray-500">
                <Loader2 className="h-5 w-5 animate-spin mr-2" />
                Loading lead…
            </div>
        );
    }
    if (query.error || !query.data?.data) {
        return (
            <div className="px-6 py-10 max-w-2xl">
                <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 flex items-start gap-3">
                    <AlertTriangle className="h-5 w-5 text-rose-600 shrink-0" />
                    <div className="text-sm text-rose-800">
                        {(query.error as Error | undefined)?.message ?? "Lead not found or no longer accessible."}
                    </div>
                </div>
                <BackToPrevious
                    homeHref={roleHome(viewerRole)}
                    className="mt-4 inline-flex items-center gap-1 text-sm text-emerald-700 hover:underline"
                    iconClassName="h-4 w-4"
                />
            </div>
        );
    }

    const bundle = query.data.data;
    const lead = bundle.lead;
    const isOwner = lead.current_owner_id === viewerId;
    const updatedAt = lead.updated_at;

    const nextStep = (
        <LeadNextStepBox
            bundle={bundle}
            view="asm"
            isOwner={isOwner}
            viewerRole={viewerRole}
            onAction={setActiveModal}
            onChanged={onActionSuccess}
            onVisitNotNeeded={visitNotNeeded}
            savingNotNeeded={savingNotNeeded}
        />
    );
    const activity = (
        <LeadActivityPanes
            leadId={leadId}
            bundle={bundle}
            canExportHistory={canExportLeadHistory({
                role: viewerRole,
                userId: viewerId,
                currentOwnerId: lead.current_owner_id,
            })}
        />
    );
    const details = (
        <LeadDetailRightPane
            bundle={bundle}
            viewerId={viewerId}
            viewerRole={viewerRole}
            focusQuoteId={focusQuoteId}
            onReviseQuote={
                isOwner
                    ? (c) => {
                          setReviseFrom(c);
                          setActiveModal("commercials");
                      }
                    : undefined
            }
            onUpdateQuote={isOwner ? () => setActiveModal("commercials") : undefined}
        />
    );
    const dialogs = (
        <>
            <LogVisitModal
                open={activeModal === "visit"}
                onClose={() => setActiveModal(null)}
                leadId={leadId}
                lead={lead}
                onSuccess={onVisitSuccess}
            />
            <LogTouchpointModal
                open={activeModal === "touchpoint"}
                onClose={() => setActiveModal(null)}
                leadId={leadId}
                lead={lead}
                onSuccess={onActionSuccess}
                onStaleConflict={onStaleConflict}
                updatedAt={updatedAt}
                context="asm"
                onVisitSuccess={onVisitSuccess}
                hasQuote={bundle.commercials_history.some(
                    (c) => (c.event_type === "quote_issue" || c.event_type === "quote_revision") && !c.withdrawn_at,
                )}
                onLostOutcome={(r) => {
                    setLostPrefill(r);
                    setActiveModal("mark_lost");
                }}
                onOpenCommercials={() => setActiveModal("commercials")}
            />
            <UpdateCommercialsModal
                // ID 216: remount per source so the form takes that version's values.
                key={reviseFrom?.commercial_id ?? "current"}
                open={activeModal === "commercials"}
                onClose={() => {
                    setActiveModal(null);
                    setReviseFrom(null);
                }}
                leadId={leadId}
                currentCommercials={reviseFrom ?? bundle.current_commercials}
                initialEventType={reviseFrom ? "quote_revision" : undefined}
                onSuccess={() => {
                    setReviseFrom(null);
                    onActionSuccess();
                }}
            />
            <MarkLostModal
                viewerRole={viewerRole}
                key={lostPrefill ?? "none"}
                open={activeModal === "mark_lost"}
                onClose={() => {
                    setActiveModal(null);
                    setLostPrefill(null);
                }}
                leadId={leadId}
                onSuccess={onActionSuccess}
                defaultReason={lostPrefill}
            />
            <MarkConvertedModal
                open={activeModal === "mark_converted"}
                onClose={() => setActiveModal(null)}
                leadId={leadId}
                onSuccess={onActionSuccess}
                hasApprovedQuote={hasApprovedQuote(bundle.commercials_history)}
            />
            <ReassignLeadModal
                open={activeModal === "reassign"}
                onClose={() => setActiveModal(null)}
                leadId={leadId}
                onSuccess={onActionSuccess}
                targets={teamQuery.data?.targets ?? []}
                asManager={!isOwner}
            />
            <EscalateModal
                open={activeModal === "escalate"}
                onClose={() => setActiveModal(null)}
                leadId={leadId}
                viewerRole={viewerRole}
                onSuccess={onActionSuccess}
            />
        </>
    );

    if (phone) {
        return (
            <div>
                <AsmLeadMobile
                    bundle={bundle}
                    viewerRole={viewerRole}
                    isOwner={isOwner}
                    canTeamReassign={!isOwner && canTeamReassign}
                    canOwnerReassign={isOwner && canOwnerReassign}
                    onAction={setActiveModal}
                    onChanged={onActionSuccess}
                    onVisitNotNeeded={visitNotNeeded}
                    savingNotNeeded={savingNotNeeded}
                    nextStep={
                        <>
                            {staleInfo && (
                                <ConcurrencyBanner
                                    onRefresh={() => {
                                        setStaleInfo(null);
                                        invalidate();
                                    }}
                                    currentOwnerName={staleInfo.currentOwnerName ?? lead.current_owner_name}
                                    currentUpdatedAt={staleInfo.currentUpdatedAt ?? updatedAt}
                                />
                            )}
                            {nextStep}
                        </>
                    }
                    activity={activity}
                    details={<div className="m-embed">{details}</div>}
                />
                {dialogs}
            </div>
        );
    }

    return (
        <div className="flex flex-col h-[calc(100vh-68px)] overflow-y-auto bg-gray-50">
            <LeadDetailHeader
                bundle={bundle}
                viewerId={viewerId}
                viewerRole={viewerRole}
                // ID 232: Back → the page this lead was opened from; else own home queue.
                backHref={roleHome(viewerRole)}
                onUpdated={invalidate}
                statusModalActions={["mark_converted", "mark_lost"]}
                onStatusModal={(a) => {
                    if (a !== "transfer_asm") setActiveModal(a);
                }}
            />

            {/* ID 246: what to do now, by stage — the same actions as the bar below. */}
            {nextStep}

            {staleInfo && (
                <div className="px-6 pt-3">
                    <ConcurrencyBanner
                        onRefresh={() => {
                            setStaleInfo(null);
                            invalidate();
                        }}
                        currentOwnerName={staleInfo.currentOwnerName ?? lead.current_owner_name}
                        currentUpdatedAt={staleInfo.currentUpdatedAt ?? updatedAt}
                    />
                </div>
            )}

            {/* ID 246: the page scrolls as one; each pane keeps its own scroll at
                about a screen's height, and the action bar stays at the bottom. */}
            <div className="shrink-0 grid grid-cols-1 lg:grid-cols-[3fr_2fr] gap-3 px-4 sm:px-6 py-3 auto-rows-[minmax(520px,calc(100vh-150px))]">
                {/* leadId now reaches the pane, which it did not before — the
                    Export-to-Excel href in Touchpoint History was being built
                    against `undefined` on this view. */}
                <div className="grid min-h-0 overflow-hidden rounded-xl border border-gray-200 bg-white">
                    {activity}
                </div>
                <div className="grid min-h-0 overflow-hidden rounded-xl border border-gray-200">
                    {details}
                </div>
            </div>

            <AsmLeadActionBar
                bundle={bundle}
                isOwner={isOwner}
                viewerRole={viewerRole}
                onAction={setActiveModal}
                onChanged={onActionSuccess}
                onVisitNotNeeded={visitNotNeeded}
                savingNotNeeded={savingNotNeeded}
                canTeamReassign={!isOwner && canTeamReassign}
                canOwnerReassign={isOwner && canOwnerReassign}
            />

            {dialogs}
        </div>
    );
}
