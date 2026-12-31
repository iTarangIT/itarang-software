"use client";

// Shared ASM visit form — the field group, its state, validation and the
// POST to /api/asm/lead/[id]/visit. Used both by the dedicated LogVisitModal
// and by the "visit" branch of the Log Touchpoint modal so the two stay in
// lock-step. useVisitForm() owns the state; <VisitFields> renders it.

import { useEffect, useState } from "react";
import { autoProgressForVisit, type Interest } from "@/lib/leads/autoProgress";
import { toast } from "sonner";
import { CheckCircle2, Loader2, MapPin } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { LEAD_STATUS_LABEL } from "@/lib/leads/queueFilters";
import { isBusinessType, type BusinessType } from "@/lib/leads/businessType";
import { storedSegments } from "@/lib/leads/segments";
import { BusinessTypeSegmentPicker, typeSegmentProblem } from "@/components/leads/BusinessTypeSegmentPicker";
import { PhotoUploader } from "./PhotoUploader";
import { QuickDates, TapSelect } from "@/components/asm-mobile/fields";
import { useAsmMobile } from "@/components/asm-mobile/useAsmMobile";
import { VerifiedVisitCapture, type CapturedVisit } from "@/components/visits/VerifiedVisitCapture";
import { istDay } from "@/lib/visits/verifiedCapture";
import {
    VISIT_STATUS,
    VISIT_OUTCOME,
    VISIT_OUTCOME_LABELS,
    VISIT_NEXT_ACTION,
    type VisitNextAction,
    type VisitOutcome,
    type VisitStatus,
} from "@/lib/asm/types";

const STATUS_LABELS: Record<VisitStatus, string> = {
    pending_scheduling: "Needs scheduling",
    scheduled: "Scheduled",
    visited: "Visited",
    postponed: "Postponed",
    cancelled: "Cancelled",
    no_show: "No show",
};

const NEXT_ACTION_LABELS: Record<VisitNextAction, string> = {
    next_visit: "Schedule another visit",
    convert: "Mark Won",
    lost: "Mark Lost",
    escalate: "Escalate",
};

export type VisitSaveResult = { next_action: VisitNextAction };

export type UseVisitForm = ReturnType<typeof useVisitForm>;

/**
 * Owns the visit form state and the save call. Resets whenever `open` flips
 * to false so a reopened modal always starts clean.
 */
/** Statuses a visit may move a lead to (the visit route's VISIT_STATUS_TARGETS). */
const VISIT_STATUS_TARGETS = [
    "Under_Discussion",
    "Commercials_Explained",
    "Awaiting_Customer_Decision",
    "Commercials_Finalised",
] as const;
type VisitStatusTarget = (typeof VISIT_STATUS_TARGETS)[number];

/** The lead as the form needs it to pre-fill status / temperature. */
export type VisitLeadState = {
    lead_status: string | null;
    interest_level: string | null;
    /** 24 Nov: pre-fills the required Type of business. */
    business_type?: string | null;
    /** 24 Nov tree: pre-fills the Segment (required for a Battery Sale). */
    segments?: string[] | null;
};

const leadBusinessType = (lead?: VisitLeadState): BusinessType | "" =>
    isBusinessType(lead?.business_type) ? lead.business_type : "";

export function useVisitForm(open: boolean, lead?: VisitLeadState) {
    const today = istDay(new Date());
    // ID 196: the verified shop photo + live location for a done visit. The
    // date of a done visit is today — no back-dating.
    const [capture, setCapture] = useState<CapturedVisit | null>(null);
    // Before E-363 is applied the capture route answers 503: the old photo +
    // GPS fields come back and the visit logs unverified, as before.
    const [verifyOff, setVerifyOff] = useState(false);
    const [visitStatus, setVisitStatus] = useState<VisitStatus>("visited");
    const verify = visitStatus === "visited" && !verifyOff;
    const [actualDate, setActualDate] = useState(today);
    const [outcome, setOutcome] = useState<VisitOutcome | "">("productive");
    const [remarks, setRemarks] = useState("");
    const [photos, setPhotos] = useState<string[]>([]);
    const [lat, setLat] = useState<number | null>(null);
    const [lng, setLng] = useState<number | null>(null);
    const [gpsState, setGpsState] = useState<
        "idle" | "loading" | "ok" | "denied" | "error"
    >("idle");
    const [nextAction, setNextAction] = useState<VisitNextAction>("next_visit");
    const [nextVisitDate, setNextVisitDate] = useState("");
    const [submitting, setSubmitting] = useState(false);
    // 24 Nov (CRM item 4): Type of business is required on every visit.
    const [businessType, setBusinessType] = useState<BusinessType | "">(leadBusinessType(lead));
    const [segments, setSegments] = useState<string[]>(storedSegments(lead?.segments));
    // Status / temperature to save with the visit ("" = leave as is), filled
    // from the shared auto rule (lib/leads/autoProgress.ts) until the ASM
    // changes them — the same values the WhatsApp Assistant proposes.
    const [statusTo, setStatusToRaw] = useState<VisitStatusTarget | "">("");
    const [interestTo, setInterestToRaw] = useState<Interest | "">("");
    const [auto, setAuto] = useState({ status: false, interest: false });
    const [touched, setTouched] = useState({ status: false, interest: false });
    const setStatusTo = (v: VisitStatusTarget | "") => {
        setStatusToRaw(v);
        setTouched((t) => ({ ...t, status: true }));
        setAuto((a) => ({ ...a, status: false }));
    };
    const setInterestTo = (v: Interest | "") => {
        setInterestToRaw(v);
        setTouched((t) => ({ ...t, interest: true }));
        setAuto((a) => ({ ...a, interest: false }));
    };

    useEffect(() => {
        if (!lead) return;
        const derived = autoProgressForVisit({
            visited: visitStatus === "visited",
            outcome: visitStatus === "visited" && outcome ? outcome : null,
            currentStatus: lead.lead_status,
            currentInterest: lead.interest_level,
        });
        const status = (VISIT_STATUS_TARGETS as readonly string[]).includes(derived.statusTo ?? "")
            ? (derived.statusTo as VisitStatusTarget)
            : "";
        if (!touched.status) setStatusToRaw(status);
        if (!touched.interest) setInterestToRaw(derived.interestTo ?? "");
        setAuto({ status: !touched.status && !!status, interest: !touched.interest && !!derived.interestTo });
        // eslint-disable-next-line react-hooks/exhaustive-deps -- re-derive only when the outcome changes
    }, [visitStatus, outcome, lead?.lead_status, lead?.interest_level]);

    useEffect(() => {
        if (!open) {
            setVisitStatus("visited");
            setActualDate(today);
            setOutcome("productive");
            setRemarks("");
            setPhotos([]);
            setLat(null);
            setLng(null);
            setGpsState("idle");
            setNextAction("next_visit");
            setNextVisitDate("");
            setSubmitting(false);
            setCapture(null);
            setBusinessType(leadBusinessType(lead));
            setSegments(storedSegments(lead?.segments));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps -- reset on close only
    }, [open, today]);

    // The lead loads after the form mounts on some screens: take its type
    // when the form has none yet.
    useEffect(() => {
        if (!businessType && isBusinessType(lead?.business_type)) setBusinessType(lead.business_type);
        if (segments.length === 0 && lead?.segments?.length) setSegments(storedSegments(lead.segments));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [lead?.business_type, lead?.segments]);

    const captureGps = () => {
        if (!("geolocation" in navigator)) {
            setGpsState("error");
            toast.error("This phone can't share its location.");
            return;
        }
        setGpsState("loading");
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                setLat(Number(pos.coords.latitude.toFixed(6)));
                setLng(Number(pos.coords.longitude.toFixed(6)));
                setGpsState("ok");
                toast.success("Location captured");
            },
            (err) => {
                if (err.code === err.PERMISSION_DENIED) {
                    setGpsState("denied");
                    toast.message("Permission denied — proceed without GPS");
                } else {
                    setGpsState("error");
                    console.error("GPS error:", err.message);
                    toast.error("Couldn't get your location. Turn location on and try again.");
                }
            },
            { enableHighAccuracy: true, timeout: 8000 },
        );
    };

    /**
     * Validates, posts the visit, and returns the next_action on success
     * (so the caller can chain into the Convert / Lost / Escalate modal).
     * Returns null on validation failure or request error.
     */
    const submit = async (leadId: string): Promise<VisitSaveResult | null> => {
        const typeProblem = typeSegmentProblem(businessType, segments);
        if (typeProblem) {
            toast.error(typeProblem);
            return null;
        }
        if (!remarks.trim()) {
            toast.error("Visit remarks are required.");
            return null;
        }
        if (visitStatus === "visited" && !outcome) {
            toast.error("Outcome is required for a completed visit.");
            return null;
        }
        if (nextAction === "next_visit" && !nextVisitDate) {
            toast.error("Next visit date is required.");
            return null;
        }
        if (verify && !capture) {
            toast.error("Read your location and take the shop photo first.");
            return null;
        }

        setSubmitting(true);
        try {
            const body: Record<string, unknown> = {
                visit_status: visitStatus,
                visit_remarks: remarks.trim(),
                next_action: nextAction,
                business_type: businessType,
                segments: storedSegments(segments).filter((x) => x !== "Auto-Parts" && x !== "Battery"),
            };
            if (visitStatus === "visited") {
                // ID 196: the server dates, places and photographs a done
                // visit from the capture.
                body.actual_visit_date = verify ? today : actualDate;
                body.visit_outcome = outcome || null;
                body.capture_id = capture?.captureId ?? null;
            }
            if (!verify) {
                if (visitStatus === "scheduled" && actualDate) body.scheduled_date = actualDate;
                if (photos.length) body.photos = photos;
                if (lat != null) body.gps_check_in_lat = lat;
                if (lng != null) body.gps_check_in_lng = lng;
            }
            if (nextAction === "next_visit") body.next_visit_date = nextVisitDate;
            if (visitStatus === "visited" && statusTo) body.status_to = statusTo;
            // The server derives status and temperature from the outcome itself
            // (ID 114). What the form adds is the ASM's own choice: a level, or
            // null for "leave as is" — sent only when the form showed the
            // control (it had the lead), so an unseen default is never refused.
            if (visitStatus === "visited" && lead) {
                body.interest_level = interestTo || null;
                body.interest_auto = auto.interest;
            }

            const res = await fetch(
                `/api/asm/lead/${encodeURIComponent(leadId)}/visit`,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(body),
                },
            );
            const json = await res.json();
            if (!res.ok) {
                // A zod rejection comes back as a bare "Validation failed" with
                // the offending fields in error.details — append them so the
                // ASM sees which field the server refused, not just that it did.
                const details = Array.isArray(json?.error?.details)
                    ? json.error.details
                          .map((d: { path?: string; message?: string }) =>
                              [d.path, d.message].filter(Boolean).join(": "),
                          )
                          .filter(Boolean)
                          .join("; ")
                    : "";
                const message = json?.error?.message ?? "Failed to log visit";
                throw new Error(details ? `${message} — ${details}` : message);
            }
            toast.success("Visit logged.");
            return { next_action: nextAction };
        } catch (err) {
            toast.error((err as Error).message);
            return null;
        } finally {
            setSubmitting(false);
        }
    };

    return {
        capture,
        setCapture,
        verify,
        setVerifyOff,
        visitStatus,
        setVisitStatus,
        actualDate,
        setActualDate,
        outcome,
        setOutcome,
        remarks,
        setRemarks,
        photos,
        setPhotos,
        lat,
        lng,
        gpsState,
        captureGps,
        nextAction,
        setNextAction,
        nextVisitDate,
        setNextVisitDate,
        submitting,
        submit,
        lead,
        statusTo,
        setStatusTo,
        interestTo,
        setInterestTo,
        auto,
        businessType,
        setBusinessType,
        segments,
        setSegments,
    };
}

export function VisitFields({ form, leadId }: { form: UseVisitForm; leadId: string }) {
    const {
        capture,
        setCapture,
        verify,
        setVerifyOff,
        visitStatus,
        setVisitStatus,
        actualDate,
        setActualDate,
        outcome,
        setOutcome,
        remarks,
        setRemarks,
        photos,
        setPhotos,
        lat,
        lng,
        gpsState,
        captureGps,
        nextAction,
        setNextAction,
        nextVisitDate,
        setNextVisitDate,
        submitting,
        lead,
        statusTo,
        setStatusTo,
        interestTo,
        setInterestTo,
        auto,
        businessType,
        setBusinessType,
        segments,
        setSegments,
    } = form;
    // On the phone the photo and location come first: they are taken standing at the shop.
    const phone = useAsmMobile();

    return (
        <div className={phone ? "flex flex-col gap-4" : "space-y-4"}>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div>
                    <Label>Visit status</Label>
                    <TapSelect
                        className="mt-1 w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm"
                        value={visitStatus}
                        onChange={(e) => setVisitStatus(e.target.value as VisitStatus)}
                    >
                        {VISIT_STATUS.map((s) => (
                            <option key={s} value={s}>
                                {STATUS_LABELS[s]}
                            </option>
                        ))}
                    </TapSelect>
                </div>
                <div className={verify ? "m-hide" : undefined}>
                    <Label>
                        {visitStatus === "visited"
                            ? "Actual visit date"
                            : "Scheduled date"}
                    </Label>
                    {verify ? (
                        // ID 196: a done visit is logged on the day it happens.
                        <p className="mt-1 rounded-md bg-gray-50 px-3 py-2 text-sm text-gray-700">Today</p>
                    ) : (
                        <Input
                            type="date"
                            value={actualDate}
                            onChange={(e) => setActualDate(e.target.value)}
                            className="mt-1"
                        />
                    )}
                </div>
            </div>

            <BusinessTypeSegmentPicker
                type={businessType}
                segments={segments}
                onType={setBusinessType}
                onSegments={setSegments}
            />

            {visitStatus === "visited" && (
                <div>
                    <Label>
                        Outcome <span className="text-rose-600">*</span>
                    </Label>
                    <TapSelect
                        className="mt-1 w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm"
                        value={outcome}
                        onChange={(e) =>
                            setOutcome(e.target.value as VisitOutcome | "")
                        }
                    >
                        <option value="">— select —</option>
                        {VISIT_OUTCOME.map((o) => (
                            <option key={o} value={o}>
                                {VISIT_OUTCOME_LABELS[o]}
                            </option>
                        ))}
                    </TapSelect>
                </div>
            )}

            {visitStatus === "visited" && lead && (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div>
                        <Label>Lead status after visit</Label>
                        {/* ID 80 / 75 / 77: no status picker. A done visit ends
                            Awaiting field visit (the pre-transfer stage is
                            restored) and is first contact otherwise;
                            commercials stages move only with quotes. */}
                        <p className="mt-1 rounded-md bg-gray-50 px-3 py-2 text-xs text-gray-600">
                            {statusTo
                                ? <>Moves to {LEAD_STATUS_LABEL[statusTo] ?? statusTo.replace(/_/g, " ")}.{" "}<InfoTip>Or back to its stage before the transfer, if that is further along.</InfoTip></>
                                : lead.lead_status === "Transferred_to_ASM"
                                  ? <>The lead goes back to its earlier stage.{" "}<InfoTip>This ends Awaiting field visit. The lead returns to its stage before the transfer, at least Under discussion.</InfoTip></>
                                  : "Status changes on its own when you add a quote."}
                        </p>
                    </div>
                    <div>
                        <Label>
                            Interest{" "}
                            {auto.interest && <span className="text-[11px] text-emerald-700">(auto)</span>}
                        </Label>
                        <TapSelect
                            className="mt-1 w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm"
                            value={interestTo}
                            onChange={(e) => setInterestTo(e.target.value as Interest | "")}
                        >
                            <option value="">— leave as {lead.interest_level ?? "not set"} —</option>
                            {(["hot", "warm", "cold"] as const).map((i) => (
                                <option key={i} value={i}>{i}</option>
                            ))}
                        </TapSelect>
                    </div>
                </div>
            )}

            <div>
                <Label>
                    Visit remarks <span className="text-rose-600">*</span>
                </Label>
                <textarea
                    className="mt-1 min-h-[96px] w-full rounded-md border border-gray-200 px-3 py-2 text-sm"
                    value={remarks}
                    onChange={(e) => setRemarks(e.target.value)}
                    placeholder="What happened on the ground?"
                />
            </div>

            {verify ? (
                <div className={phone ? "order-first" : undefined}>
                    <Label>
                        Shop photo and location <span className="text-rose-600">*</span>
                    </Label>
                    <div className="mt-1">
                        <VerifiedVisitCapture
                            leadId={leadId}
                            value={capture}
                            onChange={setCapture}
                            disabled={submitting}
                            onUnavailable={() => setVerifyOff(true)}
                        />
                    </div>
                </div>
            ) : (
            <>
            <div>
                <Label>Photos</Label>
                <div className="mt-1">
                    <PhotoUploader
                        value={photos}
                        onChange={setPhotos}
                        disabled={submitting}
                    />
                </div>
            </div>

            <div>
                <Label>GPS check-in</Label>
                <div className="mt-1 flex items-center gap-2">
                    <Button
                        type="button"
                        variant="outline"
                        onClick={captureGps}
                        disabled={gpsState === "loading"}
                        className="inline-flex items-center gap-1.5"
                    >
                        {gpsState === "loading" ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                            <MapPin className="h-3.5 w-3.5" />
                        )}
                        Capture location
                    </Button>
                    {gpsState === "ok" && lat != null && lng != null && (
                        <span className="inline-flex items-center gap-1 text-xs text-emerald-700">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {lat.toFixed(4)}, {lng.toFixed(4)}
                        </span>
                    )}
                    {gpsState === "denied" && (
                        <span className="text-xs text-amber-700">
                            Location blocked. You can save without it.
                        </span>
                    )}
                    {gpsState === "error" && (
                        <span className="text-xs text-rose-700">
                            Couldn&apos;t get location
                        </span>
                    )}
                </div>
            </div>
            </>
            )}

            <div className="grid grid-cols-1 gap-3 border-t border-gray-100 pt-2 md:grid-cols-2">
                <div>
                    <Label>Next action</Label>
                    <TapSelect
                        className="mt-1 w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm"
                        value={nextAction}
                        onChange={(e) =>
                            setNextAction(e.target.value as VisitNextAction)
                        }
                    >
                        {VISIT_NEXT_ACTION.map((n) => (
                            <option key={n} value={n}>
                                {NEXT_ACTION_LABELS[n]}
                            </option>
                        ))}
                    </TapSelect>
                    <p className="mt-1 text-[11px] text-gray-500">
                        Mark Won, Mark Lost and Escalate open their form after
                        you save.
                    </p>
                </div>
                {nextAction === "next_visit" && (
                    <div>
                        <Label>
                            Next visit date{" "}
                            <span className="text-rose-600">*</span>
                        </Label>
                        <QuickDates value={nextVisitDate} onPick={setNextVisitDate} />
                        <Input
                            type="date"
                            value={nextVisitDate}
                            onChange={(e) => setNextVisitDate(e.target.value)}
                            className="mt-1"
                        />
                    </div>
                )}
            </div>
        </div>
    );
}
