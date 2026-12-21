// Partner directory (15 Dec 2026): every dealer and every customer's KYC on the
// partner login, to view and download, never to change.
//
// The pure half: roles, labels, filters and file names. No db import, so the
// browser pages, the CSV routes and the tests share one copy. Filtering in one
// place is what makes "Download CSV" return exactly the rows on screen.

/**
 * Who may open the directory pages and their APIs (all GET only).
 * 20 Dec 2026 (user): the developer login reads them too, view and download
 * only. Aadhaar / PAN / bank stay masked for it: developer is not in
 * FULL_ID_ROLES (seesFullDealerIds).
 */
export const PARTNER_DIRECTORY_ROLES = ["partner", "admin", "ceo", "developer"] as const;

export type Tone = "good" | "wait" | "bad" | "idle";

// ── dealers ─────────────────────────────────────────────────────────────────

export const DEALER_STATUSES = ["active", "pending_review", "agreement_completed", "correction", "rejected", "inactive"] as const;
export type DealerStatus = (typeof DEALER_STATUSES)[number];

export const DEALER_STATUS_LABEL: Record<DealerStatus, string> = {
    active: "Active",
    pending_review: "Pending review",
    agreement_completed: "Agreement completed",
    correction: "Correction asked",
    rejected: "Rejected",
    inactive: "Inactive",
};
export const DEALER_STATUS_TONE: Record<DealerStatus, Tone> = {
    active: "good",
    pending_review: "wait",
    agreement_completed: "wait",
    correction: "wait",
    rejected: "bad",
    inactive: "idle",
};

/**
 * An open account decides; without one, the onboarding application does.
 * "Pending review" is the same set as that card on Admin → Dealer Verification,
 * which leaves out dealers whose agreement is complete.
 */
export function dealerStatus(input: {
    accountStatus?: string | null;
    onboardingStatus?: string | null;
    reviewStatus?: string | null;
}): DealerStatus {
    const account = (input.accountStatus ?? "").trim().toLowerCase();
    const app = (input.onboardingStatus ?? "").trim().toLowerCase();
    if (account === "active") return "active";
    if (app === "correction_requested") return "correction";
    if (app === "rejected") return "rejected";
    if (account || app === "withdrawn") return "inactive";
    const review = (input.reviewStatus ?? "").trim().toLowerCase();
    return review === "agreement_completed" ? "agreement_completed" : "pending_review";
}

export type PartnerDealerRow = {
    /** accounts.id when the dealer has an account, else the application id. */
    id: string;
    dealer_code: string | null;
    name: string;
    owner_name: string | null;
    phone: string | null;
    email: string | null;
    gstin: string | null;
    company_type: string | null;
    dealer_type: string | null;
    city: string | null;
    state: string | null;
    pincode: string | null;
    address: string | null;
    status: DealerStatus;
    finance_enabled: boolean;
    salesperson: string | null;
    onboarded_at: string | null;
    documents: number;
    customers: number;
    kyc_approved: number;
};

export type DealerFilter = { q?: string; status?: string; state?: string };

const has = (values: (string | null | undefined)[], q: string) =>
    values.some((v) => (v ?? "").toLowerCase().includes(q));

export function filterDealers(rows: PartnerDealerRow[], f: DealerFilter): PartnerDealerRow[] {
    const q = (f.q ?? "").trim().toLowerCase();
    const state = stateKey(f.state);
    return rows.filter((r) => {
        if (f.status && r.status !== f.status) return false;
        if (state && stateKey(r.state) !== state) return false;
        return !q || has([r.name, r.owner_name, r.dealer_code, r.phone, r.email, r.gstin, r.city, r.state], q);
    });
}

/** "WEST BENGAL" and "West Bengal " are the same state. */
export function stateKey(v: string | null | undefined): string {
    return (v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

export function titleCase(v: string | null | undefined): string {
    return stateKey(v).replace(/(^|[\s(-])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase());
}

// ── customer KYC ────────────────────────────────────────────────────────────

export const KYC_STAGES = ["not_submitted", "in_review", "approved", "rejected", "not_required"] as const;
export type KycStage = (typeof KYC_STAGES)[number];

export const KYC_STAGE_LABEL: Record<KycStage, string> = {
    not_submitted: "Not submitted",
    in_review: "In review",
    approved: "Approved",
    rejected: "Rejected",
    not_required: "Not required",
};
export const KYC_STAGE_TONE: Record<KycStage, Tone> = {
    not_submitted: "idle",
    in_review: "wait",
    approved: "good",
    rejected: "bad",
    not_required: "idle",
};

const NOT_SUBMITTED = new Set(["", "pending", "not_started", "draft", "in_progress"]);
// KYC is passed once the file has moved on to the lender, the sale or dispatch.
const APPROVED = new Set([
    "verified",
    "kyc_approved",
    "completed",
    "product_selection_in_progress",
    "awaiting_enach",
    "loan_sanctioned",
    "dispatched",
    "sold",
]);

/** leads.kyc_status → one of five plain stages. An unknown status is "In review", never approved. */
export function kycStage(status: string | null | undefined): KycStage {
    const s = (status ?? "").trim().toLowerCase();
    if (NOT_SUBMITTED.has(s)) return "not_submitted";
    if (APPROVED.has(s)) return "approved";
    if (s === "not_required") return "not_required";
    if (s === "failed" || s.includes("rejected")) return "rejected";
    return "in_review";
}

export type PartnerCustomerRow = {
    lead_id: string;
    reference_id: string | null;
    name: string;
    phone: string | null;
    city: string | null;
    state: string | null;
    dealer_id: string | null;
    dealer_name: string | null;
    kyc_status: string | null;
    stage: KycStage;
    consent_status: string | null;
    payment_method: string | null;
    product: string | null;
    has_co_borrower: boolean;
    documents: number;
    created_at: string | null;
    updated_at: string | null;
};

export type CustomerFilter = { q?: string; stage?: string; dealer?: string; docs?: string };

export function filterCustomers(rows: PartnerCustomerRow[], f: CustomerFilter): PartnerCustomerRow[] {
    const q = (f.q ?? "").trim().toLowerCase();
    return rows.filter((r) => {
        if (f.stage && r.stage !== f.stage) return false;
        if (f.dealer && r.dealer_id !== f.dealer) return false;
        if (f.docs === "1" && r.documents === 0) return false;
        return !q || has([r.name, r.phone, r.lead_id, r.reference_id, r.dealer_name, r.dealer_id, r.city], q);
    });
}

// ── documents ───────────────────────────────────────────────────────────────

export const DOCUMENT_SOURCES = ["dealer", "agreement", "customer", "co_borrower", "requested", "consent"] as const;
export type DocumentSource = (typeof DOCUMENT_SOURCES)[number];

export function isDocumentSource(v: string): v is DocumentSource {
    return (DOCUMENT_SOURCES as readonly string[]).includes(v);
}

export type PartnerDocument = {
    source: DocumentSource;
    id: string;
    label: string;
    file_name: string | null;
    kind: "image" | "pdf" | "file";
    tone: Tone;
    status: string;
    uploaded_at: string | null;
    /** false: the row exists but its file is not in our storage. */
    available: boolean;
};

const DOC_LABEL: Record<string, string> = {
    aadhaar_front: "Aadhaar (front)",
    aadhaar_back: "Aadhaar (back)",
    pan_card: "PAN card",
    company_pan: "Company PAN",
    passport_photo: "Passport photo",
    owner_photo: "Owner photo",
    owner_aadhaar: "Owner Aadhaar",
    address_proof: "Address proof",
    esign_consent: "eSign consent",
    video_kyc: "Video KYC",
    rc_copy: "RC copy",
    bank_statement: "Bank statement",
    bank_statement_3_months: "Bank statement (3 months)",
    cancelled_cheque: "Cancelled cheque",
    undated_cheques: "Undated cheques",
    gst_certificate: "GST certificate",
    udyam_certificate: "Udyam certificate",
    udyam: "Udyam certificate",
    itr: "Income tax returns",
    itr_3_years: "Income tax returns (3 years)",
    mou: "Memorandum of Association",
    mou_document: "Memorandum of Association",
    aoa: "Articles of Association",
    aoa_document: "Articles of Association",
    partnership_deed: "Partnership deed",
    partner_photo: "Partner photo",
};

/** "director_photo_1" → "Director photo 1"; known types get their proper name. */
export function documentLabel(type: string | null | undefined): string {
    const raw = (type ?? "").trim();
    if (!raw) return "Document";
    const known = DOC_LABEL[raw.toLowerCase()];
    if (known) return known;
    const words = raw.replace(/[_-]+/g, " ").trim().toLowerCase();
    return (words.charAt(0).toUpperCase() + words.slice(1)).replace(/\b(pan|gst|rc|itr|cibil)\b/gi, (m) =>
        m.toUpperCase(),
    );
}

export function fileKind(nameOrUrl: string | null | undefined): PartnerDocument["kind"] {
    const s = (nameOrUrl ?? "").split(/[?#]/)[0].toLowerCase();
    if (/\.(jpe?g|png|webp|gif)$/.test(s)) return "image";
    return s.endsWith(".pdf") ? "pdf" : "file";
}

/** How a check or a document stands, in one word and one colour. */
export function checkOutcome(status: string | null | undefined): { tone: Tone; label: string } {
    const s = (status ?? "").trim().toLowerCase();
    if (/^(success|verified|accepted|approved|passed|completed|signed|admin_verified|esign_completed)$/.test(s)) {
        return { tone: "good", label: "Verified" };
    }
    if (/(reject|fail|expired|mismatch)/.test(s)) return { tone: "bad", label: "Rejected" };
    return { tone: "wait", label: "Pending" };
}

/** A credit score is a number out of 900; every other check scores a match in percent. */
export function checkScore(type: string | null | undefined, score: unknown): string | null {
    if (score === null || score === undefined || score === "" || !Number.isFinite(Number(score))) return null;
    return /cibil|bureau|equifax/i.test(type ?? "") ? `Score ${Number(score)}` : `${Number(score)}% match`;
}

/** A name safe for a Content-Disposition header and a ZIP entry. */
export function downloadName(parts: (string | null | undefined)[], ext: string): string {
    const base = parts
        .map((p) =>
            (p ?? "")
                .normalize("NFKD")
                .replace(/[^a-zA-Z0-9]+/g, "_")
                .replace(/^_+|_+$/g, ""),
        )
        .filter(Boolean)
        .join("-")
        .slice(0, 110);
    const safeExt = ext.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toLowerCase();
    return `${base || "document"}${safeExt ? `.${safeExt}` : ""}`;
}

/**
 * Names and addresses are typed by dealers and customers. A cell starting with
 * = or @ (or +/- before a non-digit) would run as a formula in Excel.
 */
export function csvSafe(v: string | null | undefined): string {
    const s = v ?? "";
    return /^\s*(?:[=@]|[+-](?!\d))/.test(s) ? `'${s}` : s;
}
