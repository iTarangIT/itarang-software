'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
    AlertCircle, CheckCircle2, ChevronRight, Clock, Download, Eye,
    FileText, Loader2, Phone, RefreshCw, Scan, Send, Shield, Upload, X, Wallet,
} from 'lucide-react';
import {
    SectionCard, InputField, SelectField, DocumentCard, StatusBadge, ProgressHeader,
    StickyBottomBar, ErrorBanner, PrimaryButton, SecondaryButton,
    OutlineButton, FullPageLoader, OCRModal,
} from '@/components/dealer-portal/lead-wizard/shared';
import { DatePicker } from '@/components/ui/date-picker';
import { FINANCE_DOCUMENTS } from '@/components/dealer-portal/lead-wizard/constants';
import ReferenceContactsCard from '@/components/dealer-portal/lead-wizard/ReferenceContactsCard';
import OtherDocumentsSection, { type RequestedDoc as OtherRequestedDoc } from '@/components/dealer-portal/lead-wizard/OtherDocumentsSection';
import ConsentOtpCard from '@/components/dealer-portal/lead-wizard/ConsentOtpCard';
import LeadWorkNote from '@/components/dealer-portal/lead-wizard/LeadWorkNote';
import { isMaskedAadhaar } from '@/lib/kyc/aadhaarMask';
import { onFreshFileClick } from '@/lib/storage/freshFileLink';

// ─── Types ─────────────────────────────────────────────────────────────────

type UploadedDoc = {
    id?: string;
    doc_type: string;
    file_url: string | null;
    /** ID 166 item 12: false when this dealer may not open the file (not its own upload). */
    file_viewable?: boolean;
    file_name?: string | null;
    file_size?: number | null;
    uploaded_at?: string | null;
    doc_status?: string;
    verification_status?: string;
    rejection_reason?: string | null;
    failed_reason?: string | null;
};

type RequestedDoc = {
    id: string;
    doc_label: string;
    doc_key: string;
    doc_for?: string;
    is_required: boolean;
    file_url: string | null;
    /** ID 166 item 12: false when this dealer may not open the file. */
    file_viewable?: boolean;
    upload_status: 'not_uploaded' | 'uploaded' | 'rejected' | 'verified' | string;
    rejection_reason: string | null;
    uploaded_at: string | null;
    created_at: string;
};

type Step3Context = {
    lead_kyc_status: string;
    requires_supporting_docs: boolean;
    requires_co_borrower: boolean;
    is_replacement: boolean;
    // Set once when the dealer hits Submit for Verification. Used as a
    // monotonic gate for the Submit button — survives admin's downstream
    // status changes (step_3_cleared / kyc_approved / etc.) so the dealer
    // never sees a "Submit again" affordance once they've already submitted.
    co_borrower_submitted_at: string | null;
    latest_co_borrower_request: {
        id: string;
        attempt_number: number;
        reason: string | null;
        status: string;
        created_at: string;
    } | null;
    supporting_docs_summary: {
        total: number;
        required: number;
        uploaded: number;
        verified: number;
        rejected: number;
    };
    /** Extra documents asked for the co-borrower (E-394 — NBFC approval conditions). */
    co_borrower_extra_docs?: { total: number; pending: number };
};

// ─── Preview Customer Profile (read-only side-by-side modal) ───────────────
function maskAadhaar(value?: string | null): string {
    if (!value) return '—';
    const digits = String(value).replace(/\D/g, '');
    if (digits.length < 4) return digits;
    return `XXXX XXXX ${digits.slice(-4)}`;
}

function fmtDob(value?: string | null): string {
    if (!value) return '—';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function PreviewProfileModal({
    open, onClose, lead, borrowerForm, includeCoBorrower,
}: {
    open: boolean;
    onClose: () => void;
    lead: any;
    borrowerForm: any;
    includeCoBorrower: boolean;
}) {
    if (!open) return null;
    const Field = ({ label, value }: { label: string; value: any }) => (
        <div className="py-2 border-b border-gray-100 last:border-b-0">
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wide">{label}</p>
            <p className="text-sm font-medium text-gray-900 mt-0.5 break-words">{value || '—'}</p>
        </div>
    );

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
            <div className="bg-white rounded-2xl shadow-2xl max-w-4xl w-full max-h-[90vh] overflow-hidden flex flex-col">
                <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
                    <div>
                        <h3 className="text-lg font-bold text-gray-900">Customer Profile (read-only)</h3>
                        <p className="text-xs text-gray-500 mt-0.5">Snapshot of primary applicant{includeCoBorrower ? ' and co-borrower' : ''}.</p>
                    </div>
                    <button onClick={onClose} className="p-1 hover:bg-gray-100 rounded-lg" aria-label="Close">
                        <X className="w-5 h-5 text-gray-400" />
                    </button>
                </div>

                <div className={`grid ${includeCoBorrower ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'} gap-0 overflow-y-auto`}>
                    {/* Primary applicant */}
                    <div className="p-6 border-r border-gray-100">
                        <p className="text-[10px] font-black text-blue-600 uppercase tracking-widest mb-3">Primary Applicant</p>
                        <Field label="Name" value={lead?.full_name || lead?.owner_name} />
                        <Field label="Phone" value={lead?.phone || lead?.owner_contact} />
                        <Field label="Date of Birth" value={fmtDob(lead?.dob)} />
                        <Field label="Aadhaar" value={maskAadhaar(lead?.aadhaar_no)} />
                        <Field label="PAN" value={lead?.pan_no} />
                        <Field label="Permanent Address" value={lead?.permanent_address} />
                        <Field label="Current Address" value={lead?.current_address || lead?.local_address} />
                    </div>

                    {/* Co-borrower */}
                    {includeCoBorrower ? (
                        <div className="p-6">
                            <p className="text-[10px] font-black text-emerald-600 uppercase tracking-widest mb-3">Co-Borrower</p>
                            <Field label="Name" value={borrowerForm?.full_name} />
                            <Field label="Father / Husband" value={borrowerForm?.father_or_husband_name} />
                            <Field label="Phone" value={borrowerForm?.phone} />
                            <Field label="Date of Birth" value={fmtDob(borrowerForm?.dob)} />
                            <Field label="Aadhaar" value={maskAadhaar(borrowerForm?.aadhaar_no)} />
                            <Field label="PAN" value={borrowerForm?.pan_no} />
                            <Field label="Relationship" value={borrowerForm?.relationship ? borrowerForm.relationship.charAt(0).toUpperCase() + borrowerForm.relationship.slice(1) : '—'} />
                            <Field label="Permanent Address" value={borrowerForm?.permanent_address} />
                            <Field label="Current Address" value={borrowerForm?.current_address} />
                        </div>
                    ) : null}
                </div>

                <div className="px-6 py-4 border-t border-gray-100 bg-gray-50 flex justify-end">
                    <button
                        onClick={onClose}
                        className="px-5 py-2 bg-[#0047AB] text-white rounded-lg text-sm font-bold hover:bg-[#003580]"
                    >
                        Close
                    </button>
                </div>
            </div>
        </div>
    );
}

// ─── Other-Documentation Card (admin-requested supporting docs) ─────────────
function RequestedDocCard({
    doc, uploading, onUpload,
}: {
    doc: RequestedDoc;
    uploading: boolean;
    onUpload: (file: File) => void;
}) {
    const status = doc.upload_status;
    const statusBadge =
        status === 'verified' ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 bg-emerald-100 text-emerald-700 rounded-full text-[11px] font-bold">
                <CheckCircle2 className="w-3 h-3" /> Verified
            </span>
        ) : status === 'rejected' ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 bg-red-100 text-red-700 rounded-full text-[11px] font-bold">
                <AlertCircle className="w-3 h-3" /> Rejected
            </span>
        ) : status === 'uploaded' ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 bg-amber-100 text-amber-700 rounded-full text-[11px] font-bold">
                <Clock className="w-3 h-3" /> Pending Review
            </span>
        ) : (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 bg-gray-100 text-gray-600 rounded-full text-[11px] font-bold">
                Not Uploaded
            </span>
        );

    const borderClass =
        status === 'verified' ? 'border-emerald-200 bg-emerald-50/40'
        : status === 'rejected' ? 'border-red-200 bg-red-50/40'
        : status === 'uploaded' ? 'border-amber-200 bg-amber-50/40'
        : 'border-gray-200 bg-white';

    const canUpload = !uploading && status !== 'verified';
    const buttonLabel =
        status === 'rejected' ? 'Re-upload'
        : status === 'uploaded' ? 'Replace'
        : 'Upload';

    return (
        <div className={`rounded-2xl border-2 ${borderClass} p-4 transition-all`}>
            <div className="flex items-start justify-between gap-2 mb-2">
                <div className="min-w-0">
                    <h4 className="text-sm font-bold text-gray-900 truncate">
                        {doc.doc_label}
                        {doc.is_required && <span className="text-red-500 ml-1">*</span>}
                    </h4>
                    {!doc.is_required && (
                        <span className="text-[10px] font-medium text-gray-500 uppercase tracking-wide">Optional</span>
                    )}
                </div>
                {statusBadge}
            </div>

            {doc.rejection_reason && (
                <div className={`mb-2 text-xs ${status === 'rejected' ? 'text-red-700 bg-red-50 border border-red-200' : 'text-gray-600 bg-gray-50 border border-gray-100'} rounded-lg px-3 py-2`}>
                    <span className="font-bold">{status === 'rejected' ? 'Rejection reason: ' : 'Admin reason: '}</span>
                    <span className="italic">{doc.rejection_reason}</span>
                </div>
            )}

            {doc.uploaded_at && (
                <p className="text-[11px] text-gray-500 mb-2">
                    Uploaded: {new Date(doc.uploaded_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                </p>
            )}

            <div className="flex items-center gap-2 mt-3">
                {doc.file_url && doc.file_viewable !== false && (
                    <a
                        href={doc.file_url}
                        onClick={(e) => onFreshFileClick(e, doc.file_url)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-gray-200 rounded-lg text-[11px] font-bold text-gray-700 hover:bg-gray-50"
                    >
                        <Eye className="w-3 h-3" /> View
                    </a>
                )}
                {canUpload && (
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#0047AB] text-white rounded-lg text-[11px] font-bold hover:bg-[#003580] cursor-pointer">
                        {uploading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                        {uploading ? 'Uploading...' : buttonLabel}
                        <input
                            type="file"
                            className="hidden"
                            accept="image/png,image/jpeg,image/jpg,application/pdf"
                            onChange={e => e.target.files?.[0] && onUpload(e.target.files[0])}
                        />
                    </label>
                )}
            </div>
        </div>
    );
}

// ─── Consent Helpers ───────────────────────────────────────────────────────

function isFinalConsentStatus(status: string) {
    return ['admin_verified', 'manual_verified', 'verified'].includes((status || '').toLowerCase());
}

function ConsentStatusBadge({ status }: { status: string }) {
    const s = (status || '').toLowerCase();
    if (isFinalConsentStatus(s))
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-100 text-emerald-700 rounded-full text-xs font-bold"><CheckCircle2 className="w-3 h-3" />Verified</span>;
    if (s === 'admin_review_pending')
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-amber-100 text-amber-700 rounded-full text-xs font-bold"><Clock className="w-3 h-3" />Pending Review</span>;
    if (s === 'admin_rejected')
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-red-100 text-red-700 rounded-full text-xs font-bold"><AlertCircle className="w-3 h-3" />Rejected</span>;
    if (s === 'esign_failed')
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-red-100 text-red-700 rounded-full text-xs font-bold"><AlertCircle className="w-3 h-3" />eSign Failed</span>;
    if (s === 'esign_blocked')
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-red-100 text-red-700 rounded-full text-xs font-bold"><AlertCircle className="w-3 h-3" />Blocked</span>;
    if (s === 'expired')
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-amber-100 text-amber-700 rounded-full text-xs font-bold"><Clock className="w-3 h-3" />Expired</span>;
    if (s === 'esign_completed')
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-100 text-emerald-700 rounded-full text-xs font-bold"><CheckCircle2 className="w-3 h-3" />Co-borrower Signed</span>;
    if (s === 'esign_in_progress')
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-blue-100 text-blue-700 rounded-full text-xs font-bold"><Loader2 className="w-3 h-3 animate-spin" />Signing in Progress</span>;
    if (s === 'link_sent' || s === 'link_opened')
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-blue-100 text-blue-700 rounded-full text-xs font-bold"><Send className="w-3 h-3" />{s === 'link_opened' ? 'Link Opened' : 'Link Sent'}</span>;
    if (s === 'consent_generated')
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-teal-100 text-teal-700 rounded-full text-xs font-bold"><FileText className="w-3 h-3" />PDF Generated</span>;
    if (s === 'consent_uploaded')
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-blue-100 text-blue-700 rounded-full text-xs font-bold"><Upload className="w-3 h-3" />Uploaded</span>;
    return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-gray-100 text-gray-600 rounded-full text-xs font-bold">Awaiting Signature</span>;
}

// ─── Main Page ─────────────────────────────────────────────────────────────

export default function BorrowerConsentPage() {
    const router = useRouter();
    const params = useParams();
    const leadId = params.id as string;

    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [lead, setLead] = useState<any>(null);
    const [accessDenied, setAccessDenied] = useState(false);
    const [apiError, setApiError] = useState<string | null>(null);

    // Borrower form (editable)
    const [borrowerForm, setBorrowerForm] = useState({
        full_name: '', father_or_husband_name: '', dob: '', phone: '',
        email: '', pan_no: '', aadhaar_no: '',
        current_address: '', permanent_address: '', is_current_same: false,
        marital_status: '', income: '', relationship: '',
    });
    const [borrowerErrors, setBorrowerErrors] = useState<Record<string, string>>({});

    // Documents & Verifications
    const [uploadedDocs, setUploadedDocs] = useState<Record<string, UploadedDoc>>({});
    const [verifications, setVerifications] = useState<{ type: string; label: string; status: string; last_update?: string | null; failed_reason?: string | null }[]>([
        { type: 'aadhaar', label: 'Adhaar Verification', status: 'pending' },
        { type: 'pan', label: 'Pan verification', status: 'pending' },
        { type: 'bank', label: 'Bank Verification', status: 'pending' },
        { type: 'address_proof', label: 'Address Proof', status: 'pending' },
        { type: 'rc', label: 'RC Verification', status: 'pending' },
    ]);

    // Consent
    const [consentStatus, setConsentStatus] = useState<string>('awaiting_signature');
    const [consentPath, setConsentPath] = useState<'none' | 'digital' | 'manual'>('none');
    const [consentLoading, setConsentLoading] = useState(false);
    const [consentPdfUrl, setConsentPdfUrl] = useState<string | null>(null);
    const [consentRecord, setConsentRecord] = useState<any>(null);

    // Draft / navigation
    const [savingDraft, setSavingDraft] = useState(false);
    const [lastSaved, setLastSaved] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);

    // Aadhaar OCR autofill
    const [showOCR, setShowOCR] = useState(false);

    // Admin-requested supporting documents
    const [requestedDocs, setRequestedDocs] = useState<RequestedDoc[]>([]);
    const [requestedUploading, setRequestedUploading] = useState<Record<string, boolean>>({});

    // Step 3 context (gating, banner data) — fetched from /step3-context endpoint
    const [step3Ctx, setStep3Ctx] = useState<Step3Context | null>(null);
    // 9 Dec 2026 — Other/Self Finance: what the wallet pays for the co-borrower's checks.
    const [cbWalletGate, setCbWalletGate] = useState<{ applies: boolean; ok: boolean; message: string; rechargeUrl: string } | null>(null);
    const cbGateWanted = String(lead?.payment_method ?? '').toLowerCase() === 'other_finance' && !!step3Ctx?.requires_co_borrower && !step3Ctx?.co_borrower_submitted_at;
    const loadCbWalletGate = async () => {
        try {
            const r = await fetch(`/api/kyc/${leadId}/wallet-gate?for=co_borrower`, { cache: 'no-store' });
            const j = await r.json();
            setCbWalletGate(j?.data?.walletGate ?? null);
        } catch { /* best-effort — the server re-checks on Submit */ }
    };
    useEffect(() => {
        if (cbGateWanted) void loadCbWalletGate();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cbGateWanted, leadId]);

    // Preview Customer Profile modal
    const [showPreview, setShowPreview] = useState(false);

    // ─── Data Loading ──────────────────────────────────────────────────────

    const loadPageData = async (soft = false) => {
        if (soft) setRefreshing(true);
        else setLoading(true);

        try {
            setApiError(null);

            const accessRes = await fetch(`/api/kyc/${leadId}/access-check`, { cache: 'no-store' });
            const accessJson = await accessRes.json();

            const canAccess = accessJson?.data?.canAccess ?? accessJson?.allowed ?? false;
            const fetchedLead = accessJson?.data?.lead ?? accessJson?.lead ?? null;

            if (!canAccess) { setAccessDenied(true); setLead(fetchedLead); return; }

            if (!fetchedLead) {
                setAccessDenied(true);
                setApiError('Lead record could not be loaded. Please return to lead creation and try again.');
                return;
            }

            setAccessDenied(false);
            setLead(fetchedLead);
            if (fetchedLead?.borrower_consent_status) setConsentStatus(fetchedLead.borrower_consent_status);

            // Borrower is treated as independent from the customer. We do NOT
            // prefill the borrower form from lead (customer) fields — only
            // borrower-specific details persisted under this lead should
            // populate the form.

            const [personalRes, docsRes, verificationsRes, consentRes, requestedRes, ctxRes] = await Promise.allSettled([
                fetch(`/api/kyc/${leadId}/borrower-details`, { cache: 'no-store' }),
                fetch(`/api/kyc/${leadId}/documents?doc_for=borrower`, { cache: 'no-store' }),
                fetch(`/api/kyc/${leadId}/verifications?verification_for=borrower`, { cache: 'no-store' }),
                fetch(`/api/kyc/${leadId}/consent/status?consent_for=borrower`, { cache: 'no-store' }),
                fetch(`/api/kyc/${leadId}/requested-docs?doc_for=primary`, { cache: 'no-store' }),
                fetch(`/api/kyc/${leadId}/step3-context`, { cache: 'no-store' }),
            ]);

            // Populate borrower form only from saved borrower-specific details.
            if (!soft && personalRes.status === 'fulfilled') {
                const personalJson = await personalRes.value.json();
                if (personalJson?.success && personalJson.data) {
                    const pd = personalJson.data;
                    setBorrowerForm(prev => ({
                        ...prev,
                        full_name: pd.full_name || pd.borrower_name || '',
                        phone: pd.phone || pd.borrower_phone || '',
                        permanent_address: pd.permanent_address || '',
                        aadhaar_no: pd.aadhaar_no || '',
                        pan_no: pd.pan_no || '',
                        email: pd.email || '',
                        income: pd.income || '',
                        marital_status: pd.marital_status || '',
                        father_or_husband_name: pd.father_husband_name || '',
                        current_address: pd.local_address || '',
                        dob: pd.dob ? new Date(pd.dob).toISOString().split('T')[0] : '',
                        relationship: pd.relationship || '',
                        is_current_same: pd.is_current_same ?? false,
                    }));
                }
            }

            if (docsRes.status === 'fulfilled') {
                const docsJson = await docsRes.value.json();
                if (docsJson?.success && Array.isArray(docsJson.data)) {
                    const mapped: Record<string, UploadedDoc> = {};
                    for (const doc of docsJson.data) mapped[doc.doc_type] = doc;
                    setUploadedDocs(mapped);
                }
            }

            if (consentRes.status === 'fulfilled') {
                const consentJson = await consentRes.value.json();
                if (consentJson?.success && consentJson.data) {
                    setConsentRecord(consentJson.data);
                    if (consentJson.data.consent_status) setConsentStatus(consentJson.data.consent_status);
                    // Restore the generated/signed PDF URL so the "View / Download
                    // Consent PDF" link survives a page reload (the manual-consent
                    // auto-download only fires once, on the original generate call).
                    const pdf = consentJson.data.signed_consent_url || consentJson.data.generated_pdf_url;
                    if (pdf) setConsentPdfUrl(pdf);
                }
            }

            if (verificationsRes.status === 'fulfilled') {
                const verJson = await verificationsRes.value.json();
                if (verJson?.success && Array.isArray(verJson.data) && verJson.data.length > 0) {
                    let rows = verJson.data as { type: string; label: string; status: string; last_update?: string | null; failed_reason?: string | null }[];
                    // 10 Dec 2026 — Other/Self Finance: every co-borrower check
                    // shows as a row here (not started until it runs), the same
                    // way the customer's checks show at Step 2.
                    if (String(fetchedLead?.payment_method ?? '').toLowerCase() === 'other_finance') {
                        const OF_CO: [string, string][] = [['aadhaar', 'Co-borrower Aadhaar Verification'], ['pan', 'Co-borrower PAN Verification'], ['bank', 'Co-borrower Bank Verification'], ['cibil', 'Co-borrower CIBIL Score']];
                        const have = new Set(rows.map((r) => r.type.replace(/^coborrower_/, '')));
                        rows = [...OF_CO.filter(([t]) => !have.has(t)).map(([type, label]) => ({ type, label, status: 'not_started' })), ...rows];
                    }
                    setVerifications(rows);
                }
            }

            if (requestedRes.status === 'fulfilled') {
                const reqJson = await requestedRes.value.json();
                if (reqJson?.success && Array.isArray(reqJson.data)) {
                    const sorted = [...reqJson.data].sort((a: RequestedDoc, b: RequestedDoc) => {
                        if (a.is_required !== b.is_required) return a.is_required ? -1 : 1;
                        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
                    });
                    setRequestedDocs(sorted);
                }
            }

            if (ctxRes.status === 'fulfilled') {
                const ctxJson = await ctxRes.value.json();
                if (ctxJson?.success && ctxJson.data) {
                    setStep3Ctx(ctxJson.data);
                }
            }
        } catch {
            setApiError('Failed to load data');
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    };

    useEffect(() => { loadPageData(); }, [leadId]);

    // Auto-poll consent when waiting
    useEffect(() => {
        const waitingStatuses = ['link_sent', 'link_opened', 'esign_in_progress'];
        if (!waitingStatuses.includes(consentStatus)) return;
        const interval = setInterval(() => loadPageData(true), 10000);
        return () => clearInterval(interval);
    }, [consentStatus, leadId]);

    // Auto-poll Step 3 verification status every 5s while the lead is in any
    // pending-admin state — the admin's accept/reject and final approval
    // should appear without a manual refresh, and the "Next: Product
    // Selection" button should light up as soon as kyc_status flips to
    // step_3_cleared / kyc_approved. Polling also runs once the dealer has
    // submitted a co-borrower so the supporting-docs-only path is covered too.
    useEffect(() => {
        const PENDING_ADMIN = new Set([
            'pending_itarang_verification',
            'pending_itarang_reverification',
            'awaiting_additional_docs',
            'awaiting_co_borrower_kyc',
            'awaiting_co_borrower_replacement',
            'awaiting_doc_reupload',
            'awaiting_both',
        ]);
        const status = lead?.kyc_status || '';
        const cleared = ['step_3_cleared', 'kyc_approved'].includes(status);
        const submittedCo = !!step3Ctx?.co_borrower_submitted_at;
        if (cleared) return;
        if (!submittedCo && !PENDING_ADMIN.has(status)) return;
        const interval = setInterval(() => loadPageData(true), 5000);
        return () => clearInterval(interval);
    }, [step3Ctx?.co_borrower_submitted_at, lead?.kyc_status, leadId]);

    // Browsers throttle setInterval in inactive tabs to ~60s, so the 5s poll
    // above can stall while the dealer's tab is backgrounded. Refresh on
    // visibility / focus return so the Next button surfaces immediately when
    // the dealer comes back to the tab after admin has approved.
    useEffect(() => {
        const onVisible = () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
                loadPageData(true);
            }
        };
        const onFocus = () => loadPageData(true);
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', onVisible);
        }
        window.addEventListener('focus', onFocus);
        return () => {
            if (typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', onVisible);
            }
            window.removeEventListener('focus', onFocus);
        };
    }, [leadId]);

    // Detect consent path
    useEffect(() => {
        const digitalStatuses = ['link_sent', 'link_opened', 'esign_in_progress', 'esign_completed'];
        const manualStatuses = ['consent_generated', 'consent_uploaded'];
        if (digitalStatuses.includes(consentStatus)) setConsentPath('digital');
        else if (manualStatuses.includes(consentStatus)) setConsentPath('manual');
    }, [consentStatus]);

    // Auto-save every 2 minutes — write both to leads.kyc_draft_data (resume
    // protection) and to coBorrowers (canonical row read by send-consent /
    // generate-consent-pdf / admin case-review).
    useEffect(() => {
        const interval = setInterval(() => {
            if (!loading && !accessDenied) {
                handleSaveDraft(true);
                persistBorrowerToCoBorrowers();
            }
        }, 120000);
        return () => clearInterval(interval);
    }, [loading, accessDenied, borrowerForm, consentStatus]);

    // Debounced save on borrower form edits. The 2-minute interval above
    // protects long sessions, but a dealer who fills a few fields and then
    // refreshes within seconds would otherwise lose everything (the form is
    // hydrated only from leads.kyc_draft_data.borrowerForm). Save 800ms after
    // the dealer stops typing so the draft survives an immediate reload.
    // Skipped during initial load and when the lead is locked / access denied.
    const isInitialBorrowerLoad = useRef(true);
    useEffect(() => {
        if (loading || accessDenied) return;
        if (isInitialBorrowerLoad.current) {
            isInitialBorrowerLoad.current = false;
            return;
        }
        const t = setTimeout(() => {
            handleSaveDraft(true);
        }, 800);
        return () => clearTimeout(t);
    }, [borrowerForm, loading, accessDenied]);

    // ─── Borrower Form Helpers ─────────────────────────────────────────────

    const updateField = (field: string, value: any) => {
        let fin = value;
        if (['full_name', 'father_or_husband_name'].includes(field)) {
            // Strip digits and other non-name characters; allow letters, spaces, dots, apostrophes, hyphens
            const lettersOnly = String(value ?? '').replace(/[^A-Za-z\s.'-]/g, '');
            fin = lettersOnly.split(' ').map((s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '')).join(' ');
        }
        if (field === 'phone') {
            fin = String(value ?? '').replace(/\D/g, '').slice(0, 10);
        }
        if (field === 'aadhaar_no') {
            fin = String(value ?? '').replace(/\D/g, '').slice(0, 12);
        }
        if (field === 'pan_no') {
            fin = String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
        }
        if (field === 'income') {
            fin = String(value ?? '').replace(/\D/g, '').slice(0, 9);
        }
        setBorrowerForm(prev => {
            const next = { ...prev, [field]: fin };
            if (field === 'is_current_same' && fin) next.current_address = next.permanent_address;
            if (field === 'permanent_address' && next.is_current_same) next.current_address = fin;
            return next;
        });
        // Clear inline error for this field as soon as user starts editing
        setBorrowerErrors(prev => {
            if (!prev[field]) return prev;
            const { [field]: _, ...rest } = prev;
            return rest;
        });
        // Live check: co-borrower phone must differ from primary applicant phone
        if (field === 'phone' && /^\d{10}$/.test(fin)) {
            const primaryPhone = String(lead?.phone || lead?.owner_contact || '').replace(/\D/g, '').slice(-10);
            if (primaryPhone && primaryPhone === fin) {
                setBorrowerErrors(prev => ({
                    ...prev,
                    phone: "Co-borrower phone must differ from customer's mobile number",
                }));
            }
        }
    };

    // ─── Co-borrower Form Validation ───────────────────────────────────────

    const validateBorrowerForm = (): { ok: boolean; errors: Record<string, string> } => {
        const errs: Record<string, string> = {};
        const f = borrowerForm;

        // Full Name — required, min 2 chars (after trim)
        if (!f.full_name.trim()) errs.full_name = 'Full name is required';
        else if (f.full_name.trim().length < 2) errs.full_name = 'Full name must be at least 2 characters';

        // Father / Husband — required
        if (!f.father_or_husband_name.trim()) errs.father_or_husband_name = "Father / Husband name is required";

        // DOB — valid date, age >= 18
        if (!f.dob) errs.dob = 'Date of birth is required';
        else {
            const d = new Date(f.dob);
            if (Number.isNaN(d.getTime())) errs.dob = 'Invalid date';
            else {
                const today = new Date();
                let age = today.getFullYear() - d.getFullYear();
                const m = today.getMonth() - d.getMonth();
                if (m < 0 || (m === 0 && today.getDate() < d.getDate())) age--;
                if (age < 18) errs.dob = 'Co-borrower must be at least 18 years old';
            }
        }

        // Phone — exactly 10 digits, must NOT match primary applicant phone
        if (!f.phone) errs.phone = 'Phone is required';
        else if (!/^\d{10}$/.test(f.phone)) errs.phone = 'Phone must be exactly 10 digits';
        else {
            const primaryPhone = String(lead?.phone || lead?.owner_contact || '').replace(/\D/g, '').slice(-10);
            if (primaryPhone && primaryPhone === f.phone) {
                errs.phone = "Co-borrower phone must differ from customer's mobile number";
            }
        }

        // Permanent Address — required
        if (!f.permanent_address.trim()) errs.permanent_address = 'Permanent address is required';

        // Current Address — required
        if (!f.current_address.trim()) errs.current_address = 'Current address is required';

        // PAN — required, format AAAAA9999A
        if (!f.pan_no.trim()) errs.pan_no = 'PAN is required';
        else if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(f.pan_no.trim())) errs.pan_no = 'PAN format must be AAAAA9999A';

        // Aadhaar — required, 12 digits. ID 119: a saved number comes back
        // masked (XXXX XXXX 1234); that counts as "on file" — the server keeps
        // the stored digits when the mask is saved back.
        if (!f.aadhaar_no) errs.aadhaar_no = 'Aadhaar is required';
        else if (!/^\d{12}$/.test(f.aadhaar_no) && !isMaskedAadhaar(f.aadhaar_no)) errs.aadhaar_no = 'Aadhaar must be exactly 12 digits';

        // Relationship — required, one of allowed enums
        if (!f.relationship) errs.relationship = 'Relationship is required';
        else if (!['spouse', 'parent', 'sibling', 'other'].includes(f.relationship)) errs.relationship = 'Invalid relationship';

        // Monthly Income — required, positive integer (rupees)
        const incomeStr = String(f.income ?? '').trim();
        if (!incomeStr) errs.income = 'Monthly income is required';
        else if (!/^\d+$/.test(incomeStr) || Number(incomeStr) <= 0) errs.income = 'Enter a valid monthly income';

        return { ok: Object.keys(errs).length === 0, errors: errs };
    };

    // ─── Document Stats ────────────────────────────────────────────────────

    const requiredDocs = useMemo(() => {
        const assetModel = String(lead?.asset_model || lead?.asset_category || '').toUpperCase();
        const isVehicle = ['2W', '3W', '4W'].includes(assetModel);
        return FINANCE_DOCUMENTS.map(doc =>
            doc.key === 'rc_copy' ? { ...doc, required: isVehicle } : doc
        );
    }, [lead]);

    const docStats = useMemo(() => {
        const required = requiredDocs.filter(d => d.required);
        const uploaded = required.filter(d => uploadedDocs[d.key]?.file_url);
        const pending = required.filter(d => !uploadedDocs[d.key]?.file_url);
        return { total: required.length, uploadedCount: uploaded.length, pending };
    }, [requiredDocs, uploadedDocs]);

    // ─── Document Upload ───────────────────────────────────────────────────

    const handleDocUpload = async (documentType: string, file: File) => {
        if (!['image/png', 'image/jpeg', 'image/jpg', 'application/pdf'].includes(file.type)) {
            setApiError('Only PNG, JPEG, JPG, and PDF files are allowed');
            return;
        }
        if (file.size > 5 * 1024 * 1024) {
            setApiError('File size must be 5MB or smaller');
            return;
        }

        setUploadedDocs(prev => ({
            ...prev,
            [documentType]: { ...(prev[documentType] || {}), doc_type: documentType, verification_status: 'pending', doc_status: 'uploaded', file_url: prev[documentType]?.file_url || null },
        }));

        try {
            setApiError(null);
            const formData = new FormData();
            formData.append('file', file);
            formData.append('documentType', documentType);
            formData.append('docType', documentType);
            formData.append('docFor', 'borrower');

            const res = await fetch(`/api/kyc/${leadId}/upload-document`, { method: 'POST', body: formData });
            const data = await res.json();

            if (!res.ok || !data?.success) throw new Error(data?.message || data?.error?.message || 'Upload failed');

            const serverDoc = data?.document || data?.data || null;
            setUploadedDocs(prev => ({
                ...prev,
                [documentType]: {
                    ...(prev[documentType] || {}),
                    doc_type: documentType,
                    doc_status: serverDoc?.doc_status || 'uploaded',
                    verification_status: serverDoc?.verification_status || 'uploaded',
                    file_url: serverDoc?.file_url || data?.fileUrl || prev[documentType]?.file_url || null,
                    file_name: serverDoc?.file_name || file.name,
                    file_size: serverDoc?.file_size || file.size,
                    uploaded_at: serverDoc?.uploaded_at || new Date().toISOString(),
                },
            }));
            await loadPageData(true);
        } catch (err: any) {
            setApiError(err?.message || 'Document upload failed');
        }
    };

    // ─── Aadhaar OCR Auto-fill ─────────────────────────────────────────────

    const sanitizeName = (v: any) => {
        const lettersOnly = String(v ?? '').replace(/[^A-Za-z\s.'-]/g, '');
        return lettersOnly.split(' ').map((s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '')).join(' ');
    };

    const handleOCRResult = async (data: any) => {
        if (!data) return;

        // Build the merged form locally so we can both setState AND post the
        // exact same snapshot to the server in one shot. Calling setState then
        // immediately reading borrowerForm from closure is racy — closure has
        // the old value. Snapshotting avoids that.
        const aadhaar = data.aadhaar_number ?? data.aadhaar_no ?? data.aadhaar;
        const updates: any = {};
        if (data.full_name) updates.full_name = sanitizeName(data.full_name);
        if (data.father_or_husband_name) updates.father_or_husband_name = sanitizeName(data.father_or_husband_name);
        if (data.phone) updates.phone = String(data.phone).replace(/\D/g, '').slice(0, 10);
        if (data.dob) updates.dob = data.dob;
        if (data.current_address) updates.current_address = data.current_address;
        if (data.permanent_address) updates.permanent_address = data.permanent_address;
        if (aadhaar) updates.aadhaar_no = String(aadhaar).replace(/\D/g, '').slice(0, 12);

        const next = { ...borrowerForm, ...updates };
        if (next.is_current_same) next.current_address = next.permanent_address;
        setBorrowerForm(next);

        // Persist the OCR-filled values RIGHT AWAY to both:
        //   1. leads.kyc_draft_data.borrowerForm (page reload reads from here)
        //   2. coBorrowers row (consent PDF + send-consent + admin review read here)
        // This prevents a refresh-within-2-min from reverting the form to the
        // last saved (likely empty) state.
        try {
            await Promise.all([
                fetch(`/api/coborrower/${leadId}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(next),
                }),
                fetch(`/api/kyc/${leadId}/save-draft`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ step: 3, data: { borrowerForm: next, documents: uploadedDocs, consentStatus } }),
                }),
            ]);
            setLastSaved(`Auto-saved at ${new Date().toLocaleTimeString()}`);
        } catch {
            // Silent — the next manual save / consent action will retry.
        }
    };

    // ─── Admin-Requested Document Upload ───────────────────────────────────

    const handleRequestedDocUpload = async (requestId: string, file: File) => {
        if (!['image/png', 'image/jpeg', 'image/jpg', 'application/pdf'].includes(file.type)) {
            setApiError('Only PNG, JPEG, JPG, and PDF files are allowed');
            return;
        }
        if (file.size > 5 * 1024 * 1024) {
            setApiError('File size must be 5MB or smaller');
            return;
        }
        setRequestedUploading(prev => ({ ...prev, [requestId]: true }));
        try {
            setApiError(null);
            const formData = new FormData();
            formData.append('file', file);
            formData.append('requestId', requestId);
            const res = await fetch(`/api/kyc/${leadId}/requested-docs`, { method: 'POST', body: formData });
            const json = await res.json();
            if (!res.ok || !json?.success) throw new Error(json?.error?.message || 'Upload failed');
            await loadPageData(true);
        } catch (err: any) {
            setApiError(err?.message || 'Upload failed');
        } finally {
            setRequestedUploading(prev => ({ ...prev, [requestId]: false }));
        }
    };

    // ─── Save Draft ────────────────────────────────────────────────────────

    const handleSaveDraft = async (auto = false) => {
        try {
            setSavingDraft(true);
            const res = await fetch(`/api/kyc/${leadId}/save-draft`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ step: 3, data: { borrowerForm, documents: uploadedDocs, consentStatus } }),
            });
            if (!res.ok) throw new Error('Failed to save draft');
            setLastSaved(`${auto ? 'Auto-saved' : 'Saved'} at ${new Date().toLocaleTimeString()}`);
        } catch (err: any) {
            setApiError(err?.message || 'Failed to save draft');
        } finally {
            setSavingDraft(false);
        }
    };

    // ─── Consent Handlers ──────────────────────────────────────────────────

    // Persist the locally-edited borrower form to the canonical `coBorrowers`
    // row before any downstream consumer reads from it. send-consent /
    // generate-consent-pdf fill the DigiO PDF and SMS recipient from this row,
    // and the admin case-review screen reads it after Submit-for-Verification.
    // Without this call, those endpoints would either 404 or use the stale
    // empty stub admin created when requesting co-borrower KYC.
    const persistBorrowerToCoBorrowers = async (): Promise<boolean> => {
        try {
            const res = await fetch(`/api/coborrower/${leadId}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(borrowerForm),
            });
            const data = await res.json().catch(() => ({}));
            return !!data?.success;
        } catch {
            return false;
        }
    };

    const handleSendConsent = async (channel: 'sms' | 'whatsapp') => {
        try {
            setApiError(null);
            setConsentLoading(true);
            setConsentPath('digital');
            const persisted = await persistBorrowerToCoBorrowers();
            if (!persisted) {
                throw new Error('Could not save co-borrower details. Please try again.');
            }
            const res = await fetch(`/api/kyc/${leadId}/send-consent`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ channel, consent_for: 'borrower' }),
            });
            const data = await res.json();
            if (!res.ok || !data?.success) throw new Error(data?.error?.message || data?.message || 'Failed to send consent');
            setConsentStatus('link_sent');
        } catch (err: any) {
            setApiError(err?.message || 'Failed to send consent');
            setConsentPath('none');
        } finally {
            setConsentLoading(false);
        }
    };

    const handleGenerateConsentPDF = async () => {
        try {
            setApiError(null);
            setConsentLoading(true);
            setConsentPath('manual');
            const persisted = await persistBorrowerToCoBorrowers();
            if (!persisted) {
                throw new Error('Could not save co-borrower details. Please try again.');
            }
            const res = await fetch(`/api/kyc/${leadId}/generate-consent-pdf`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ consent_for: 'borrower' }),
            });
            const data = await res.json();
            if (!res.ok || !data?.success) throw new Error(data?.error?.message || data?.message || 'Failed to generate consent PDF');
            setConsentStatus('consent_generated');
            setConsentPdfUrl(data.pdfUrl || null);
            if (data.pdfUrl) {
                try {
                    const pdfRes = await fetch(data.pdfUrl);
                    const blob = await pdfRes.blob();
                    const blobUrl = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = blobUrl;
                    a.download = `consent_${leadId}.pdf`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    URL.revokeObjectURL(blobUrl);
                } catch {
                    // Fallback: open in new tab if blob download fails
                    window.open(data.pdfUrl, '_blank');
                }
            }
        } catch (err: any) {
            setApiError(err?.message || 'Failed to generate consent PDF');
            setConsentPath('none');
        } finally {
            setConsentLoading(false);
        }
    };

    const handleUploadSignedConsent = async (file: File) => {
        try {
            setApiError(null);
            setConsentLoading(true);
            if (file.type !== 'application/pdf') throw new Error('Only PDF files allowed');
            if (file.size > 10 * 1024 * 1024) throw new Error('Max 10MB');
            const formData = new FormData();
            formData.append('file', file);
            formData.append('consent_for', 'borrower');
            const res = await fetch(`/api/kyc/${leadId}/upload-signed-consent`, { method: 'POST', body: formData });
            const data = await res.json();
            if (!res.ok || !data?.success) throw new Error(data?.error?.message || data?.message || 'Upload failed');
            setConsentStatus('admin_review_pending');
        } catch (err: any) {
            setApiError(err?.message || 'Failed to upload signed consent');
        } finally {
            setConsentLoading(false);
        }
    };

    // ─── Save & Next ───────────────────────────────────────────────────────

    // ─── Submit for Verification (BRD §2.9.3.7) ────────────────────────────
    // Replaces the old "Save & Next" pattern. Sends Step 3 back to admin and
    // sets lead.kyc_status = 'pending_itarang_reverification'. Step 4 stays
    // locked until admin approves.

    const handleSubmitForVerification = async () => {
        try {
            setSubmitting(true);
            setApiError(null);

            // Validate co-borrower form when co-borrower is required
            if (step3Ctx?.requires_co_borrower) {
                const { ok, errors } = validateBorrowerForm();
                if (!ok) {
                    setBorrowerErrors(errors);
                    setApiError('Please fix the highlighted fields in Co-borrower Details before submitting.');
                    return;
                }
                setBorrowerErrors({});
            }

            // Save draft first so the dealer doesn't lose work if submit fails
            await fetch(`/api/kyc/${leadId}/save-draft`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ step: 3, data: { borrowerForm, documents: uploadedDocs, consentStatus } }),
            });

            // Promote the borrower form into the canonical coBorrowers row so
            // the admin case-review screen sees the dealer's actual data
            // (name, phone, addresses, etc.) instead of the empty stub.
            await persistBorrowerToCoBorrowers();

            // Submit. The submit-verification endpoint now also flips
            // lead.kyc_status to 'pending_itarang_reverification' and inserts
            // a high-priority adminVerificationQueue row.
            const res = await fetch(`/api/coborrower/${leadId}/submit-verification`, { method: 'POST' });
            const data = await res.json();

            if (!res.ok || !data.success) {
                if (res.status === 402 && data?.walletGate) setCbWalletGate(data.walletGate);
                setApiError(data?.error?.message || data?.message || 'Submission failed.');
                return;
            }

            // Optimistically stamp the submission timestamp locally so the
            // Verification Action card unmounts immediately. The server
            // also writes coBorrowers.verification_submitted_at; the next
            // loadPageData refresh will replace this with the server value.
            const nowIso = new Date().toISOString();
            setStep3Ctx(prev => prev
                ? { ...prev, co_borrower_submitted_at: prev.co_borrower_submitted_at ?? nowIso, lead_kyc_status: data?.new_kyc_status || prev.lead_kyc_status }
                : prev,
            );
            toast.success('Sent for verification. We\'ll tell you when Admin has reviewed it.');
            await loadPageData(true);
        } catch (err: any) {
            setApiError(err?.message || 'Failed to submit for verification');
        } finally {
            setSubmitting(false);
        }
    };

    // ─── Render ────────────────────────────────────────────────────────────

    if (loading) return <FullPageLoader />;

    if (accessDenied) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-[#F8F9FB]">
                <div className="text-center max-w-md">
                    <Shield className="w-14 h-14 text-red-400 mx-auto mb-4" />
                    <h2 className="text-2xl font-bold text-gray-900">Access Denied</h2>
                    <p className="mt-2 text-sm text-gray-500">
                        {apiError || 'Step 3 is only available for hot leads with non-cash payment method.'}
                    </p>
                    <button onClick={() => router.push('/dealer-portal/leads/new')} className="mt-6 px-6 py-3 bg-[#0047AB] text-white rounded-xl font-bold">Back to Lead Creation</button>
                </div>
            </div>
        );
    }

    // BRD §2.9.3 — Step 3 was previously conditional on admin requesting co-borrower
    // KYC or additional docs. Team lead requirement: render Step 3 unconditionally so
    // it's reachable from the Step 2 progress arrow regardless of admin request state.

    // ─── Gating & Stepper ───────────────────────────────────────────────────
    const isConsentVerified = ['verified', 'admin_verified', 'manual_verified'].includes((consentStatus || '').toLowerCase());
    // Other/Self Finance (Kartik review 10 Dec 2026): Step 3 is only the optional
    // co-borrower; the dealer stays in the wizard — Step 4 plan, Step 5 dispatch.
    const isOtherFinanceLead = String(lead?.payment_method ?? '').toLowerCase() === 'other_finance';
    const allDocsUploaded = requiredDocs.filter(d => d.required).every(d => !!uploadedDocs[d.key]?.file_url);

    // Admin-requested documents (Other Documentation section)
    const showOtherDocs =
        ['awaiting_additional_docs', 'awaiting_both', 'pending_itarang_reverification'].includes(lead?.kyc_status || '')
        || requestedDocs.length > 0;
    const requiredRequestedDocs = requestedDocs.filter(d => d.is_required);
    const requestedDocsAllCount = requestedDocs.length;
    const requestedDocsUploadedCount = requestedDocs.filter(d => !!d.file_url && d.upload_status !== 'rejected').length;
    const requestedDocsVerifiedCount = requestedDocs.filter(d => d.upload_status === 'verified').length;
    const requestedDocsRejectedCount = requestedDocs.filter(d => d.upload_status === 'rejected').length;
    const allRequiredRequestedUploaded = requiredRequestedDocs.every(d => !!d.file_url && d.upload_status !== 'rejected');
    const pendingRequiredRequestedCount = requiredRequestedDocs.filter(d => !d.file_url || d.upload_status === 'rejected').length;

    // Submit gating: coupon was already validated at Step 2 — Step 3 only
    // checks that the dealer has finished the co-borrower / supporting-doc
    // work the admin requested.
    //   Supporting docs only      → all required supporting docs uploaded
    //   Co-borrower KYC only      → form valid + 11 docs + consent
    //   Both                      → both of the above
    const pendingRequirements: string[] = [];
    // alreadySubmitted is keyed off coBorrowers.verification_submitted_at
    // (a monotonic, set-once timestamp) instead of lead.kyc_status, because
    // admin's case-review flow advances the lead through step_3_cleared /
    // kyc_approved / kyc_rejected, which would otherwise let the Submit
    // button reappear after the dealer has already submitted.
    const alreadySubmitted = !!step3Ctx?.co_borrower_submitted_at;

    if (step3Ctx?.requires_co_borrower) {
        if (!isConsentVerified) pendingRequirements.push('co-borrower consent verification');
        if (!allDocsUploaded) pendingRequirements.push(`${docStats.pending.length} pending co-borrower document${docStats.pending.length === 1 ? '' : 's'}`);
    }
    if (step3Ctx?.requires_supporting_docs && requestedDocs.length > 0 && !allRequiredRequestedUploaded) {
        pendingRequirements.push(`${pendingRequiredRequestedCount} admin-requested document${pendingRequiredRequestedCount === 1 ? '' : 's'}`);
    }

    const cbWalletBlocked = !!cbWalletGate?.applies && !cbWalletGate.ok;
    const canSubmit = (() => {
        if (alreadySubmitted) return false;
        if (cbWalletBlocked) return false;
        if (!step3Ctx) return false;
        const supportingOk = !step3Ctx.requires_supporting_docs || requestedDocs.length === 0 || allRequiredRequestedUploaded;
        const coBorrowerOk = !step3Ctx.requires_co_borrower || (isConsentVerified && allDocsUploaded);
        return supportingOk && coBorrowerOk;
    })();

    // Admin has finished verifying Step 3. Lead is unlocked for Step 4
    // (Product Selection). Show the Next button so the dealer can advance.
    // Also unlock when the admin's metadata.final_decision is 'approved' —
    // the admin "Already APPROVED" badge reads that field, so honouring it
    // keeps the dealer in sync even if leads.kyc_status hasn't propagated yet.
    const step3Cleared =
        ['step_3_cleared', 'kyc_approved'].includes(lead?.kyc_status || '') ||
        (lead as any)?.final_decision === 'approved';
    const stepRoutes: Record<number, string> = {
        1: '/dealer-portal/leads/new',
        2: `/dealer-portal/leads/${leadId}/kyc`,
        3: `/dealer-portal/leads/${leadId}/borrower-consent`,
        4: `/dealer-portal/leads/${leadId}/product-selection`,
        5: `/dealer-portal/leads/${leadId}/step-5`,
    };
    // The progress-bar dots for Steps 4 and 5 stay locked until admin
    // approves Step 3. The right chevron is intentionally exempt — it stays
    // navigable as the dealer's manual escape hatch — so the lock applies
    // only to dot clicks via jumpToStep. Each downstream step also has its
    // own server-side access gate.
    const lockedSteps = step3Cleared || isOtherFinanceLead ? [] : [4, 5];
    const jumpToStep = (target: number) => {
        if (target === 3) return;
        if (lockedSteps.includes(target)) return;
        const route = stepRoutes[target];
        if (route) router.push(route);
    };
    const navigateToStep = (target: number) => {
        if (target === 3) return;
        const route = stepRoutes[target];
        if (route) router.push(route);
    };

    return (
        // -mx-6 cancels the dashboard layout's mobile p-6 so cards run edge-to-edge
        // on phones; reverts at sm+ (desktop/tablet unchanged).
        <div className="min-h-screen bg-[#F8F9FB] -mx-6 sm:mx-0">
            {/* OCR Modal — same Aadhaar autofill used on Step 1 */}
            <OCRModal open={showOCR} onClose={() => setShowOCR(false)} onResult={handleOCRResult} />

            {/* Preview Customer Profile (BRD §2.9.3 bottom-bar action) */}
            <PreviewProfileModal
                open={showPreview}
                onClose={() => setShowPreview(false)}
                lead={lead}
                borrowerForm={borrowerForm}
                includeCoBorrower={!!step3Ctx?.requires_co_borrower}
            />

            <div className="max-w-[1200px] mx-auto px-0 sm:px-6 py-8 pb-40">
                {/* Header */}
                <ProgressHeader
                    title="Other Documents & Co-Borrower KYC"
                    subtitle={`Lead ID: ${leadId}${lead?.full_name ? ` — ${lead.full_name}` : ''}`}
                    step={3}
                    onBack={() => router.push('/dealer-portal/leads/new')}
                    onPrev={() => jumpToStep(2)}
                    onNext={() => navigateToStep(4)}
                    onStepClick={jumpToStep}
                    lockedSteps={lockedSteps}
                    rightAction={
                        <div className="flex items-center gap-3">
                            <button
                                onClick={() => setShowOCR(true)}
                                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white border border-gray-200 hover:border-[#1D4ED8] hover:text-[#1D4ED8] text-sm font-bold text-gray-800 shadow-sm transition-all"
                            >
                                <Scan className="w-4 h-4" /> Auto-fill from ID
                            </button>
                            <button onClick={async () => {
                                try { await fetch(`/api/kyc/${leadId}/consent/sync?consent_for=borrower`, { method: 'POST', cache: 'no-store' }); } catch {}
                                loadPageData(true);
                            }} className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white border border-gray-200 hover:bg-gray-50 text-sm font-semibold">
                                <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
                            </button>
                        </div>
                    }
                />

                <ErrorBanner message={apiError} onDismiss={() => setApiError(null)} />

                {/* ID 183 (23 Oct): "being worked by" — and the house login's dealer-wins check on Step 3 saves. */}
                <LeadWorkNote leadId={leadId} />

                {/* ─── Admin Request Banner (BRD §2.9.3) ────────────────── */}
                {step3Ctx && (
                    <>
                        {step3Ctx.is_replacement ? (
                            <div className="mb-6 flex items-start gap-3 px-4 py-4 rounded-xl bg-red-50 border-2 border-red-200">
                                <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
                                <div className="flex-1 text-sm">
                                    <p className="font-bold text-red-800">
                                        Previous co-borrower rejected (attempt #{step3Ctx.latest_co_borrower_request?.attempt_number ?? 2})
                                    </p>
                                    {step3Ctx.latest_co_borrower_request?.reason && (
                                        <p className="text-red-700 mt-0.5">
                                            <span className="font-semibold">Reason: </span>
                                            <span className="italic">{step3Ctx.latest_co_borrower_request.reason}</span>
                                        </p>
                                    )}
                                    <p className="text-red-600 mt-1 text-xs">Please submit a new co-borrower below.</p>
                                </div>
                            </div>
                        ) : (step3Ctx.requires_supporting_docs || step3Ctx.requires_co_borrower || (step3Ctx.co_borrower_extra_docs?.total ?? 0) > 0) ? (
                            <div className="mb-6 flex items-start gap-3 px-4 py-4 rounded-xl bg-blue-50 border border-blue-200">
                                <FileText className="w-5 h-5 text-blue-600 flex-shrink-0 mt-0.5" />
                                <div className="flex-1 text-sm">
                                    <p className="font-bold text-blue-900">Admin has requested:</p>
                                    <ul className="mt-1.5 space-y-1 text-blue-800">
                                        {step3Ctx.requires_supporting_docs && (
                                            <li className="flex items-center gap-2">
                                                <span className="w-1.5 h-1.5 rounded-full bg-blue-600 flex-shrink-0" />
                                                Supporting Documents ({step3Ctx.supporting_docs_summary.total} item{step3Ctx.supporting_docs_summary.total === 1 ? '' : 's'})
                                            </li>
                                        )}
                                        {step3Ctx.requires_co_borrower && (
                                            <li className="flex items-start gap-2">
                                                <span className="w-1.5 h-1.5 rounded-full bg-blue-600 flex-shrink-0 mt-1.5" />
                                                <span className="flex-1 min-w-0">
                                                    <span className="block">Co-Borrower KYC</span>
                                                    {step3Ctx.latest_co_borrower_request?.reason && (
                                                        <span className="block italic text-blue-700 mt-0.5">{step3Ctx.latest_co_borrower_request.reason}</span>
                                                    )}
                                                </span>
                                            </li>
                                        )}
                                        {(step3Ctx.co_borrower_extra_docs?.total ?? 0) > 0 && (
                                            <li className="flex items-center gap-2">
                                                <span className="w-1.5 h-1.5 rounded-full bg-blue-600 flex-shrink-0" />
                                                Co-Borrower Documents ({step3Ctx.co_borrower_extra_docs!.total} item{step3Ctx.co_borrower_extra_docs!.total === 1 ? '' : 's'})
                                            </li>
                                        )}
                                    </ul>
                                    {step3Ctx.latest_co_borrower_request?.created_at && (
                                        <p className="text-xs text-blue-600 mt-2">
                                            Requested on {new Date(step3Ctx.latest_co_borrower_request.created_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
                                        </p>
                                    )}
                                </div>
                            </div>
                        ) : null}

                        {step3Ctx.lead_kyc_status === 'pending_itarang_reverification' && (
                            <div className="mb-6 flex items-start gap-3 px-4 py-4 rounded-xl bg-emerald-50 border border-emerald-200">
                                <Clock className="w-5 h-5 text-emerald-600 flex-shrink-0 mt-0.5" />
                                <div className="flex-1 text-sm">
                                    <p className="font-bold text-emerald-800">Submitted — awaiting admin review</p>
                                    <p className="text-emerald-700 mt-0.5 text-xs">
                                        Step 3 sent to iTarang admin. We&apos;ll tell you when they finish the review.
                                    </p>
                                </div>
                            </div>
                        )}
                    </>
                )}

                <main className="grid grid-cols-1 gap-4 sm:gap-6">
                    {isOtherFinanceLead && (
                        <div className="rounded-2xl border border-[#0047AB]/20 bg-gradient-to-r from-[#0047AB]/5 to-[#1D4ED8]/10 p-4 sm:p-5">
                            <p className="text-sm font-semibold text-[#0047AB]">Other/Self Finance — optional co-borrower</p>
                            <p className="mt-1 text-sm text-gray-600">
                                Add the co-borrower&apos;s details and documents below. When you are done — or if no co-borrower is needed — press <b>Next: Plan</b> to make the customer&apos;s plan at Step 4.
                            </p>
                        </div>
                    )}
                    {/* ─── Section B — Co-Borrower KYC (BRD §2.9.3.5) ──────
                        Visible only when admin requested co-borrower KYC. */}
                    {step3Ctx?.requires_co_borrower && (<>
                    {/* ─── Co-borrower Details (Editable) ───────────────── */}
                    <SectionCard title="Co-borrower Details">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-12 gap-y-4 sm:gap-y-6">
                            <InputField label="Full Name" value={borrowerForm.full_name} onChange={v => updateField('full_name', v)} placeholder="John Doe" required error={borrowerErrors.full_name} />
                            <InputField label="Father / Husband Name" value={borrowerForm.father_or_husband_name} onChange={v => updateField('father_or_husband_name', v)} placeholder="Richard Doe" required error={borrowerErrors.father_or_husband_name} />
                            <div className="space-y-1.5 sm:space-y-2">
                                <label className="text-sm font-bold text-gray-900 px-1">Date of Birth <span className="text-red-500">*</span></label>
                                <DatePicker value={borrowerForm.dob ?? ''} onChange={v => updateField('dob', v)} minAge={18} error={!!borrowerErrors.dob} />
                                {borrowerErrors.dob && <p className="text-[10px] text-red-500 font-bold px-1">{borrowerErrors.dob}</p>}
                            </div>
                            <InputField label="Phone" value={borrowerForm.phone} onChange={v => updateField('phone', v)} placeholder="9876543210" required inputMode="numeric" maxLength={10} error={borrowerErrors.phone} />
                            <InputField label="Email" value={borrowerForm.email} onChange={v => updateField('email', v)} placeholder="john@email.com" />
                            <InputField label="PAN Number" value={borrowerForm.pan_no} onChange={v => updateField('pan_no', v)} placeholder="ABCDE1234F" required maxLength={10} error={borrowerErrors.pan_no} />
                            <InputField label="Aadhaar Number" value={borrowerForm.aadhaar_no} onChange={v => updateField('aadhaar_no', v)} placeholder="123456789012" required inputMode="numeric" maxLength={12} error={borrowerErrors.aadhaar_no} />
                            <SelectField
                                label="Relationship to Applicant"
                                value={borrowerForm.relationship}
                                onChange={v => updateField('relationship', v)}
                                options={[
                                    { value: 'spouse', label: 'Spouse' },
                                    { value: 'parent', label: 'Parent' },
                                    { value: 'sibling', label: 'Sibling' },
                                    { value: 'other', label: 'Other' },
                                ]}
                                placeholder="Select relationship"
                                required
                                error={borrowerErrors.relationship}
                            />
                            <InputField label="Marital Status" value={borrowerForm.marital_status} onChange={v => updateField('marital_status', v)} placeholder="Single / Married" />
                            <InputField label="Monthly Income (₹)" value={borrowerForm.income} onChange={v => updateField('income', v)} placeholder="50000" required inputMode="numeric" maxLength={9} error={borrowerErrors.income} />
                            <div className="md:col-span-2">
                                <InputField label="Permanent Address" value={borrowerForm.permanent_address} onChange={v => updateField('permanent_address', v)} placeholder="Full permanent address" required error={borrowerErrors.permanent_address} />
                            </div>
                            <div className="md:col-span-2 space-y-2">
                                <div className="flex items-center justify-between">
                                    <label className="text-sm font-bold text-gray-900 px-1">
                                        Current Address <span className="text-red-500">*</span>
                                    </label>
                                    <label className="flex items-center gap-2 cursor-pointer text-xs font-medium text-gray-600">
                                        <input type="checkbox" checked={borrowerForm.is_current_same} onChange={e => updateField('is_current_same', e.target.checked)} className="w-4 h-4 rounded border-gray-300 text-[#0047AB]" />
                                        Same as permanent
                                    </label>
                                </div>
                                <input
                                    value={borrowerForm.current_address}
                                    disabled={borrowerForm.is_current_same}
                                    onChange={e => updateField('current_address', e.target.value)}
                                    className={`w-full h-11 px-4 bg-white border-2 rounded-xl outline-none text-sm transition-all ${
                                        borrowerForm.is_current_same ? 'bg-gray-50 border-gray-100 text-gray-400' :
                                        borrowerErrors.current_address ? 'border-red-400' :
                                        'border-[#EBEBEB] focus:border-[#1D4ED8]'
                                    }`}
                                    placeholder="Current address"
                                />
                                {borrowerErrors.current_address && (
                                    <p className="text-xs text-red-500 px-1">{borrowerErrors.current_address}</p>
                                )}
                            </div>
                        </div>
                    </SectionCard>

                    {/* ─── Co-borrower Consent ────────────────────────────── */}
                    <SectionCard title="Co-borrower Consent" action={
                        <ConsentStatusBadge status={consentStatus} />
                    }>
                        <div className="mb-4 flex items-center gap-2 text-sm">
                            <Phone className="w-4 h-4 text-gray-500" />
                            <span className="text-gray-500">Consent link will be sent to:</span>
                            <span className="font-bold text-gray-900">{borrowerForm.phone || '—'}</span>
                        </div>
                        {isFinalConsentStatus(consentStatus) ? (
                            <div className="flex items-center gap-3 p-4 bg-emerald-50 border border-emerald-200 rounded-xl">
                                <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0" />
                                <div>
                                    <p className="text-sm font-bold text-emerald-800">Consent Verified</p>
                                    <p className="text-xs text-emerald-600 mt-0.5">Admin has verified the co-borrower consent. You can proceed to the next step.</p>
                                </div>
                            </div>
                        ) : consentStatus === 'admin_review_pending' ? (
                            <div className="flex items-center gap-3 p-4 bg-amber-50 border border-amber-200 rounded-xl">
                                <Clock className="w-5 h-5 text-amber-600 flex-shrink-0" />
                                <div>
                                    <p className="text-sm font-bold text-amber-800">Awaiting Admin Verification</p>
                                    <p className="text-xs text-amber-600 mt-0.5">Signed consent has been uploaded and is pending admin review. You will be notified once verified.</p>
                                </div>
                            </div>
                        ) : consentStatus === 'esign_failed' ? (
                            <div className="space-y-4">
                                <div className="flex items-center gap-3 p-4 bg-red-50 border border-red-200 rounded-xl">
                                    <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0" />
                                    <div>
                                        <p className="text-sm font-bold text-red-800">Aadhaar eSign Failed</p>
                                        <p className="text-xs text-red-600 mt-0.5">Co-borrower eSign was unsuccessful. You can resend the consent link or switch to manual consent.</p>
                                    </div>
                                </div>
                                <div className="flex gap-3 items-start">
                                    <div className="flex flex-col">
                                        <button
                                            onClick={() => handleSendConsent('whatsapp')}
                                            disabled={true}
                                            className="px-5 py-2.5 bg-[#25D366] text-white rounded-xl text-sm font-bold flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                                        >
                                            <Send className="w-4 h-4" /> Resend via WhatsApp
                                        </button>
                                        <span className="text-[10px] text-gray-500 font-medium text-center mt-1">Coming Soon</span>
                                    </div>
                                    <button onClick={handleGenerateConsentPDF} disabled={consentLoading}
                                        className="px-5 py-2.5 bg-white border-2 border-gray-200 rounded-xl text-sm font-bold text-gray-700 hover:bg-gray-50 transition-all disabled:opacity-50 flex items-center gap-2">
                                        <FileText className="w-4 h-4" /> Switch to Manual
                                    </button>
                                </div>
                            </div>
                        ) : consentStatus === 'esign_blocked' ? (
                            <div className="space-y-4">
                                <div className="flex items-center gap-3 p-4 bg-red-50 border border-red-200 rounded-xl">
                                    <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0" />
                                    <div>
                                        <p className="text-sm font-bold text-red-800">Digital Consent Blocked</p>
                                        <p className="text-xs text-red-600 mt-0.5">Maximum eSign attempts (3) reached. Please use manual consent.</p>
                                    </div>
                                </div>
                                <button onClick={handleGenerateConsentPDF} disabled={consentLoading}
                                    className="px-5 py-2.5 bg-teal-600 text-white rounded-xl text-sm font-bold hover:bg-teal-700 transition-all disabled:opacity-50 flex items-center gap-2">
                                    {consentLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />} Generate Manual Consent PDF
                                </button>
                            </div>
                        ) : consentStatus === 'expired' ? (
                            <div className="space-y-4">
                                <div className="flex items-center gap-3 p-4 bg-amber-50 border border-amber-200 rounded-xl">
                                    <Clock className="w-5 h-5 text-amber-600 flex-shrink-0" />
                                    <div>
                                        <p className="text-sm font-bold text-amber-800">Consent Link Expired</p>
                                        <p className="text-xs text-amber-600 mt-0.5">The consent link has expired (24 hours). Please resend.</p>
                                    </div>
                                </div>
                                <div className="flex gap-3 items-start">
                                    <div className="flex flex-col">
                                        <button
                                            onClick={() => handleSendConsent('whatsapp')}
                                            disabled={true}
                                            className="px-5 py-2.5 bg-[#25D366] text-white rounded-xl text-sm font-bold flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                                        >
                                            <Send className="w-4 h-4" /> Resend via WhatsApp
                                        </button>
                                        <span className="text-[10px] text-gray-500 font-medium text-center mt-1">Coming Soon</span>
                                    </div>
                                    <button onClick={() => handleSendConsent('sms')} disabled={consentLoading}
                                        className="px-5 py-2.5 bg-[#0047AB] text-white rounded-xl text-sm font-bold hover:bg-[#003580] transition-all disabled:opacity-50 flex items-center gap-2">
                                        {consentLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Resend via SMS
                                    </button>
                                </div>
                            </div>
                        ) : consentStatus === 'esign_completed' ? (
                            <div className="space-y-3">
                                <div className="flex items-center gap-3 p-4 bg-emerald-50 border border-emerald-200 rounded-xl">
                                    <div className="w-10 h-10 rounded-full bg-emerald-100 flex items-center justify-center flex-shrink-0">
                                        <CheckCircle2 className="w-6 h-6 text-emerald-600" />
                                    </div>
                                    <div className="flex-1">
                                        <p className="text-sm font-bold text-emerald-800">Co-borrower Signed Successfully</p>
                                        <p className="text-xs text-emerald-600 mt-0.5">The co-borrower has completed Aadhaar eSign. Consent is now pending admin verification.</p>
                                        {consentRecord?.signed_at && (
                                            <p className="text-xs text-emerald-500 mt-1">
                                                Signed at: {new Date(consentRecord.signed_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
                                                {consentRecord.signer_aadhaar_masked && ` · Aadhaar: ${consentRecord.signer_aadhaar_masked}`}
                                            </p>
                                        )}
                                    </div>
                                    <div className="flex-shrink-0">
                                        <span className="inline-flex items-center gap-1 px-3 py-1.5 bg-emerald-600 text-white rounded-lg text-xs font-bold">
                                            <CheckCircle2 className="w-3.5 h-3.5" /> Signed
                                        </span>
                                    </div>
                                </div>
                                {consentRecord?.signed_consent_url && (
                                    <a href={consentRecord.signed_consent_url} onClick={(e) => onFreshFileClick(e, consentRecord.signed_consent_url)} target="_blank" rel="noopener noreferrer"
                                        className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-emerald-200 rounded-lg text-xs font-bold text-emerald-700 hover:bg-emerald-50 transition-all">
                                        <Download className="w-3.5 h-3.5" /> Download Signed Consent PDF
                                    </a>
                                )}
                            </div>
                        ) : consentStatus === 'esign_in_progress' ? (
                            <div className="flex items-center gap-3 p-4 bg-blue-50 border border-blue-200 rounded-xl">
                                <div className="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center flex-shrink-0">
                                    <Loader2 className="w-6 h-6 text-blue-600 animate-spin" />
                                </div>
                                <div className="flex-1">
                                    <p className="text-sm font-bold text-blue-800">Co-borrower is Signing...</p>
                                    <p className="text-xs text-blue-600 mt-0.5">Co-borrower has opened the consent link and is completing the Aadhaar eSign process. This page will update automatically.</p>
                                </div>
                            </div>
                        ) : consentStatus === 'admin_rejected' ? (
                            <div className="space-y-4">
                                <div className="flex items-center gap-3 p-4 bg-red-50 border border-red-200 rounded-xl">
                                    <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0" />
                                    <div>
                                        <p className="text-sm font-bold text-red-800">Consent Rejected by Admin</p>
                                        {consentRecord?.rejection_reason && (
                                            <p className="text-xs text-red-700 mt-1 font-medium">Reason: {consentRecord.rejection_reason}</p>
                                        )}
                                        <p className="text-xs text-red-600 mt-0.5">Please re-generate and re-upload the consent form, or resend digital consent.</p>
                                    </div>
                                </div>
                                <div className="flex gap-3 items-start">
                                    <div className="flex flex-col">
                                        <button
                                            onClick={() => handleSendConsent('whatsapp')}
                                            disabled={true}
                                            className="px-5 py-2.5 bg-[#25D366] text-white rounded-xl text-sm font-bold flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                                        >
                                            <Send className="w-4 h-4" /> Resend Digital
                                        </button>
                                        <span className="text-[10px] text-gray-500 font-medium text-center mt-1">Coming Soon</span>
                                    </div>
                                    <button onClick={handleGenerateConsentPDF} disabled={consentLoading}
                                        className="px-5 py-2.5 bg-[#0047AB] text-white rounded-xl text-sm font-bold hover:bg-[#003580] transition-all disabled:opacity-50 flex items-center gap-2">
                                        {consentLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                                        Re-generate Manual PDF
                                    </button>
                                </div>
                            </div>
                        ) : (
                            /* ── Choose Consent Path: Digital (OTP via SMS / call) + Manual ── */
                            <div className="space-y-4">
                                <p className="text-sm text-gray-500">Choose one method to obtain co-borrower consent.</p>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    {/* Digital Consent Card — OTP via SMS (call fallback) */}
                                    <div className="relative p-5 rounded-2xl border-2 border-gray-200 bg-white">
                                        <div className="flex items-start gap-3 mb-3">
                                            <div className="w-10 h-10 rounded-xl bg-blue-100 flex items-center justify-center flex-shrink-0">
                                                <Phone className="w-5 h-5 text-[#0047AB]" />
                                            </div>
                                            <div>
                                                <h4 className="text-sm font-bold text-gray-900">Digital Consent (OTP)</h4>
                                                <p className="text-xs text-gray-500 mt-0.5">Verify the co-borrower with a 6-digit OTP delivered by SMS (or an automated call).</p>
                                            </div>
                                        </div>
                                        <ConsentOtpCard
                                            leadId={leadId}
                                            consentFor="borrower"
                                            phone={borrowerForm?.phone || undefined}
                                            beforeSend={persistBorrowerToCoBorrowers}
                                            onVerified={() => { setConsentStatus('verified'); loadPageData(true); }}
                                        />
                                    </div>

                                    {/* Manual Consent Card */}
                                    <div className={`relative p-5 rounded-2xl border-2 transition-all ${
                                        consentPath === 'manual'
                                            ? 'border-[#0047AB] bg-blue-50/50 shadow-md'
                                            : consentPath === 'digital'
                                                ? 'border-gray-100 bg-gray-50 opacity-50 pointer-events-none'
                                                : 'border-gray-200 bg-white hover:border-[#0047AB] hover:shadow-md cursor-pointer'
                                    }`}>
                                        <div className="flex items-start gap-3 mb-3">
                                            <div className="w-10 h-10 rounded-xl bg-teal-100 flex items-center justify-center flex-shrink-0">
                                                <FileText className="w-5 h-5 text-teal-700" />
                                            </div>
                                            <div>
                                                <h4 className="text-sm font-bold text-gray-900">Manual Consent (Signed PDF)</h4>
                                                <p className="text-xs text-gray-500 mt-0.5">Generate PDF, print, get co-borrower signature, scan and upload.</p>
                                            </div>
                                        </div>
                                        {consentPath !== 'digital' && (
                                            <div className="space-y-2">
                                                <button onClick={handleGenerateConsentPDF}
                                                    disabled={consentLoading || consentStatus === 'consent_generated' || consentStatus === 'consent_uploaded'}
                                                    className="w-full px-3 py-2 bg-teal-600 text-white rounded-lg text-xs font-bold hover:bg-teal-700 transition-all disabled:opacity-50 flex items-center justify-center gap-1.5">
                                                    {consentLoading && consentPath === 'manual' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
                                                    {consentStatus === 'consent_generated' ? 'PDF Generated' : 'Generate Consent PDF'}
                                                </button>

                                                {(consentStatus === 'consent_generated' || consentStatus === 'consent_uploaded' || consentPdfUrl) && (
                                                    <>
                                                        {consentPdfUrl && (
                                                            <a href={consentPdfUrl} onClick={(e) => onFreshFileClick(e, consentPdfUrl)} target="_blank" rel="noopener noreferrer"
                                                                className="w-full px-3 py-2 bg-white border border-teal-300 text-teal-700 rounded-lg text-xs font-bold hover:bg-teal-50 transition-all flex items-center justify-center gap-1.5">
                                                                <Eye className="w-3 h-3" /> View / Download Consent PDF
                                                            </a>
                                                        )}
                                                        <div className="p-2.5 bg-green-50 border border-green-200 rounded-lg">
                                                            <p className="text-xs text-green-700 font-medium"><CheckCircle2 className="w-3 h-3 inline mr-1" />Print the PDF, get the co-borrower's signature, scan it, then upload below.</p>
                                                        </div>
                                                        <label className="w-full px-3 py-2 bg-[#0047AB] text-white rounded-lg text-xs font-bold hover:bg-[#003580] transition-all cursor-pointer flex items-center justify-center gap-1.5">
                                                            <Upload className="w-3 h-3" /> Upload Signed Consent PDF
                                                            <input type="file" className="hidden" accept="application/pdf"
                                                                onChange={e => e.target.files?.[0] && handleUploadSignedConsent(e.target.files[0])} />
                                                        </label>
                                                    </>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        )}
                    </SectionCard>

                    {/* ─── Co-borrower Documents ─────────────────────────── */}
                    <SectionCard title="Co-borrower Documents" action={
                        <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-gray-500">Uploaded:</span>
                            <span className={`text-sm font-black ${docStats.uploadedCount === docStats.total ? 'text-emerald-600' : 'text-[#0047AB]'}`}>
                                {docStats.uploadedCount}/{docStats.total}
                            </span>
                            {docStats.uploadedCount === docStats.total && <CheckCircle2 className="w-4 h-4 text-emerald-500" />}
                        </div>
                    }>
                        {/* Progress Bar */}
                        <div className="mb-5">
                            <div className="h-2 w-full bg-gray-100 rounded-full overflow-hidden">
                                <div
                                    className={`h-full rounded-full transition-all duration-500 ${
                                        docStats.uploadedCount === docStats.total ? 'bg-emerald-500' : 'bg-[#0047AB]'
                                    }`}
                                    style={{ width: `${docStats.total > 0 ? (docStats.uploadedCount / docStats.total) * 100 : 0}%` }}
                                />
                            </div>
                            {docStats.pending.length > 0 && (
                                <p className="text-xs text-red-500 font-medium mt-2">
                                    Missing: {docStats.pending.map(d => d.label).join(', ')}
                                </p>
                            )}
                        </div>

                        {/* Document Cards Grid */}
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                            {requiredDocs.map(doc => (
                                <DocumentCard
                                    key={doc.key}
                                    label={doc.label}
                                    required={doc.required}
                                    uploaded={!!uploadedDocs[doc.key]?.file_url}
                                    status={uploadedDocs[doc.key]?.doc_status || uploadedDocs[doc.key]?.verification_status}
                                    failedReason={uploadedDocs[doc.key]?.rejection_reason || uploadedDocs[doc.key]?.failed_reason}
                                    onUpload={file => handleDocUpload(doc.key, file)}
                                    fileUrl={uploadedDocs[doc.key]?.file_viewable === false ? null : uploadedDocs[doc.key]?.file_url}
                                />
                            ))}
                        </div>
                    </SectionCard>

                    {/* ─── Co-borrower reference contacts (E-407, optional) */}
                    <ReferenceContactsCard leadId={leadId} docFor="borrower" />

                    {/* ─── Verification Action ─────────────────────────
                        Sits between the dealer's co-borrower uploads and the
                        admin-side verification status table. Coupon was already
                        validated at Step 2 — Step 3 only needs the dealer to
                        click Submit once consent + docs are done. */}
                    {!alreadySubmitted && (
                        <SectionCard title="Verification Action" action={
                            alreadySubmitted ? (
                                <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-100 text-emerald-700 rounded-full text-xs font-bold"><CheckCircle2 className="w-3 h-3" />Submitted</span>
                            ) : canSubmit ? (
                                <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-blue-100 text-blue-700 rounded-full text-xs font-bold"><Shield className="w-3 h-3" />Ready to Submit</span>
                            ) : (
                                <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-gray-100 text-gray-600 rounded-full text-xs font-bold">Pending</span>
                            )
                        }>
                            <div className="space-y-4">
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                                    <div className="flex items-center justify-between px-4 py-3 bg-gray-50 rounded-xl">
                                        <span className="font-bold text-gray-700">Co-borrower consent</span>
                                        <ConsentStatusBadge status={consentStatus} />
                                    </div>
                                    <div className="flex items-center justify-between px-4 py-3 bg-gray-50 rounded-xl">
                                        <span className="font-bold text-gray-700">Documents uploaded</span>
                                        <span className={`font-black ${allDocsUploaded ? 'text-emerald-600' : 'text-[#0047AB]'}`}>
                                            {requiredDocs.filter(d => d.required && !!uploadedDocs[d.key]?.file_url).length}/{requiredDocs.filter(d => d.required).length}
                                        </span>
                                    </div>
                                </div>

                                {/* 9 Dec 2026 — Other/Self Finance: the wallet pays for the co-borrower's document verification. */}
                                {cbWalletGate?.applies && (
                                    <div className={`flex flex-col gap-2 rounded-xl border px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between ${cbWalletGate.ok ? 'border-blue-200 bg-blue-50 text-blue-900' : 'border-amber-300 bg-amber-50 text-amber-900'}`}>
                                        <span className="flex items-start gap-2"><Wallet className="mt-0.5 h-4 w-4 flex-shrink-0" /><span>{cbWalletGate.message}</span></span>
                                        {!cbWalletGate.ok && (
                                            <span className="flex flex-shrink-0 gap-2">
                                                <a href={cbWalletGate.rechargeUrl} className="inline-flex items-center rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-700">Recharge wallet</a>
                                                <button type="button" onClick={() => void loadCbWalletGate()} className="inline-flex items-center rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-bold text-amber-800 hover:bg-amber-100">Check balance again</button>
                                            </span>
                                        )}
                                    </div>
                                )}

                                <div className="flex flex-wrap items-center justify-between gap-3">
                                    <p className="text-xs text-gray-500 flex-1 min-w-[240px]">
                                        This sends the co-borrower KYC to iTarang admin for review.
                                    </p>
                                    <PrimaryButton onClick={handleSubmitForVerification} loading={submitting} disabled={submitting || !canSubmit}>
                                        {alreadySubmitted ? 'Submitted' : 'Submit for Verification'}
                                    </PrimaryButton>
                                </div>

                                {!canSubmit && pendingRequirements.length > 0 && !alreadySubmitted && (
                                    <p className="text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                                        Complete to submit: {pendingRequirements.join(', ')}
                                    </p>
                                )}
                            </div>
                        </SectionCard>
                    )}

                    {/* ─── Verification Status ────────────────────────── */}
                    <SectionCard title="Verification Status (Co-borrower)">
                            <div className="overflow-x-auto">
                                <table className="w-full text-sm">
                                    <thead>
                                        <tr className="border-b border-gray-100">
                                            <th className="text-left py-3 px-3 font-bold text-gray-900">Check</th>
                                            <th className="text-left py-3 px-3 font-bold text-gray-900">Status</th>
                                            <th className="text-left py-3 px-3 font-bold text-gray-900">Last Update</th>
                                            <th className="text-left py-3 px-3 font-bold text-gray-900">Action</th>
                                            <th className="text-left py-3 px-3 font-bold text-gray-900">Failed Reason</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {verifications.map((v, i) => (
                                            <tr key={i} className="border-b border-gray-50 hover:bg-gray-50/50">
                                                <td className="py-3 px-3 font-medium text-gray-900">{v.label}</td>
                                                <td className="py-3 px-3"><StatusBadge status={v.status} /></td>
                                                <td className="py-3 px-3 text-gray-500 text-xs">
                                                    {v.last_update ? new Date(v.last_update).toLocaleString() : '-'}
                                                </td>
                                                <td className="py-3 px-3">
                                                    {v.status === 'success' || v.status === 'verified' ? (
                                                        <span className="text-green-600 font-bold text-xs">Verified</span>
                                                    ) : v.status === 'failed' ? (
                                                        <button
                                                            onClick={() => {/* re-upload trigger */}}
                                                            className="text-xs font-bold text-[#0047AB] hover:underline flex items-center gap-1"
                                                        >
                                                            <Upload className="w-3 h-3" /> Re-upload
                                                        </button>
                                                    ) : (
                                                        <span className="text-gray-400 text-xs">—</span>
                                                    )}
                                                </td>
                                                <td className="py-3 px-3 text-xs text-red-600">{v.failed_reason || '-'}</td>
                                            </tr>
                                        ))}
                                        {showOtherDocs && requestedDocs.length > 0 && (
                                            <tr className="border-b border-gray-50 bg-blue-50/40">
                                                <td className="py-3 px-3 font-bold text-gray-900">Additional Documents</td>
                                                <td className="py-3 px-3">
                                                    <div className="flex items-center gap-2">
                                                        <StatusBadge status={
                                                            requestedDocsRejectedCount > 0 ? 'failed'
                                                            : requestedDocsVerifiedCount === requestedDocsAllCount ? 'success'
                                                            : allRequiredRequestedUploaded ? 'awaiting_action'
                                                            : 'pending'
                                                        } />
                                                        <span className="text-xs font-medium text-gray-600">
                                                            {requestedDocsVerifiedCount}/{requestedDocsAllCount} verified
                                                        </span>
                                                    </div>
                                                </td>
                                                <td className="py-3 px-3 text-gray-500 text-xs">—</td>
                                                <td className="py-3 px-3">
                                                    <a
                                                        href="#other-documentation"
                                                        className="text-xs font-bold text-[#0047AB] hover:underline inline-flex items-center gap-1"
                                                    >
                                                        <Eye className="w-3 h-3" /> View
                                                    </a>
                                                </td>
                                                <td className="py-3 px-3 text-xs text-red-600">
                                                    {requestedDocsRejectedCount > 0
                                                        ? `${requestedDocsRejectedCount} doc${requestedDocsRejectedCount === 1 ? '' : 's'} rejected — see below`
                                                        : '-'}
                                                </td>
                                            </tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>

                            <div className="mt-4 flex items-center gap-4 text-xs">
                                <span className="font-bold text-gray-500">Consent:</span>
                                <ConsentStatusBadge status={consentStatus} />
                            </div>
                    </SectionCard>
                    </>)}

                    {/* ─── Section A — Other Documentation (BRD §2.9.3) ──
                        Renders any admin-requested supporting docs, plus lets
                        the dealer add their own extras. The shared component
                        owns its UI state; we keep the parent `requestedDocs`
                        state in sync via onChanged so the existing submit-gate
                        (requiredRequestedDocs / pendingRequiredRequestedCount)
                        continues to work. */}
                    <div id="other-documentation" className="scroll-mt-24 space-y-6">
                        <OtherDocumentsSection
                            leadId={leadId}
                            docFor="primary"
                            scopeLabel="Primary Borrower (Customer)"
                            onChanged={(next: OtherRequestedDoc[]) =>
                                setRequestedDocs(next as unknown as RequestedDoc[])
                            }
                        />
                        {(step3Ctx?.requires_co_borrower || (step3Ctx?.co_borrower_extra_docs?.total ?? 0) > 0) && (
                            <OtherDocumentsSection
                                leadId={leadId}
                                docFor="co_borrower"
                                scopeLabel="Co-Borrower"
                            />
                        )}
                    </div>

                </main>

                {/* ─── Bottom Bar ────────────────────────────────────── */}
                <StickyBottomBar lastSaved={lastSaved}>
                    <OutlineButton onClick={() => router.push(`/dealer-portal/leads/${leadId}/kyc`)}>Back</OutlineButton>
                    <SecondaryButton onClick={() => handleSaveDraft(false)} loading={savingDraft}>Save Draft</SecondaryButton>
                    <SecondaryButton onClick={() => setShowPreview(true)}>
                        <Eye className="w-4 h-4" /> Preview Customer Profile
                    </SecondaryButton>
                    {isOtherFinanceLead ? (
                        <PrimaryButton onClick={() => router.push(`/dealer-portal/leads/${leadId}/product-selection`)}>
                            Next: Plan (Step 4) <ChevronRight className="w-4 h-4" />
                        </PrimaryButton>
                    ) : step3Cleared && (
                        <PrimaryButton onClick={() => router.push(`/dealer-portal/leads/${leadId}/product-selection`)}>
                            Next: Product Selection <ChevronRight className="w-4 h-4" />
                        </PrimaryButton>
                    )}
                </StickyBottomBar>
            </div>
        </div>
    );
}
