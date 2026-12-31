/**
 * Decentro KYC API Client
 * Set DECENTRO_BASE_URL to switch between environments:
 *   Sandbox:    https://in.staging.decentro.tech
 *   Production: https://in.decentro.tech
 */

const BASE_URL = process.env.DECENTRO_BASE_URL || (
    process.env.NODE_ENV === 'production'
        ? 'https://in.decentro.tech'
        : 'https://in.staging.decentro.tech'
);
const CLIENT_ID = process.env.DECENTRO_CLIENT_ID!;
const CLIENT_SECRET = process.env.DECENTRO_CLIENT_SECRET!;
const MODULE_SECRET_KYC = process.env.DECENTRO_MODULE_SECRET_KYC;
const MODULE_SECRET_BANKING = process.env.DECENTRO_MODULE_SECRET_BANKING;
const MODULE_SECRET_CREDIT = process.env.DECENTRO_MODULE_SECRET_CREDIT;
// Forensics module (face_match, video_liveness — /v2/kyc/forensics/*) lives on
// a separate Decentro module from KYC OCR. Some tiers require an explicit
// module_secret for it; others (e.g. the sandbox tier face_match is wired
// against today) accept the call with no module_secret. Set this env var only
// if Decentro tells you a Forensics-scoped secret is needed — otherwise leave
// it unset so the videoLiveness() call mirrors faceMatch().
const MODULE_SECRET_FORENSICS = process.env.DECENTRO_MODULE_SECRET_FORENSICS;
const PROVIDER_SECRET = process.env.DECENTRO_PROVIDER_SECRET;

// A call with no answer used to hang for minutes and hold up every check after it.
const CALL_TIMEOUT_MS = 45_000;

function genRefId(): string {
    const ts = Date.now().toString(36).toUpperCase();
    const rand = Math.random().toString(36).slice(2, 7).toUpperCase();
    return `ITR-${ts}-${rand}`;
}

function isRealSecret(val?: string): boolean {
    return !!val && !val.startsWith('your_') && val.length > 5;
}

// Surface missing bank-verification secrets once at module load so deployment
// misconfig is visible in logs/Vercel without waiting for the first admin
// attempt to fail. Keep as warn (not throw) so unrelated KYC paths still work
// when only banking is unconfigured (e.g. a preview env without Decentro).
if (!isRealSecret(MODULE_SECRET_BANKING) || !isRealSecret(PROVIDER_SECRET)) {
    const missing = [
        !isRealSecret(MODULE_SECRET_BANKING) && 'DECENTRO_MODULE_SECRET_BANKING',
        !isRealSecret(PROVIDER_SECRET) && 'DECENTRO_PROVIDER_SECRET',
    ].filter(Boolean).join(', ');
    console.warn(
        `[decentro] Bank account verification is disabled — missing env var(s): ${missing}. ` +
        `Set these in the deployment environment to enable v2 bank verification.`,
    );
}

// Prod Decentro tiers require `module_secret` on KYC scan/extract endpoints
// (Aadhaar OCR). Staging doesn't. Warn if we appear to be pointed at prod
// without the KYC module secret configured.
if (BASE_URL.includes('in.decentro.tech') && !BASE_URL.includes('staging') && !isRealSecret(MODULE_SECRET_KYC)) {
    console.warn(
        `[decentro] KYC OCR (Aadhaar auto-fill, doc extraction) may fail with "pricing configuration" ` +
        `errors — DECENTRO_MODULE_SECRET_KYC is not set but BASE_URL points to production. ` +
        `Set DECENTRO_MODULE_SECRET_KYC in the deployment environment.`,
    );
}

function kycHeaders(): Record<string, string> {
    // Per Decentro: KYC endpoints authenticate with client_id + client_secret only.
    return {
        'client_id': CLIENT_ID,
        'client_secret': CLIENT_SECRET,
        'Content-Type': 'application/json',
        'accept': 'application/json',
    };
}

function bankingHeaders(): Record<string, string> {
    const h: Record<string, string> = {
        'client_id': CLIENT_ID,
        'client_secret': CLIENT_SECRET,
        'Content-Type': 'application/json',
    };
    if (isRealSecret(MODULE_SECRET_BANKING)) h['module_secret'] = MODULE_SECRET_BANKING!;
    return h;
}

// ─── Public Registry Validate (PAN / GSTIN / Voter ID / DL) ─────────────────

export type PublicRegistryDocType =
    | 'PAN' | 'PAN-DETAILED' | 'PAN_DETAILED_COMPLETE' | 'PAN_BANK_ACCOUNT_LINKAGE' | 'PAN-MATCH' | 'PAN_COMPARE'
    | 'GSTIN' | 'GSTIN_DETAILED'
    | 'VOTERID'
    | 'DRIVING_LICENSE'
    | 'FSSAI' | 'UDYOG_AADHAAR' | 'CIN' | 'DIN';

export interface ValidateDocParams {
    document_type: PublicRegistryDocType;
    id_number: string;
    consent_purpose?: string;
    dob?: string;           // Required for DRIVING_LICENSE (YYYY-MM-DD)
    generate_pdf?: boolean;
}

export async function validateDocument(params: ValidateDocParams) {
    const body: Record<string, unknown> = {
        reference_id: genRefId(),
        document_type: params.document_type,
        id_number: params.id_number,
        consent: 'Y',
        consent_purpose: params.consent_purpose || 'For bank account purpose only',
    };
    if (params.dob) body.dob = params.dob;
    if (params.generate_pdf) body.generate_pdf = true;

    const res = await fetch(`${BASE_URL}/kyc/public_registry/validate`, {
        method: 'POST',
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        headers: kycHeaders(),
        body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) {
        console.error('[Decentro validateDocument] HTTP', res.status, JSON.stringify(data));
        return { responseStatus: 'ERROR', status: 'ERROR', message: data?.message || data?.error || `Decentro API returned HTTP ${res.status}`, ...data };
    }
    return data;
}

// ─── Aadhaar OTP ─────────────────────────────────────────────────────────────

export async function aadhaarGenerateOtp(aadhaar_number: string) {
    const res = await fetch(`${BASE_URL}/v2/kyc/aadhaar/otp`, {
        method: 'POST',
        headers: kycHeaders(),
        body: JSON.stringify({
            reference_id: genRefId(),
            aadhaar_number,
            consent: 'Y',
            consent_purpose: 'Customer Aadhaar verification for loan processing',
        }),
    });
    return res.json();
}

export async function aadhaarValidateOtp(decentro_txn_id: string, otp: string) {
    const res = await fetch(`${BASE_URL}/v2/kyc/aadhaar/otp/validate`, {
        method: 'POST',
        headers: kycHeaders(),
        body: JSON.stringify({
            reference_id: genRefId(),
            decentro_txn_id,
            otp,
        }),
    });
    return res.json();
}

// ─── Bank Account Verification (V2) ─────────────────────────────────────────
// POST /core_banking/money_transfer/validate_account
// Auth: client_id + client_secret + module_secret (core banking) + provider_secret

export interface BankVerifyParams {
    account_number: string;
    ifsc: string;
    name?: string;
    mobile_number?: string;
    perform_name_match?: boolean;
    validation_type?: 'penniless' | 'pennydrop' | 'hybrid';
}

function coreBankingHeaders(): Record<string, string> {
    const h: Record<string, string> = {
        'client_id': CLIENT_ID,
        'client_secret': CLIENT_SECRET,
        'Content-Type': 'application/json',
        'accept': 'application/json',
    };
    if (isRealSecret(MODULE_SECRET_BANKING)) h['module_secret'] = MODULE_SECRET_BANKING!;
    if (isRealSecret(PROVIDER_SECRET)) h['provider_secret'] = PROVIDER_SECRET!;
    return h;
}

export async function verifyBankAccount(params: BankVerifyParams) {
    if (!isRealSecret(MODULE_SECRET_BANKING) || !isRealSecret(PROVIDER_SECRET)) {
        return {
            responseStatus: 'ERROR',
            status: 'ERROR',
            message:
                'DECENTRO_MODULE_SECRET_BANKING and DECENTRO_PROVIDER_SECRET must be set in .env.local for v2 bank verification.',
        };
    }

    const body: Record<string, unknown> = {
        reference_id: genRefId(),
        purpose_message: 'Account verification for loan application',
        validation_type: params.validation_type || 'penniless',
        perform_name_match: params.perform_name_match ?? !!params.name,
        beneficiary_details: {
            account_number: params.account_number,
            ifsc: params.ifsc,
            ...(params.name ? { name: params.name } : {}),
        },
    };

    const res = await fetch(`${BASE_URL}/core_banking/money_transfer/validate_account`, {
        method: 'POST',
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        headers: coreBankingHeaders(),
        body: JSON.stringify(body),
    });
    return res.json();
}

// ─── Face Match ───────────────────────────────────────────────────────────────

export async function faceMatch(image1: Blob, image2: Blob) {
    const form = new FormData();
    form.append('reference_id', genRefId());
    form.append('consent', 'Y');
    form.append('consent_purpose', 'Face match for customer identity verification');
    form.append('image1', image1, 'image1.jpg');
    form.append('image2', image2, 'image2.jpg');

    const headers: Record<string, string> = {
        'client_id': CLIENT_ID,
        'client_secret': CLIENT_SECRET,
    };

    const res = await fetch(`${BASE_URL}/v2/kyc/forensics/face_match`, {
        method: 'POST',
        headers,
        body: form,
    });
    return res.json();
}

// ─── Video Liveness (Farsight Face Forensics) ───────────────────────────────
// POST /v2/kyc/forensics/video_liveness — passive liveness check on a recorded
// short selfie video. Returns { status: SUCCESS|FAILURE, confidence: 0.0-1.0 }.
// Auth: client_id + client_secret + module_secret (KYC tier).

export interface VideoLivenessResult {
    decentroTxnId?: string;
    status?: string;
    responseStatus?: string;
    responseCode?: string;
    message?: string;
    data?: { status?: string; confidence?: string | number };
    responseKey?: string;
}

// Decentro rejects `consent_purpose` values that contain special characters,
// replying with "Unsanitized values detected for key(s): consent_purpose.
// Kindly sanitize ... by removing special characters such as . @ # $ % ^ & * !
// ; : ' " ~ ` ? = + ) (". That rejection fails the WHOLE request before the
// video is ever scored, so the track lands as failed. Strip anything outside
// [A-Za-z0-9 hyphen] and collapse whitespace so no caller can trip it.
function sanitizeConsentPurpose(s: string): string {
    const cleaned = s.replace(/[^A-Za-z0-9 -]/g, ' ').replace(/\s+/g, ' ').trim();
    return cleaned || 'Customer video liveness for loan KYC';
}

export async function videoLiveness(
    video: Blob,
    consentPurpose: string = 'Customer video liveness for loan KYC',
    filename: string = 'liveness.webm',
): Promise<VideoLivenessResult> {
    const form = new FormData();
    form.append('reference_id', genRefId());
    form.append('consent', 'true');
    form.append('consent_purpose', sanitizeConsentPurpose(consentPurpose));
    form.append('video', video, filename);

    // Forensics endpoints (face_match + video_liveness) authenticate with
    // client_id + client_secret only on our tier — same as faceMatch() above.
    // DO NOT fall back to MODULE_SECRET_KYC: that secret is scoped to the
    // KYC OCR module, and sending it here makes Decentro reply with
    // "Authentication failed for accessing the module".
    // Only attach a module_secret if MODULE_SECRET_FORENSICS is explicitly
    // configured (set this env var if Decentro tells you the Forensics
    // module requires its own secret on your tier).
    const headers: Record<string, string> = {
        'client_id': CLIENT_ID,
        'client_secret': CLIENT_SECRET,
    };
    if (isRealSecret(MODULE_SECRET_FORENSICS)) {
        headers['module_secret'] = MODULE_SECRET_FORENSICS!;
    }

    const url = `${BASE_URL}/v2/kyc/forensics/video_liveness`;
    console.log(
        `[Decentro VideoLiveness] POST ${url} size=${video.size}B file=${filename} module_secret=${
            isRealSecret(MODULE_SECRET_FORENSICS) ? 'forensics' : 'none'
        }`,
    );

    const res = await fetch(url, { method: 'POST', headers, body: form });
    const json = await res.json();
    console.log(
        `[Decentro VideoLiveness] Response status=${res.status}:`,
        JSON.stringify(json).slice(0, 1000),
    );
    return json;
}

// ─── Active Video Liveness (Farsight) ───────────────────────────────────────
// Two-step Decentro flow:
//   1. POST /v2/kyc/forensics/active_video_liveness/initiate
//      → returns videoLivenessUrl + decentroTxnId
//   2. POST /v2/kyc/forensics/active_video_liveness/:decentroTxnId
//      → returns videoFaceMatchResults, audioMatchResults, staticRisk,
//        prerecordedRisk, liveliness, geoLocation
// Auth: client_id + client_secret only on our tier — Forensics module.
// Set DECENTRO_MODULE_SECRET_FORENSICS only if Decentro tells you the
// Forensics module requires its own secret on your tier.

function forensicsHeaders(): Record<string, string> {
    const h: Record<string, string> = {
        'client_id': CLIENT_ID,
        'client_secret': CLIENT_SECRET,
        'Content-Type': 'application/json',
        'accept': 'application/json',
    };
    if (isRealSecret(MODULE_SECRET_FORENSICS)) {
        h['module_secret'] = MODULE_SECRET_FORENSICS!;
    }
    return h;
}

export interface ActiveLivenessInitiateParams {
    reference_id: string;
    redirect_url: string;
    callback_url: string;
    face_image_urls?: string[];
    face_image_base64s?: string[];
    consent_purpose?: string;
}

export interface ActiveLivenessInitiateResult {
    decentroTxnId?: string;
    status?: string;
    responseStatus?: string;
    responseCode?: string;
    videoLivenessUrl?: string;
    message?: string;
    [k: string]: unknown;
}

export async function activeVideoLivenessInitiate(
    p: ActiveLivenessInitiateParams,
): Promise<ActiveLivenessInitiateResult> {
    const totalImages =
        (p.face_image_urls?.length || 0) + (p.face_image_base64s?.length || 0);
    if (totalImages === 0) {
        return {
            status: 'FAILURE',
            responseCode: 'CLIENT_ERROR',
            message: 'At least one face_image_url or face_image_base64 is required',
        };
    }
    if (totalImages > 4) {
        return {
            status: 'FAILURE',
            responseCode: 'CLIENT_ERROR',
            message: 'Total face images (urls + base64s) must not exceed 4',
        };
    }

    const body: Record<string, unknown> = {
        consent: true,
        purpose: p.consent_purpose || 'Identity Verification',
        reference_id: p.reference_id,
        redirect_url: p.redirect_url,
        callback_url: p.callback_url,
    };
    if (p.face_image_urls && p.face_image_urls.length > 0) {
        body.face_image_urls = p.face_image_urls;
    }
    if (p.face_image_base64s && p.face_image_base64s.length > 0) {
        body.face_image_base64s = p.face_image_base64s;
    }

    const url = `${BASE_URL}/v2/kyc/forensics/active_video_liveness/initiate`;
    console.log(
        `[Decentro ActiveLiveness Initiate] POST ${url} ref=${p.reference_id} urls=${p.face_image_urls?.length || 0} base64s=${p.face_image_base64s?.length || 0} module_secret=${
            isRealSecret(MODULE_SECRET_FORENSICS) ? 'forensics' : 'none'
        }`,
    );

    const res = await fetch(url, {
        method: 'POST',
        headers: forensicsHeaders(),
        body: JSON.stringify(body),
    });
    const json = await res.json();
    console.log(
        `[Decentro ActiveLiveness Initiate] Response status=${res.status}:`,
        JSON.stringify(json).slice(0, 1200),
    );
    return json;
}

export interface ActiveLivenessResultData {
    videoFaceMatchResults?: Array<{
        originalImage?: string;
        results?: { matchScore?: number; covariance?: number };
        finalMatchImage?: string;
    }>;
    audioMatchResults?: { matchScore?: number };
    staticRisk?: string | boolean;
    prerecordedRisk?: string | boolean;
    liveliness?: string;
    geoLocation?: { latitude?: string; longitude?: string };
}

export interface ActiveLivenessResult {
    decentroTxnId?: string;
    status?: string;
    responseStatus?: string;
    responseCode?: string;
    message?: string;
    data?: ActiveLivenessResultData;
    [k: string]: unknown;
}

export async function activeVideoLivenessResult(
    decentroTxnId: string,
    reference_id: string,
    consent_purpose: string = 'Identity Verification Results',
): Promise<ActiveLivenessResult> {
    const body = {
        consent: true,
        purpose: consent_purpose,
        reference_id,
    };

    const url = `${BASE_URL}/v2/kyc/forensics/active_video_liveness/${encodeURIComponent(decentroTxnId)}`;
    console.log(
        `[Decentro ActiveLiveness Result] POST ${url} ref=${reference_id} module_secret=${
            isRealSecret(MODULE_SECRET_FORENSICS) ? 'forensics' : 'none'
        }`,
    );

    const res = await fetch(url, {
        method: 'POST',
        headers: forensicsHeaders(),
        body: JSON.stringify(body),
    });
    const json = await res.json();
    console.log(
        `[Decentro ActiveLiveness Result] Response status=${res.status}:`,
        JSON.stringify(json).slice(0, 1500),
    );
    return json;
}

// ─── Document Classification ──────────────────────────────────────────────────

export type ClassificationDocType = 'PAN' | 'AADHAAR' | 'AADHAAR_BACK' | 'DRIVING_LICENSE' | 'VOTERID' | 'PASSPORT' | 'CHEQUE' | 'BANK_STATEMENT' | 'RC' | 'UNKNOWN';

const DOC_TYPE_TO_CLASSIFICATION: Record<string, ClassificationDocType> = {
    'aadhaar_front': 'AADHAAR',
    'aadhaar_back': 'AADHAAR_BACK',
    'pan_card': 'PAN',
    'passport_photo': 'PASSPORT',
    'address_proof': 'AADHAAR',
    'rc_copy': 'RC',
    'bank_statement': 'BANK_STATEMENT',
    'cheque_1': 'CHEQUE',
    'cheque_2': 'CHEQUE',
    'cheque_3': 'CHEQUE',
    'cheque_4': 'CHEQUE',
};

export function getExpectedDocClass(docType: string): ClassificationDocType {
    return DOC_TYPE_TO_CLASSIFICATION[docType] || 'UNKNOWN';
}

export async function classifyDocument(documentBlob: Blob, filename: string) {
    const lastDot = filename.lastIndexOf('.');
    const sanitizedFilename = lastDot > 0
        ? filename.slice(0, lastDot).replace(/\./g, '_') + filename.slice(lastDot)
        : filename;

    const form = new FormData();
    form.append('reference_id', genRefId());
    form.append('consent', 'Y');
    form.append('consent_purpose', 'Document classification for KYC verification');
    form.append('document', documentBlob, sanitizedFilename);

    const headers: Record<string, string> = {
        'client_id': CLIENT_ID,
        'client_secret': CLIENT_SECRET,
    };
    if (isRealSecret(MODULE_SECRET_KYC)) {
        headers['module_secret'] = MODULE_SECRET_KYC!;
    }

    try {
        const res = await fetch(`${BASE_URL}/kyc/document/classify`, {
            method: 'POST',
            headers,
            body: form,
        });
        return res.json();
    } catch {
        // Classification API may not be available - return null to allow fallback
        return null;
    }
}

// ─── Document OCR ─────────────────────────────────────────────────────────────

export type OcrDocType = 'PAN' | 'AADHAAR' | 'DRIVING_LICENSE' | 'VOTERID' | 'PASSPORT';
export type OcrDocSide = 'FRONT' | 'BACK' | undefined;

export interface ExtractDocumentOcrOptions {
    /**
     * When true, do NOT send the `module_secret` header even if
     * DECENTRO_MODULE_SECRET_KYC is set in env. Use this when the
     * SKU you're calling rejects requests carrying module_secret —
     * e.g. PAN OCR on our prod module returns metadata-only error
     * responses when module_secret is included, but works when it's
     * omitted (mirrors the curl shape we've verified end-to-end).
     */
    skipModuleSecret?: boolean;
    /**
     * Override the `consent_purpose` form field. Defaults to
     * 'Document OCR extraction for KYC verification'. Set to
     * 'for bank account purpose only' for PAN to mirror the working
     * curl exactly.
     */
    consentPurpose?: string;
}

export async function extractDocumentOcr(
    document_type: OcrDocType,
    documentBlob: Blob,
    filename: string,
    document_side?: OcrDocSide,
    signal?: AbortSignal,
    kycValidate?: boolean,
    options?: ExtractDocumentOcrOptions,
) {
    // Decentro rejects filenames with multiple periods — sanitize by keeping only the last one (extension)
    const lastDot = filename.lastIndexOf('.');
    const sanitizedFilename = lastDot > 0
        ? filename.slice(0, lastDot).replace(/\./g, '_') + filename.slice(lastDot)
        : filename;

    const form = new FormData();
    form.append('reference_id', genRefId());
    form.append('document_type', document_type);
    form.append('consent', 'Y');
    form.append(
        'consent_purpose',
        options?.consentPurpose || 'Document OCR extraction for KYC verification',
    );
    // kyc_validate=1 makes Decentro cross-check the doc against UIDAI/NSDL
    // (requires OTP for Aadhaar → fails for plain extraction flows). Default
    // is now to not send the param at all — that matches the curl shape known
    // to succeed on our prod module. Callers can still opt in by passing
    // kycValidate=true when they actually want NSDL/UIDAI validation.
    if (kycValidate !== undefined) {
        form.append('kyc_validate', kycValidate ? '1' : '0');
    }
    form.append('document', documentBlob, sanitizedFilename);
    // Tell Decentro which side of the document this is — needed for Aadhaar to know whether
    // to prioritize name/DOB (front) or address/id-number (back) extraction.
    if (document_side) {
        form.append('document_side', document_side);
        form.append('side', document_side.toLowerCase()); // alt key for older API versions
    }

    const headers: Record<string, string> = {
        'client_id': CLIENT_ID,
        'client_secret': CLIENT_SECRET,
    };
    // Production Decentro tiers scope KYC OCR on a separate pricing SKU gated by
    // `module_secret`. Staging doesn't require it; prod rejects with
    // "API usage disallowed due to missing pricing configuration" when absent.
    // Some SKUs (e.g. PAN OCR on our prod module) work the OPPOSITE way and
    // reject when module_secret is sent — caller can opt out via options.
    if (!options?.skipModuleSecret && isRealSecret(MODULE_SECRET_KYC)) {
        headers['module_secret'] = MODULE_SECRET_KYC!;
    }

    const url = `${BASE_URL}/kyc/scan_extract/ocr`;
    console.log(
        `[Decentro OCR] POST ${url} document_type=${document_type}${document_side ? ` side=${document_side}` : ''} file=${filename} size=${documentBlob.size}`,
    );

    const res = await fetch(url, {
        method: 'POST',
        headers,
        body: form,
        signal,
    });

    const json = await res.json();
    // Log full response so field-name mismatches are visible in dev server log
    console.log(
        `[Decentro OCR] Response status=${res.status}:`,
        JSON.stringify(json).slice(0, 2000),
    );
    return json;
}

// Aadhaar-specific OCR call that follows the documented Decentro interface
// (https://docs.decentro.tech — Document Extraction body params). The docs
// say:
//   - kyc_validate is "Not applicable when document_type is aadhaar"
//   - document_back is an officially-supported field for sending the back
//     image in the SAME request, so Decentro extracts both sides in one
//     call. There is no `document_side` / `side` parameter in the docs.
// Our older extractDocumentOcr() path fired two parallel requests, one per
// side with an undocumented `document_side` form field. That apparently
// behaves differently on the itarang_prod SKU — the dealer flow returned
// empty / failure responses while the single-request admin flow
// (extractDocumentOcr without both sides) works fine for PAN.
export async function extractAadhaarOcr(
    frontBlob: Blob,
    frontFilename: string,
    backBlob: Blob,
    backFilename: string,
    signal?: AbortSignal,
    options?: ExtractDocumentOcrOptions,
) {
    const sanitize = (n: string): string => {
        const lastDot = n.lastIndexOf('.');
        return lastDot > 0
            ? n.slice(0, lastDot).replace(/\./g, '_') + n.slice(lastDot)
            : n;
    };

    const form = new FormData();
    form.append('reference_id', genRefId());
    form.append('document_type', 'AADHAAR');
    form.append('consent', 'Y');
    form.append(
        'consent_purpose',
        options?.consentPurpose || 'Document OCR extraction for KYC verification',
    );
    // kyc_validate is N/A for Aadhaar per Decentro docs (offline verification).
    // We omit it entirely rather than send 0 or 1 — the docs say default is 1
    // when absent, but since it's ignored for Aadhaar either way, we rely on
    // the documented "not applicable" behavior.
    form.append('document', frontBlob, sanitize(frontFilename));
    form.append('document_back', backBlob, sanitize(backFilename));

    const headers: Record<string, string> = {
        'client_id': CLIENT_ID,
        'client_secret': CLIENT_SECRET,
    };
    // Some SKUs reject the OCR request when module_secret is included even
    // though it's required by other endpoints. Caller can opt out via options.
    if (!options?.skipModuleSecret && isRealSecret(MODULE_SECRET_KYC)) {
        headers['module_secret'] = MODULE_SECRET_KYC!;
    }

    const url = `${BASE_URL}/kyc/scan_extract/ocr`;
    console.log(
        `[Decentro OCR] POST ${url} document_type=AADHAAR both-sides front=${frontFilename} (${frontBlob.size}B) back=${backFilename} (${backBlob.size}B)`,
    );

    const res = await fetch(url, {
        method: 'POST',
        headers,
        body: form,
        signal,
    });

    const json = await res.json();
    console.log(
        `[Decentro OCR] Response status=${res.status}:`,
        JSON.stringify(json).slice(0, 2000),
    );
    return json;
}

// ─── OCR Data Comparison Helpers ──────────────────────────────────────────────

export interface OcrComparisonField {
    field: string;
    label: string;
    ocrValue: string | null;
    leadValue: string | null;
    match: boolean;
    similarity?: number;
}

function normalizeString(s: string | null | undefined): string {
    return (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function stringSimilarity(a: string, b: string): number {
    const na = normalizeString(a);
    const nb = normalizeString(b);
    if (!na || !nb) return 0;
    if (na === nb) return 100;

    // Simple Levenshtein-based similarity
    const longer = na.length > nb.length ? na : nb;
    const shorter = na.length > nb.length ? nb : na;
    if (longer.length === 0) return 100;

    const costs: number[] = [];
    for (let i = 0; i <= shorter.length; i++) {
        let lastValue = i;
        for (let j = 0; j <= longer.length; j++) {
            if (i === 0) { costs[j] = j; }
            else if (j > 0) {
                let newValue = costs[j - 1];
                if (shorter.charAt(i - 1) !== longer.charAt(j - 1)) {
                    newValue = Math.min(Math.min(newValue, lastValue), costs[j]) + 1;
                }
                costs[j - 1] = lastValue;
                lastValue = newValue;
            }
        }
        if (i > 0) costs[longer.length] = lastValue;
    }
    return Math.round(((longer.length - costs[longer.length]) / longer.length) * 100);
}

export function compareOcrWithLead(
    ocrData: Record<string, any>,
    leadData: { full_name?: string; father_or_husband_name?: string; dob?: string; phone?: string; current_address?: string },
    _docType: string
): OcrComparisonField[] {
    const comparisons: OcrComparisonField[] = [];

    // Extract name from OCR based on doc type
    const ocrName = ocrData?.name || ocrData?.full_name || ocrData?.nameOnCard || null;
    if (ocrName || leadData.full_name) {
        const sim = stringSimilarity(ocrName, leadData.full_name || '');
        comparisons.push({
            field: 'name',
            label: 'Full Name',
            ocrValue: ocrName,
            leadValue: leadData.full_name || null,
            match: sim >= 80,
            similarity: sim,
        });
    }

    // Father/Husband Name
    const ocrFather = ocrData?.fatherName || ocrData?.father_name || ocrData?.fatherOrHusbandName || null;
    if (ocrFather || leadData.father_or_husband_name) {
        const sim = stringSimilarity(ocrFather, leadData.father_or_husband_name || '');
        comparisons.push({
            field: 'father_name',
            label: 'Father/Husband Name',
            ocrValue: ocrFather,
            leadValue: leadData.father_or_husband_name || null,
            match: sim >= 80,
            similarity: sim,
        });
    }

    // Date of Birth
    const ocrDob = ocrData?.dob || ocrData?.dateOfBirth || ocrData?.date_of_birth || null;
    if (ocrDob || leadData.dob) {
        const leadDobStr = leadData.dob ? new Date(leadData.dob).toISOString().slice(0, 10) : '';
        const ocrDobNorm = ocrDob ? normalizeDate(ocrDob) : '';
        comparisons.push({
            field: 'dob',
            label: 'Date of Birth',
            ocrValue: ocrDob,
            leadValue: leadDobStr || null,
            match: ocrDobNorm === leadDobStr,
            similarity: ocrDobNorm === leadDobStr ? 100 : 0,
        });
    }

    // Address (for Aadhaar)
    const ocrAddress = ocrData?.address || ocrData?.currentAddress || null;
    if (ocrAddress || leadData.current_address) {
        const sim = stringSimilarity(ocrAddress, leadData.current_address || '');
        comparisons.push({
            field: 'address',
            label: 'Address',
            ocrValue: ocrAddress,
            leadValue: leadData.current_address || null,
            match: sim >= 70,
            similarity: sim,
        });
    }

    return comparisons;
}

function normalizeDate(dateStr: string): string {
    // Try various date formats and convert to YYYY-MM-DD
    const cleaned = dateStr.replace(/[/\\]/g, '-');
    // DD-MM-YYYY
    const ddmmyyyy = cleaned.match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if (ddmmyyyy) return `${ddmmyyyy[3]}-${ddmmyyyy[2]}-${ddmmyyyy[1]}`;
    // YYYY-MM-DD
    const yyyymmdd = cleaned.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (yyyymmdd) return cleaned;
    // Try Date parsing
    try {
        const d = new Date(dateStr);
        if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
    } catch { /* ignore */ }
    return dateStr;
}

// Export helpers for reuse in cross-match module
export { stringSimilarity, normalizeString, normalizeDate };

// ─── Decentro SMS (Communications module) ───────────────────────────────────
// Env-driven so the exact endpoint path, module secret, DLT template, and
// request field names can be tuned once Decentro confirms the shape for our
// account. While DECENTRO_SMS_ENABLED is false or DECENTRO_SMS_ENDPOINT is
// missing, sendDecentroSms() skips cleanly — the DigiLocker flow still works
// via the admin's Copy/Open buttons.

const SMS_ENDPOINT      = process.env.DECENTRO_SMS_ENDPOINT || '';
const SMS_MODULE_SECRET = process.env.DECENTRO_SMS_MODULE_SECRET;
const SMS_TEMPLATE_ID   = process.env.DECENTRO_SMS_TEMPLATE_ID;
const SMS_SENDER_ID     = process.env.DECENTRO_SMS_SENDER_ID;

// Allow SMS to point at a different Decentro tenant/env (e.g. staging) than
// the rest of the modules. KYC/Banking/Credit are typically on prod, but SMS
// can run on staging while DLT templates are being approved on prod.
const SMS_BASE_URL      = process.env.DECENTRO_SMS_BASE_URL || BASE_URL;
const SMS_CLIENT_ID     = process.env.DECENTRO_SMS_CLIENT_ID || CLIENT_ID;
const SMS_CLIENT_SECRET = process.env.DECENTRO_SMS_CLIENT_SECRET || CLIENT_SECRET;

function smsHeaders(): Record<string, string> {
    const h: Record<string, string> = {
        'client_id': SMS_CLIENT_ID,
        'client_secret': SMS_CLIENT_SECRET,
        'Content-Type': 'application/json',
        'accept': 'application/json',
    };
    if (isRealSecret(SMS_MODULE_SECRET)) h['module_secret'] = SMS_MODULE_SECRET!;
    return h;
}

// Shared builder for the DigiLocker SMS body. Keep a single source so the
// initial send and any retry send identical text — DLT compliance in India
// requires the carrier-approved template to match exactly, otherwise the
// message is silently dropped.
export function buildDigilockerSmsMessage(
    digilockerUrl: string,
    linkValidityHours: number,
): string {
    return `Complete Aadhaar KYC for your Itarang loan: ${digilockerUrl} (valid ${linkValidityHours}h)`;
}

export interface SendSmsParams {
    mobile_number: string;
    message: string;
    reference_id?: string;
}

export interface SendSmsResult {
    success: boolean;
    skipped?: boolean;
    messageId: string | null;
    error: string | null;
    raw: unknown;
}

export async function sendDecentroSms(p: SendSmsParams): Promise<SendSmsResult> {
    // Re-read the enable flag on every call so flipping it in prod env
    // doesn't require a server restart (the others can stay captured).
    const smsEnabled = process.env.DECENTRO_SMS_ENABLED === 'true';
    if (!smsEnabled || !SMS_ENDPOINT) {
        return {
            success: false,
            skipped: true,
            messageId: null,
            error: 'sms_disabled',
            raw: null,
        };
    }

    const phone = (p.mobile_number || '').replace(/\D/g, '').slice(-10);
    if (phone.length !== 10) {
        return {
            success: false,
            messageId: null,
            error: `invalid_mobile:${p.mobile_number}`,
            raw: null,
        };
    }

    const body: Record<string, unknown> = {
        reference_id: p.reference_id || genRefId(),
        mobile_number: phone,
        message: p.message,
        consent: 'Y',
    };
    if (SMS_TEMPLATE_ID) body.template_id = SMS_TEMPLATE_ID;
    if (SMS_SENDER_ID)   body.sender_id   = SMS_SENDER_ID;

    const url = `${SMS_BASE_URL}${SMS_ENDPOINT}`;
    console.log(`[Decentro SMS] POST ${url} to=${phone.slice(0, 2)}XXXX${phone.slice(-2)} ref=${body.reference_id}`);

    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: smsHeaders(),
            body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        const ok = res.ok && (data?.status === 'SUCCESS' || data?.responseStatus === 'SUCCESS');
        const messageId =
            data?.data?.messageId ||
            data?.data?.message_id ||
            data?.decentroTxnId ||
            data?.data?.decentroTxnId ||
            null;
        const errorMsg = ok
            ? null
            : (data?.message || data?.error || `HTTP ${res.status}`);

        console.log(`[Decentro SMS] Response status=${res.status} ok=${ok} messageId=${messageId ?? 'null'}`);

        return { success: ok, messageId, error: errorMsg, raw: data };
    } catch (err) {
        const msg = err instanceof Error ? err.message : 'network_error';
        console.error('[Decentro SMS] Send failed:', msg);
        return { success: false, messageId: null, error: msg, raw: null };
    }
}

// ─── DigiLocker eAadhaar (two-step flow) ────────────────────────────────────
// Step 1: Initiate Session → get auth URL + decentro_transaction_id
// Step 2: Get eAadhaar     → fetch Aadhaar data using transaction ID

export interface DigilockerInitSessionParams {
    reference_id: string;
    redirect_url: string;
    consent_purpose?: string;
    mobile_number?: string;
    email?: string | null;
    notification_channel?: 'sms' | 'whatsapp' | 'email' | 'both';
    /** DigiLocker document codes the customer is asked to share: ADHAR, PANCR. Unset = Decentro's default. */
    documents?: string[];
}

/** Step 1: Initiate DigiLocker session — returns auth URL for customer */
export async function digilockerInitiateSession(params: DigilockerInitSessionParams) {
    const body: Record<string, unknown> = {
        reference_id: params.reference_id,
        consent: true,
        consent_purpose: params.consent_purpose || 'Aadhaar verification for loan application',
        redirect_url: params.redirect_url,
        redirect_to_signup: false,
        abstract_access_token: true,
    };
    if (params.documents?.length) body.documents_for_consent = params.documents;

    // Send notification to customer so they receive the DigiLocker link
    if (params.mobile_number) {
        const phone = params.mobile_number.replace(/\D/g, '').slice(-10);
        const channel = params.notification_channel || 'sms';

        if (channel === 'sms' || channel === 'both') {
            body.notifications = {
                ...(body.notifications as object || {}),
                sms: { mobile_number: phone },
            };
        }
        if (channel === 'whatsapp' || channel === 'both') {
            body.notifications = {
                ...(body.notifications as object || {}),
                whatsapp: { mobile_number: phone },
            };
        }
        if (channel === 'email' && params.email) {
            body.notifications = {
                ...(body.notifications as object || {}),
                email: { email_id: params.email },
            };
        }
    }

    const res = await fetch(`${BASE_URL}/v2/kyc/digilocker/initiate_session`, {
        method: 'POST',
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        headers: kycHeaders(),
        body: JSON.stringify(body),
    });
    return res.json();
}

// Alias for backward compatibility with existing imports
export const digilockerSsoInit = digilockerInitiateSession;

export interface DigilockerGetEaadhaarParams {
    initial_decentro_transaction_id: string;
    reference_id: string;
    consent_purpose?: string;
    generate_xml?: boolean;
    generate_pdf?: boolean;
}

/** Step 2: Fetch eAadhaar data using the transaction ID from initiate_session */
export async function digilockerGetEaadhaar(params: DigilockerGetEaadhaarParams) {
    const body = {
        initial_decentro_transaction_id: params.initial_decentro_transaction_id,
        consent: true,
        consent_purpose: params.consent_purpose || 'Aadhaar verification for loan application',
        reference_id: params.reference_id,
        generate_xml: params.generate_xml ?? false,
        generate_pdf: params.generate_pdf ?? false,
    };

    const res = await fetch(`${BASE_URL}/v2/kyc/digilocker/eaadhaar`, {
        method: 'POST',
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        headers: kycHeaders(),
        body: JSON.stringify(body),
    });
    return res.json();
}

/** Documents in the customer's DigiLocker (PAN is doctype PANCR), from the same session as eAadhaar. */
export async function digilockerIssuedFiles(decentroTxnId: string) {
    const res = await fetch(`${BASE_URL}/v2/kyc/digilocker/issued_files`, {
        method: 'POST',
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        headers: kycHeaders(),
        body: JSON.stringify({
            initial_decentro_transaction_id: decentroTxnId,
            consent: true,
            consent_purpose: 'PAN verification for loan application',
            reference_id: genRefId(),
        }),
    });
    return res.json();
}

/** The PAN card's details from DigiLocker (issuer: Income Tax Department). Only PAN is supported by this call. */
export async function digilockerPanData(decentroTxnId: string, fileUrn: string) {
    const res = await fetch(`${BASE_URL}/v2/kyc/digilocker/file/data`, {
        method: 'POST',
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        headers: kycHeaders(),
        body: JSON.stringify({
            // Decentro refuses "initiation_…" here (error_empty_transaction_id, 31 Dec 2026).
            initial_decentro_transaction_id: decentroTxnId,
            file_urn: fileUrn,
            consent: true,
            consent_purpose: 'PAN verification for loan application',
            reference_id: genRefId(),
        }),
    });
    return res.json();
}

/**
 * PAN alone, through DigiLocker's UIStream (DIGILOCKER_PAN_CERTIFICATE). The
 * address in data.url works for 15 minutes; the PAN is posted to callback_url.
 */
export async function uistreamPanSession(params: { callback_url: string; redirect_url: string; mobile?: string | null; name?: string | null; pan?: string | null }) {
    const mobile = (params.mobile ?? '').replace(/\D/g, '').slice(-10);
    const pan = (params.pan ?? '').toUpperCase().trim();
    const res = await fetch(`${BASE_URL}/v2/kyc/workflows/uistream`, {
        method: 'POST',
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        headers: kycHeaders(),
        body: JSON.stringify({
            reference_id: genRefId(),
            consent: true,
            purpose: 'PAN verification for battery loan application',
            callback_url: params.callback_url,
            redirect_url: params.redirect_url,
            uistream: 'DIGILOCKER_PAN_CERTIFICATE',
            additional_data: {
                ...(mobile.length === 10 ? { mobile } : {}),
                ...(params.name?.trim() ? { name: params.name.trim() } : {}),
                ...(/^[A-Z]{5}\d{4}[A-Z]$/.test(pan) ? { pan } : {}),
            },
            skip_survey: true,
            disable_multiple_tabs: false,
            language: 'en',
            force_aadhaar: false,
            force_mobile: false,
            clear_cookies: false,
        }),
    });
    return res.json();
}

/** Check status / fetch eAadhaar — calls the eAadhaar endpoint with the transaction ID */
export async function digilockerCheckStatus(decentroTxnId: string) {
    return digilockerGetEaadhaar({
        initial_decentro_transaction_id: decentroTxnId,
        reference_id: genRefId(),
    });
}

// ─── Credit Bureau (Equifax via Decentro) ───────────────────────────────────
// Score:       POST /v2/bytes/credit-score       (lightweight — mobile + name)
// Report:      POST /v2/financial_services/credit_bureau/credit_report/summary

function creditHeaders(): Record<string, string> {
    const h: Record<string, string> = {
        'client_id': CLIENT_ID,
        'client_secret': CLIENT_SECRET,
        'Content-Type': 'application/json',
        'accept': 'application/json',
    };
    // Per Decentro: CIBIL/credit-bureau endpoints authenticate with client_id +
    // client_secret only. Sending a module_secret scoped to a different module
    // (e.g. KYC) triggers E00030 error_unauthorized_module. Only attach one if
    // an explicit credit-module secret is configured.
    if (isRealSecret(MODULE_SECRET_CREDIT)) h['module_secret'] = MODULE_SECRET_CREDIT!;
    return h;
}

export interface CibilParams {
    name: string;
    pan: string;
    dob: string;      // YYYY-MM-DD
    phone: string;
    address: string;
    pincode?: string;      // 6-digit Indian pincode — bureau lookup uses this
    address_type?: 'H' | 'O' | 'X';   // H=Home, O=Office, X=Other (defaults to H)
}

/** Credit score via Bytes module (lightweight — mobile + name + PAN).
 *  Name is uppercased to match the canonical PAN-card format that CIBIL
 *  typically stores against each PAN.
 *  18 Dec 2026: Decentro now rejects this call without a document_id
 *  ("document_id cannot be null or empty"), so the PAN goes with it — same
 *  document_type/document_id pair the report call already sends. */
export async function fetchCibilScore(params: CibilParams) {
    const pan = (params.pan || '').toUpperCase().replace(/\s/g, '');
    const body: Record<string, string> = {
        mobile: params.phone.replace(/\D/g, '').slice(-10),
        name: params.name.trim().toUpperCase(),
    };
    if (pan) {
        body.document_type = 'PAN';
        body.document_id = pan;
    }

    console.log('[CIBIL Score] Request body:', JSON.stringify({
        ...body,
        mobile: `******${body.mobile.slice(-4)}`,
        document_id: pan ? `${pan.slice(0, 3)}****${pan.slice(-2)}` : undefined,
    }));

    const res = await fetch(`${BASE_URL}/v2/bytes/credit-score`, {
        method: 'POST',
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        headers: creditHeaders(),
        body: JSON.stringify(body),
    });
    return res.json();
}

/** Full credit report summary — returns score + accounts + enquiries
 *  Decentro requires: reference_id, consent, consent_purpose, name, mobile,
 *  inquiry_purpose, date_of_birth, address_type, address, pincode, document_type,
 *  document_id. Missing pincode/address_type degrades the bureau match and often
 *  returns "Consumer not found" even for leads that do exist on CIBIL. */
export async function fetchCibilReport(params: CibilParams) {
    const pincode = (params.pincode || '').replace(/\D/g, '').slice(0, 6)
        || (params.address.match(/\b\d{6}\b/)?.[0] ?? '');

    const body: Record<string, unknown> = {
        reference_id: genRefId(),
        consent: true,
        consent_purpose: 'Credit report for loan application processing',
        name: params.name.trim().toUpperCase(),
        mobile: params.phone.replace(/\D/g, '').slice(-10),
        inquiry_purpose: 'PL',
        address_type: params.address_type || 'H',
    };

    if (params.pan) {
        body.document_type = 'PAN';
        body.document_id = params.pan.toUpperCase().trim();
    }
    if (params.dob) body.date_of_birth = params.dob;
    // Decentro rejects the whole call (error_unsanitized_values) if the
    // address has any of . @ # $ % ^ & * ! ; : ' " ~ ` ? = + ( ) — e.g. the
    // "S/O: …" prefix Aadhaar addresses carry. Swap them for spaces.
    const address = (params.address || '')
        .replace(/[.@#$%^&*!;:'"~`?=+()]/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/\s+,/g, ',')
        .trim();
    if (address) body.address = address;
    if (pincode) body.pincode = pincode;

    console.log('[CIBIL Report] Request body:', JSON.stringify({
        ...body,
        document_id: body.document_id ? `${String(body.document_id).slice(0, 3)}****${String(body.document_id).slice(-2)}` : undefined,
        mobile: body.mobile ? `******${String(body.mobile).slice(-4)}` : undefined,
    }));

    const res = await fetch(`${BASE_URL}/v2/financial_services/credit_bureau/credit_report/summary`, {
        method: 'POST',
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        headers: creditHeaders(),
        body: JSON.stringify(body),
    });
    return res.json();
}

// ─── RC to Chassis (Vehicle) ─────────────────────────────────────────────────
// Staging: POST /v2/bytes/converter/rc/chassis

export async function verifyRcNumber(rc_number: string) {
    const body = {
        reference_id: genRefId(),
        consent: true,
        purpose: 'Vehicle RC verification for loan',
        id: rc_number.toUpperCase().trim().replace(/[^A-Z0-9]/g, ''),
    };

    const res = await fetch(`${BASE_URL}/v2/bytes/converter/rc/chassis`, {
        method: 'POST',
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        headers: kycHeaders(),
        body: JSON.stringify(body),
    });
    return res.json();
}
