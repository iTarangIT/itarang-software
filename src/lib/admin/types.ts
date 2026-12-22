// Module 3 — Admin Dashboard / Bulk Upload / Escalations / Reports shared types.
// BRD §0.4 (bulk upload), §0.6 (escalations), §0.11 (dashboard + reports),
// §0.13 (onboarding dropout loopback). Wire format reused by both the API
// routes and the client components.

import type {
    LeadDetailTouchpoint,
    LeadDetailStatusHistory,
} from "@/lib/inside-sales/types";
import type { LeadStatus } from "@/lib/lifecycle/transitions";
import { TIME_LIMIT_DEFAULTS, type TimeLimits } from "@/lib/timeLimits/registry";
import { staleBandLabel } from "@/lib/timeLimits/labels";

// ─────────────────────────────── Dashboard ────────────────────────────────

// BRD §0.11 Zone 1 — KPI strip (8 tiles + the logging-compliance tile).
export type AdminKpis = {
    unassigned_queue: number;
    avg_time_to_first_touch_hours: number | null;
    leads_worked_today: number;
    /*
     * Four conversion measures, four names — never one ambiguous "conversion
     * rate" (review R-08, metric M27, Change Spec v2.1 §5.6). All 0..1.
     */
    /** Converted ÷ active leads created in the last 30 days, so far. "To date". */
    cohort_conversion_to_date: number | null;
    /** Of active leads created 31–60 days ago, share converted within 30 days of creation. */
    conversion_30d_rate: number | null;
    /** Converted ÷ active leads created in the last 30 days with ≥1 engaged touchpoint. */
    engaged_to_conversion_rate: number | null;
    /** Converted ÷ (Converted + Lost), closed in the last 7 / 30 days. Was conversion_rate_*. */
    closed_win_rate_7d: number | null;
    closed_win_rate_30d: number | null;
    pending_escalations: number;
    onboarding_dropouts_pending: number;
    stale_converted: number;
    // Logging compliance: status changes with no touchpoint within ±1h.
    compliance_status_without_touchpoint: number;
};

// BRD §0.11 Zone 2 — one row per IS Rep / ASM.
export type TeamPerfRow = {
    user_id: string;
    user_name: string | null;
    role: string | null;
    open_leads: number;
    touchpoints_today: number;
    touchpoints_week: number;
    avg_touchpoints_per_lead: number | null;
    avg_time_to_first_touch_hours: number | null;
    /** Converted ÷ (Converted + Lost) closed by this person, last 30 days (R-08). */
    closed_win_rate_30d: number | null;
    stale_leads: number; // open, no touch > stale_yellow working days (ID 85 time limit)
    critical_stale: number; // open, no touch > stale_red working days
    ooo_status: string | null;
};

// BRD §0.11 Zone 3 — 11 alert panels.
export const ALERT_PANELS = [
    "no_touch_5d",
    "no_touch_10d",
    "awaiting_decision_14d",
    "pending_escalations",
    "onboarding_dropouts",
    "stale_converted",
    "onboarding_stalled",
    "asm_no_activity",
    "address_mismatch",
    "duplicate_merge_requests",
    "out_of_territory_handoffs",
    // R-16 — 6 unanswered calls on 6 days in 45 days. Its own bucket, and
    // excluded from the no-touch panels above.
    "non_responsive",
    // ID 74 — Mark Won with no dealer-approved quote: allowed, and flagged.
    "won_without_quote",
    // ID 77.1 — Transferred to ASM, no visit within the admin-set limit.
    "transfer_visit_overdue",
    // ID 75.4 — dealer approved the quote more than said_yes_not_won working
    // days ago (the CEO card's limit), lead not marked Won.
    "finalised_not_won",
] as const;
export type AlertPanelKey = (typeof ALERT_PANELS)[number];

export const ALERT_PANEL_LABELS: Record<AlertPanelKey, string> = {
    no_touch_5d: "No Touch > 5 working days",
    no_touch_10d: "No Touch > 10 working days",
    awaiting_decision_14d: "Awaiting Customer Decision > 14 days",
    pending_escalations: "Pending Escalations",
    onboarding_dropouts: "Onboarding Dropouts Pending Review",
    stale_converted: "Stale Won / Converted (no onboarding activity 3+ days)",
    onboarding_stalled: "Onboarding stalled (dealer 7+ days / us 2+ working days)",
    asm_no_activity: "ASM No Activity After Handoff",
    address_mismatch: "Address Mismatch Review",
    duplicate_merge_requests: "Duplicate Merge Requests",
    out_of_territory_handoffs: "Out-of-Territory Handoffs",
    non_responsive: "Non-responsive (6 unanswered call days in 45)",
    won_without_quote: "Won without an approved quote",
    transfer_visit_overdue: "Awaiting field visit past 3 working days",
    finalised_not_won: "Dealer agreed, not marked Won",
};

const wd = (n: number) => `${n} working day${n === 1 ? "" : "s"}`;

/**
 * A panel's label with its live threshold — the time limits in force today
 * (ID 85, src/lib/timeLimits; the dashboard API sends them). The panel KEYS
 * keep their original numbers (no_touch_5d …) as identifiers only. Panels
 * without a limit use ALERT_PANEL_LABELS.
 */
export function alertPanelLabel(key: AlertPanelKey, limits: TimeLimits = TIME_LIMIT_DEFAULTS): string {
    switch (key) {
        case "no_touch_5d":
            return `No Touch > ${staleBandLabel(limits, "yellow")}`;
        case "no_touch_10d":
            return `No Touch > ${staleBandLabel(limits, "red")}`;
        case "awaiting_decision_14d":
            return `Awaiting Customer Decision > ${staleBandLabel(limits, "critical")}`;
        case "stale_converted":
            return `Stale Won / Converted (no onboarding activity ${limits.won_not_converted}+ days)`;
        case "onboarding_stalled":
            return `Onboarding stalled (dealer ${limits.onboarding_stall_dealer}+ days / us ${limits.onboarding_stall_us}+ working days)`;
        case "transfer_visit_overdue":
            return `Awaiting field visit past ${wd(limits.asm_transfer_first_visit)}`;
        case "finalised_not_won":
            return `Dealer approved, not marked Won after ${wd(limits.said_yes_not_won)}`;
        default:
            return ALERT_PANEL_LABELS[key];
    }
}

// Generic drill-down row used by every alert panel.
export type AlertPanelRow = {
    id: string;
    primary: string;
    secondary: string | null;
    meta: string | null;
    href: string;
};

export type DashboardFilters = {
    date_from?: string | null;
    date_to?: string | null;
    owner_id?: string | null;
    status?: string | null;
    source?: string | null;
    segment?: string | null;
    city?: string | null;
    state?: string | null;
    /** ID 11 — a BUSINESS_TYPES value, or "unset" for leads with no type yet. */
    business_type?: string | null;
    follow_up_due_today?: boolean;
    reactivated_only?: boolean;
};

export type DashboardResponse = {
    kpis: AdminKpis;
    team: TeamPerfRow[];
    alert_counts: Record<AlertPanelKey, number>;
    /** ID 85 — the time limits in force today, for the panel and column labels. */
    time_limits?: TimeLimits;
};

// ────────────────────────────── Escalations ───────────────────────────────

export const ESCALATION_RESOLUTION_ACTIONS = [
    "reassign",
    "returned",
    "no_action",
] as const;
export type EscalationResolutionAction =
    (typeof ESCALATION_RESOLUTION_ACTIONS)[number];

export type EscalationQueueRow = {
    escalation_id: string;
    dealer_lead_id: string;
    dealer_name: string | null;
    phone: string | null;
    city: string | null;
    escalation_reason: string;
    urgency: string; // normal / high / urgent
    status: string; // pending_review / resolved
    raised_by: string;
    raised_by_name: string | null;
    raised_at: string;
    resolved_at: string | null;
    resolution_action: string | null;
    has_ceo_input: boolean;
    current_owner_id: string | null;
    current_owner_name: string | null;
};

export type EscalationDetail = {
    escalation_id: string;
    dealer_lead_id: string;
    escalation_reason: string;
    escalation_notes: string;
    suggested_action: string | null;
    urgency: string;
    status: string;
    raised_by: string;
    raised_by_name: string | null;
    raised_at: string;
    ceo_comment: string | null;
    ceo_recommendation: string | null;
    ceo_recommended_at: string | null;
    resolved_by: string | null;
    resolved_by_name: string | null;
    resolved_at: string | null;
    resolution_action: string | null;
    resolution_notes: string | null;
};

export type EscalationLeadSummary = {
    id: string;
    dealer_name: string | null;
    phone: string | null;
    city: string | null;
    state: string | null;
    lead_status: LeadStatus | null;
    current_owner_id: string | null;
    current_owner_name: string | null;
};

export type EscalationThreadBundle = {
    escalation: EscalationDetail;
    lead: EscalationLeadSummary;
    touchpoints: LeadDetailTouchpoint[];
    status_history: LeadDetailStatusHistory[];
};

// ──────────────────────────── Merge requests ──────────────────────────────

// BRD §0.4 — resolution actions differ by request_type.
export const ADDRESS_MISMATCH_ACTIONS = [
    "same_dealer_relocated",
    "data_error_reject",
    "different_branch_same_owner",
    "different_dealer_sharing_number",
    "skip_keep_existing",
] as const;
export type AddressMismatchAction = (typeof ADDRESS_MISMATCH_ACTIONS)[number];

export const PHONE_COLLISION_ACTIONS = [
    "accepted_manual",
    "rejected",
    "deferred",
] as const;
export type PhoneCollisionAction = (typeof PHONE_COLLISION_ACTIONS)[number];

export const MERGE_ACTION_LABELS: Record<string, string> = {
    same_dealer_relocated: "Same dealer relocated",
    data_error_reject: "Data error — reject",
    different_branch_same_owner: "Different branch / same owner",
    different_dealer_sharing_number: "Different dealer sharing number",
    skip_keep_existing: "Skip / keep existing",
    accepted_manual: "Accepted — merged manually",
    rejected: "Rejected — not a duplicate",
    deferred: "Deferred — need more info",
};

export type MergeRequestRow = {
    id: string;
    request_type: string;
    source_lead_id: string | null;
    target_lead_id: string;
    target_dealer_name: string | null;
    target_phone: string | null;
    source_dealer_name: string | null;
    requested_by: string | null;
    requested_by_name: string | null;
    request_notes: string | null;
    status: string; // pending / accepted / rejected_not_duplicate / deferred
    resolution_action: string | null;
    admin_resolution_notes: string | null;
    resolved_at: string | null;
    created_at: string;
};

// ───────────────────────── Onboarding dropouts ────────────────────────────

// BRD §0.7 — onboarding_dropout_reason enum (6 values).
export const ONBOARDING_DROPOUT_REASONS = [
    "kyc_failed",
    "compliance_issue",
    "dealer_withdrew",
    "loan_rejected",
    "inactivity_stalled",
    "other_dropout",
] as const;
/** ID 84: display labels; inactivity_stalled reads "Went quiet". */
export const ONBOARDING_DROPOUT_REASON_LABEL: Record<string, string> = {
    kyc_failed: "KYC failed",
    compliance_issue: "Compliance issue",
    dealer_withdrew: "Dealer withdrew",
    loan_rejected: "Loan rejected",
    inactivity_stalled: "Went quiet",
    other_dropout: "Other",
};
export type OnboardingDropoutReason =
    (typeof ONBOARDING_DROPOUT_REASONS)[number];

// ID 84 (29 Sep 2026): no "keep converted" — a Won lead becomes Converted only
// when its onboarding is approved. The day-21 decision is: keep waiting
// (Stalled), flip to Lost, or re-engage.
export const DROPOUT_RESOLUTION_ACTIONS = [
    "keep_waiting",
    "flip_to_lost",
    "re_engage",
] as const;
export type DropoutResolutionAction =
    (typeof DROPOUT_RESOLUTION_ACTIONS)[number];

export type OnboardingDropoutRow = {
    id: string; // dealer_lead id
    dealer_name: string | null;
    phone: string | null;
    city: string | null;
    state: string | null;
    closed_at: string | null;
    onboarding_application_id: string | null;
    onboarding_status: string | null;
    onboarding_last_action_at: string | null;
    dropout_kind: "rejected" | "withdrawn" | "stalled";
    current_owner_id: string | null;
    current_owner_name: string | null;
};

// ──────────────────────────────── Reports ─────────────────────────────────

export const REPORT_TYPES = [
    "daily_activity",
    "lead_funnel",
    "lost_analysis",
    "ai_score_accuracy",
    "source_performance",
    "asm_handoff",
    // E-220 — the two CEO leads reports.
    "meetings_mtd",
    "funnel_by_owner",
] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

/**
 * ID 91 — reports that now live in Reports › Analyses (one version of each).
 * Their API stays for anything that still calls it; the older page lists them
 * only as links to the analysis that replaced them.
 */
export const REPORTS_MOVED_TO_ANALYSES: Partial<Record<ReportType, "lead_sources" | "ai_score" | "meetings" | "daily_activity">> = {
    source_performance: "lead_sources",
    ai_score_accuracy: "ai_score",
    meetings_mtd: "meetings",
    // 8 Dec 2026 — Kartik's date-wise activity report replaces the old one.
    daily_activity: "daily_activity",
};

export const REPORT_LABELS: Record<ReportType, string> = {
    daily_activity: "Daily Activity",
    lead_funnel: "Lead Funnel",
    lost_analysis: "Lost Analysis",
    ai_score_accuracy: "AI Score Accuracy",
    source_performance: "Source Performance",
    asm_handoff: "ASM Handoff Report",
    meetings_mtd: "Meetings (MTD)",
    funnel_by_owner: "Funnel by Owner",
};

// ──────────────────────────── E-220 meetings ──────────────────────────────

/**
 * How a meeting happened. Free text in the DB (see the E-220 migration for
 * why); this array is the vocabulary, and the order is the column order in the
 * Meetings report.
 */
export const MEETING_MODES = ["ground", "calling", "whatsapp"] as const;
export type MeetingMode = (typeof MEETING_MODES)[number];

export const MEETING_MODE_LABELS: Record<MeetingMode, string> = {
    ground: "Ground",
    calling: "Calling",
    whatsapp: "WhatsApp",
};

/**
 * Lead statuses that count as "connected but not yet converted", in funnel
 * order. Compared case-insensitively — `current_status` holds both 'new' and
 * 'New' on db-1, and an exact match would split every count in two.
 */
export const FUNNEL_TEMPERATURES = ["hot", "warm", "cold"] as const;

/*
 * There is deliberately no "converted statuses" list here. Converted means
 * dealer_leads.lead_status = 'Converted' and nothing else (review R-01, metric
 * M15). The AI dialer's current_status 'qualified' / 'ai_qualified' is an
 * intent rating, reported as "AI Qualified" — never as converted.
 */

export type ReportColumn = { key: string; label: string; numeric?: boolean };
export type ReportRow = Record<string, string | number | null>;

export type ReportResult = {
    type: ReportType;
    columns: ReportColumn[];
    rows: ReportRow[];
    /**
     * Cells that open a lead list when clicked. `idKey` names the row field
     * holding the drill id (never itself a column, so it is neither rendered
     * nor exported); `metrics` are the column keys that drill.
     */
    drill?: { idKey: string; metrics: readonly string[] };
};

// Funnel-by-Owner drill-down: the columns whose number is a count of leads,
// each of which can be opened into the list of those leads.
export const OWNER_DRILL_METRICS = [
    "owned_open",
    "not_worked",
    "touched",
    "connected",
    "hot",
    "warm",
    "cold",
    "ai_qualified",
    "ai_warm",
    "ai_cold",
    "converted",
] as const;
export type OwnerDrillMetric = (typeof OWNER_DRILL_METRICS)[number];

export type OwnerDrillLead = {
    id: string;
    dealer_name: string | null;
    shop_name: string | null;
    phone: string | null;
    city: string | null;
    state: string | null;
    lead_status: string | null;
    interest_level: string | null;
    current_status: string | null;
    last_touchpoint_at: string | null;
    /** Whose number the lead counts toward, and their name. */
    person_id?: string | null;
    person_name?: string | null;
    owner_name?: string | null;
    source?: string | null;
    area?: string | null;
    pincode?: string | null;
    created_at?: string | null;
    assigned_at?: string | null;
    last_worked_at?: string | null;
    next_follow_up_at?: string | null;
    lost_reason?: string | null;
};

// ──────────────────────────── Bulk upload ─────────────────────────────────

// BRD §0.4 — segment multi-value enum. 24 Nov tree: the one lead Segment list
// (src/lib/leads/segments.ts). An uploaded "3W" / "2W" still reads as
// "3W batteries" / "2W batteries" (parseSegments).
export { LEAD_SEGMENTS as UPLOAD_SEGMENTS } from "@/lib/leads/segments";

// One parsed CSV row before validation.
export type UploadParsedRow = {
    row_number: number;
    phone: string;
    dealer_name: string;
    city: string;
    state: string;
    contact_person?: string;
    email?: string;
    segment?: string;
    monthly_capacity?: string;
    current_supplier?: string;
    language?: string;
    source_label?: string;
    preliminary_payment_intent?: string;
    prior_call_notes?: string;
    assignee?: string;
};

// The cleaned, insertable payload for one valid row.
export type UploadInsertPayload = {
    phone: string; // normalised +91XXXXXXXXXX
    dealer_name: string;
    city: string;
    state: string;
    contact_person: string | null;
    email: string | null;
    segments: string[];
    monthly_capacity: number | null;
    current_supplier: string | null;
    language: string;
    preliminary_payment_intent: string | null;
    prior_call_notes: string | null;
    source_label: string | null;
    // Resolved from the optional `assignee` column — the active
    // inside_sales_rep / asm user this lead should land on. Null = unassigned.
    assigned_owner_id: string | null;
    assigned_owner_role: string | null;
};

export type UploadRowStatus =
    | "valid"
    | "error"
    | "duplicate_skip"
    | "address_mismatch"
    | "reactivate";

// One row after validation + dedupe classification.
export type UploadRowResult = {
    row_number: number;
    dealer_name: string;
    normalized_phone: string | null;
    city: string;
    state: string;
    status: UploadRowStatus;
    errors: string[];
    location_suggestion: string | null;
    duplicate_lead_id: string | null;
    // Display name of the resolved assignee (Owner column in the preview).
    assigned_owner_name: string | null;
    payload: UploadInsertPayload | null;
};

// Column-level validation of the uploaded sheet's header row.
export type UploadHeaderReport = {
    recognized: string[]; // canonical keys the sheet provides
    ignored: string[]; // header cells that map to no known column
    missing_required: string[]; // required columns absent from the sheet
};

export type UploadValidationResult = {
    total_rows: number;
    valid_rows: number;
    errored_rows: number;
    duplicate_rows: number;
    address_mismatch_rows: number;
    reactivate_rows: number;
    headers: UploadHeaderReport;
    rows: UploadRowResult[];
};

export type UploadBatchSummary = {
    batch_id: string;
    file_name: string;
    uploaded_by: string;
    uploaded_by_name: string | null;
    total_rows: number;
    valid_rows: number;
    errored_rows: number;
    duplicate_rows: number;
    routing_to_ai: boolean;
    source_label: string | null;
    status: string;
    rollback_window_until: string | null;
    rolled_back_at: string | null;
    created_at: string;
};

// ────────────────────────────── Settings ──────────────────────────────────

export type AssignmentConfig = {
    config_id: string | null;
    intent_score_threshold: number;
    working_hours_start: string;
    working_hours_end: string;
    working_days: string[];
    updated_by: string | null;
    updated_by_name: string | null;
    updated_at: string | null;
};

export type HolidayRow = {
    holiday_id: string;
    holiday_date: string;
    holiday_name: string;
    is_active: boolean;
};

export type TerritoryRow = {
    territory_id: string;
    asm_id: string;
    asm_name: string | null;
    state: string;
    city: string | null;
    active_from: string | null;
    active_to: string | null;
};

export type SettingsBundle = {
    assignment_config: AssignmentConfig;
    holidays: HolidayRow[];
    territories: TerritoryRow[];
};

// Lightweight user option used by every "pick a user" dropdown.
export type UserOption = {
    user_id: string;
    name: string | null;
    email: string;
    role: string | null;
    /** 22 Dec 2026: a Trontek sales executive (shown in ASM lists). */
    trontek?: boolean;
    /** A Trontek executive with no CRM login yet: listed, but a lead cannot be given to them. */
    noLogin?: boolean;
};
