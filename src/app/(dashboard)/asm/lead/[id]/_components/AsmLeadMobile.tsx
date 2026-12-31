"use client";

// The lead page on the phone. Same bundle, same actions and the same rules as
// the desktop (LeadDetailHeader, AsmLeadActionBar); only the layout differs.

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, Ban, Ellipsis, MapPin, MessageCircle, Receipt, Repeat } from "lucide-react";
import { CallIcon, Chip, DirectionsIcon, IconButton, KV, MFooter, MSheet, MTop, Row, WhatsAppIcon } from "@/components/asm-mobile/kit";
import { ChangeLostReasonButton } from "@/components/leads/ChangeLostReasonButton";
import { CorrectLeadGstinButton } from "@/components/leads/CorrectLeadGstinButton";
import { WonUndoControl } from "@/components/leads/WonUndoControl";
import { IvrTag } from "@/components/leads/ivr-tag";
import { NeodoveTag } from "@/components/leads/neodove-tag";
import { WonWithoutQuoteChip } from "@/components/leads/won-without-quote-chip";
import { InterestLevelEditor } from "@/app/(dashboard)/inside-sales/_components/InterestLevelEditor";
import { StatusChip } from "@/app/(dashboard)/inside-sales/_components/StatusChip";
import { wonWithoutQuote, type LeadDetailBundle } from "@/lib/inside-sales/types";
import { capabilitiesFor } from "@/lib/leads/access";
import { dayWords, handoverNoteInWords, istDay, lastActionFact, nextVisitFact, paymentFact, quoteFact } from "@/lib/leads/leadPage246";
import { isOpen, type LeadStatus } from "@/lib/lifecycle/transitions";

type Modal = "visit" | "touchpoint" | "commercials" | "mark_lost" | "mark_converted" | "reassign" | "escalate";

const withSub = (f: { main: string; sub?: string | null }) => (
    <>
        {f.main}
        {f.sub ? <small className="m-mu block font-medium">{f.sub}</small> : null}
    </>
);

export function AsmLeadMobile({
    bundle,
    viewerRole,
    isOwner,
    canTeamReassign,
    canOwnerReassign,
    onAction,
    onChanged,
    onVisitNotNeeded,
    savingNotNeeded,
    nextStep,
    activity,
    details,
}: {
    bundle: LeadDetailBundle;
    viewerRole: string;
    isOwner: boolean;
    canTeamReassign: boolean;
    canOwnerReassign: boolean;
    onAction: (m: Modal) => void;
    onChanged: () => void;
    onVisitNotNeeded: () => void;
    savingNotNeeded: boolean;
    nextStep: React.ReactNode;
    activity: React.ReactNode;
    details: React.ReactNode;
}) {
    const [more, setMore] = useState(false);
    const lead = bundle.lead;
    const status = lead.lead_status as LeadStatus | null;
    const open = status ? isOpen(status) : false;
    const name = lead.dealer_name || lead.shop_name || "(unnamed dealer)";
    const callName = lead.shop_name || lead.dealer_name || "this lead";
    const handover = bundle.touchpoints.find((t) => t.touchpoint_type === "asm_transfer" && t.remarks);
    const quotes = bundle.commercials_history.filter((c) => (c.event_type === "quote_issue" || c.event_type === "quote_revision") && !c.withdrawn_at);
    const continueOnboarding =
        isOwner && (status === "Won" || status === "Converted") && Boolean(lead.dealer_onboarding_application_id) && (lead.onboarding_status ?? "draft").toLowerCase() === "draft";
    const pick = (m: Modal) => {
        setMore(false);
        onAction(m);
    };

    return (
        <>
            <MTop
                title={name}
                sub={[lead.dealer_name && lead.shop_name ? lead.shop_name : null, lead.city, lead.language, lead.phone].filter(Boolean).join(" · ") || undefined}
                back="/asm"
                right={isOwner || canTeamReassign ? <IconButton icon={Ellipsis} label="More actions" onClick={() => setMore(true)} /> : undefined}
            />
            <div className="m-cs items-center">
                <InterestLevelEditor leadId={lead.id} value={lead.interest_level} editable onUpdated={onChanged} />
                <StatusChip status={lead.lead_status} />
                {isOwner ? <Chip tone="em">Yours</Chip> : <Chip>{lead.current_owner_name ?? lead.asm_name ?? (lead.current_owner_id ? "Other rep" : "Unassigned")}</Chip>}
                <NeodoveTag syncStatus={lead.neodove_sync_status} />
                <IvrTag isIvr={lead.is_ivr} />
                {wonWithoutQuote(lead) ? <WonWithoutQuoteChip /> : null}
                {(status === "Won" || status === "Converted") && lead.won_payment_reference ? <Chip tone="em">Paid · {lead.won_payment_reference}</Chip> : null}
            </div>
            {!isOwner ? <p className="m-note gray">{canTeamReassign ? "Your team member's lead. You can move it within your team." : "View only: you are not the current owner."}</p> : null}
            {lead.escalation_status === "pending_review" ? <p className="m-note amber">Escalated, waiting for admin review.</p> : null}
            {lead.previous_lost_reason ? <p className="m-note">Reactivated from Lost (was {lead.previous_lost_reason}). Check the history before calling.</p> : null}
            {nextStep}
            {continueOnboarding ? (
                <Link className="m-b gn fw" href={`/dealer-onboarding?applicationId=${lead.dealer_onboarding_application_id}`}>
                    Continue onboarding <ArrowRight />
                </Link>
            ) : null}
            {handover?.remarks ? (
                <div className="m-k">
                    <p className="m-mu">
                        {handover.performed_by_name ?? "The office"} handed this over on {dayWords(handover.performed_at, false)}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap text-base">{handoverNoteInWords(handover.remarks)}</p>
                </div>
            ) : null}
            <div className="m-stats">
                <div>
                    <b>{lead.final_intent_score ?? "–"}</b>AI score
                </div>
                <div>
                    <b>{(lead.visits_done ?? 0) + (lead.calls_made ?? 0)}</b>Attempts
                </div>
                <div>
                    <b>{quotes.length ? `v${Math.max(...quotes.map((q) => Number(q.version_no) || 1))}` : "None"}</b>
                    {quotes.length ? "Quote" : "Quote yet"}
                </div>
            </div>
            <div className="m-k">
                <KV
                    rows={[
                        ["Last action", withSub(lastActionFact(lead.last_action, lead.last_action_at))],
                        [
                            "Next visit",
                            withSub(
                                nextVisitFact({
                                    hasOpenBooking: Boolean(lead.has_open_booking),
                                    nextBookingDate: lead.next_booking_date ?? null,
                                    nextBookingOverdueDays: lead.next_booking_overdue_days ?? null,
                                    todayIst: istDay(new Date()) ?? "",
                                }),
                            ),
                        ],
                        ["Quote", withSub(quoteFact(bundle.commercials_history))],
                        ["Payment", withSub(paymentFact(bundle.current_commercials, lead.preliminary_payment_intent))],
                    ]}
                />
            </div>
            {activity}
            <h2 className="m-h3 m-sh">Lead details</h2>
            {details}
            {status === "Won" ? <WonUndoControl leadId={lead.id} onDone={onChanged} /> : null}
            {status === "Lost" && lead.lost_reason !== "onboarding_dropout" && capabilitiesFor(viewerRole).canChangeLostReason ? (
                <ChangeLostReasonButton leadId={lead.id} currentReason={lead.lost_reason} onDone={onChanged} />
            ) : null}
            {isOwner ? (
                <div className="m-bs">
                    {status !== "Won" ? (
                        <button type="button" className="m-b rose" onClick={() => onAction("mark_lost")}>
                            Mark lost
                        </button>
                    ) : null}
                    {status === "Won" ? (
                        <CorrectLeadGstinButton leadId={lead.id} currentGstin={lead.gstin ?? null} onDone={onChanged} />
                    ) : (
                        <button type="button" className="m-b em" disabled={!open} onClick={() => onAction("mark_converted")}>
                            Mark won
                        </button>
                    )}
                </div>
            ) : null}
            <MFooter>
                <div className="m-bs">
                    {isOwner ? (
                        <button type="button" className="m-b pr" onClick={() => onAction("visit")}>
                            <MapPin /> Log visit
                        </button>
                    ) : canTeamReassign ? (
                        <button type="button" className="m-b pr" onClick={() => onAction("reassign")}>
                            <Repeat /> Reassign within team
                        </button>
                    ) : (
                        <span className="m-mu self-center">View only</span>
                    )}
                    {isOwner ? <CallIcon leadId={lead.id} name={callName} disabled={!open} onQueued={onChanged} /> : null}
                    <WhatsAppIcon phone={lead.phone} />
                    <DirectionsIcon parts={[callName === "this lead" ? null : callName, lead.area, lead.city, lead.state]} />
                </div>
            </MFooter>
            <MSheet open={more} onClose={() => setMore(false)} title={name}>
                <div className="m-lst flat">
                    {isOwner ? <Row icon={MessageCircle} tone="sky" title="Log activity" sub="Call or WhatsApp" onClick={() => pick("touchpoint")} /> : null}
                    {isOwner ? <Row icon={Receipt} tone="teal" title="Update quote" sub="Brochure, quote or terms" onClick={() => pick("commercials")} /> : null}
                    {isOwner && status === "Transferred_to_ASM" ? (
                        <Row
                            icon={Ban}
                            title="Visit not needed"
                            sub="Goes back to its earlier stage"
                            disabled={savingNotNeeded}
                            onClick={() => {
                                setMore(false);
                                onVisitNotNeeded();
                            }}
                        />
                    ) : null}
                    {(isOwner && canOwnerReassign) || canTeamReassign ? <Row icon={Repeat} tone="vio" title="Reassign" onClick={() => pick("reassign")} /> : null}
                    {isOwner ? <Row icon={AlertTriangle} tone="amber" title="Escalate" sub={open ? undefined : "This lead is closed"} disabled={!open} onClick={() => pick("escalate")} /> : null}
                </div>
            </MSheet>
        </>
    );
}
