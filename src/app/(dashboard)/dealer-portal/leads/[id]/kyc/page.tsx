'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
    AlertCircle, CheckCircle2, ChevronLeft, ChevronRight, Clock,
    Download, Eye, Loader2, Phone, RefreshCw, Send, Shield, Upload, X, FileText, Wallet,
    UserPlus,
} from 'lucide-react';
import {
    SectionCard, DocumentCard, StatusBadge, ProgressHeader,
    StickyBottomBar, ErrorBanner, PrimaryButton, SecondaryButton,
    OutlineButton, FullPageLoader,
} from '@/components/dealer-portal/lead-wizard/shared';
import { FINANCE_DOCUMENTS } from '@/components/dealer-portal/lead-wizard/constants';
import ReferenceContactsCard from '@/components/dealer-portal/lead-wizard/ReferenceContactsCard';
import OtherDocumentsSection, { type RequestedDoc } from '@/components/dealer-portal/lead-wizard/OtherDocumentsSection';
import ConsentOtpCard from '@/components/dealer-portal/lead-wizard/ConsentOtpCard';
import AskItarangHelp from '@/components/dealer-portal/lead-wizard/AskItarangHelp';
import LeadWorkNote from '@/components/dealer-portal/lead-wizard/LeadWorkNote';
import KycTimeline from '@/components/kyc/KycTimeline';
import { onFreshFileClick } from '@/lib/storage/freshFileLink';
import DealerCheckBanner from '@/components/leads/DealerCheckBanner';
import { VerificationLinkCard } from '@/app/(dashboard)/dealer-portal/other-finance/_components/VerificationLinkCard';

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

type VerificationRow = {
    type: string;
    label: string;
    status: string;
    last_update?: string | null;
    failed_reason?: string | null;
};

const DEFAULT_CUSTOMER_VERIFICATIONS: VerificationRow[] = [
    { type: 'aadhaar', label: 'Aadhaar verification', status: 'pending' },
    { type: 'pan', label: 'PAN verification', status: 'pending' },
    { type: 'bank', label: 'Bank Verification', status: 'pending' },
    { type: 'address_proof', label: 'Address Proof', status: 'pending' },
    { type: 'rc', label: 'RC Verification', status: 'pending' },
];

function isFinalConsentStatus(status: string) {
    return ['admin_verified', 'manual_verified', 'verified'].includes((status || '').toLowerCase());
}

function ConsentStatusBadge({ status }: { status: string }) {
    const s = (status || '').toLowerCase();
    if (isFinalConsentStatus(s)) {
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-100 text-emerald-700 rounded-full text-xs font-bold"><CheckCircle2 className="w-3 h-3" />Admin Verified</span>;
    }
    if (s === 'admin_review_pending') {
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-amber-100 text-amber-700 rounded-full text-xs font-bold"><Clock className="w-3 h-3" />Pending Review</span>;
    }
    if (s === 'admin_rejected') {
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-red-100 text-red-700 rounded-full text-xs font-bold"><AlertCircle className="w-3 h-3" />Rejected</span>;
    }
    if (s === 'esign_failed') {
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-red-100 text-red-700 rounded-full text-xs font-bold"><AlertCircle className="w-3 h-3" />eSign Failed</span>;
    }
    if (s === 'esign_blocked') {
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-red-100 text-red-700 rounded-full text-xs font-bold"><AlertCircle className="w-3 h-3" />Blocked</span>;
    }
    if (s === 'expired') {
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-amber-100 text-amber-700 rounded-full text-xs font-bold"><Clock className="w-3 h-3" />Expired</span>;
    }
    if (s === 'esign_completed') {
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-100 text-emerald-700 rounded-full text-xs font-bold"><CheckCircle2 className="w-3 h-3" />Customer Signed</span>;
    }
    if (s === 'esign_in_progress') {
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-blue-100 text-blue-700 rounded-full text-xs font-bold"><Loader2 className="w-3 h-3 animate-spin" />Signing in Progress</span>;
    }
    if (s === 'link_sent' || s === 'link_opened') {
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-blue-100 text-blue-700 rounded-full text-xs font-bold"><Send className="w-3 h-3" />{s === 'link_opened' ? 'Link Opened' : 'Link Sent'}</span>;
    }
    if (s === 'consent_generated') {
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-teal-100 text-teal-700 rounded-full text-xs font-bold"><FileText className="w-3 h-3" />PDF Generated</span>;
    }
    if (s === 'consent_uploaded') {
        return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-blue-100 text-blue-700 rounded-full text-xs font-bold"><Upload className="w-3 h-3" />Uploaded</span>;
    }
    return <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-gray-100 text-gray-600 rounded-full text-xs font-bold">Awaiting Signature</span>;
}

export default function KYCPage() {
    const router = useRouter();
    const params = useParams();
    const leadId = params.id as string;

    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [lead, setLead] = useState<any>(null);
    const [accessDenied, setAccessDenied] = useState(false);
    const [apiError, setApiError] = useState<string | null>(null);

    const [uploadedDocs, setUploadedDocs] = useState<Record<string, UploadedDoc>>({});
    const [verifications, setVerifications] = useState<VerificationRow[]>(DEFAULT_CUSTOMER_VERIFICATIONS);
    const [additionalDocs, setAdditionalDocs] = useState<RequestedDoc[]>([]);
    const [consentStatus, setConsentStatus] = useState<string>('awaiting_signature');

    const [savingDraft, setSavingDraft] = useState(false);
    const [lastSaved, setLastSaved] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const [addingCoBorrower, setAddingCoBorrower] = useState(false);
    const [draftResumedAt, setDraftResumedAt] = useState<string | null>(null);
    const [draftBannerDismissed, setDraftBannerDismissed] = useState(false);

    // Consent flow state
    const [consentPath, setConsentPath] = useState<'none' | 'digital' | 'manual'>('none'); // mutually exclusive
    const [consentLoading, setConsentLoading] = useState(false);
    const [consentPdfUrl, setConsentPdfUrl] = useState<string | null>(null);

    // Consent record details
    const [consentRecord, setConsentRecord] = useState<any>(null);

    // Coupon state
    const [couponCode, setCouponCode] = useState('');
    const [couponValidating, setCouponValidating] = useState(false);
    const [couponResult, setCouponResult] = useState<any>(null);
    const [releasingCoupon, setReleasingCoupon] = useState(false);
    const [submittedForVerification, setSubmittedForVerification] = useState(false);

    // 8 Dec 2026 — Other/Self Finance: what the wallet will pay for document
    // verification once the coupon is dropped, and whether it can. `applies`
    // is false for every other file, so nothing shows there.
    type WalletGate = { applies: boolean; charge: number; balance: number; alreadyCharged: boolean; ok: boolean; message: string; rechargeUrl: string };
    const [walletGate, setWalletGate] = useState<WalletGate | null>(null);
    // Other/Self Finance (Kartik review 10 Dec): the file's own status decides Next — not the admin KYC decision.
    const [ofFileStatus, setOfFileStatus] = useState<string | null>(null);
    const [walletGateLoading, setWalletGateLoading] = useState(false);
    const loadWalletGate = useCallback(async () => {
        setWalletGateLoading(true);
        try {
            const res = await fetch(`/api/kyc/${leadId}/wallet-gate`, { cache: 'no-store' });
            const json = await res.json();
            if (res.ok && json?.success) setWalletGate(json.data.walletGate as WalletGate);
        } catch { /* best-effort — the server re-checks on Submit anyway */ }
        finally { setWalletGateLoading(false); }
    }, [leadId]);

    const leadIsOf = lead?.payment_method === 'other_finance';
    useEffect(() => {
        if (!leadIsOf) return;
        let alive = true;
        let t: ReturnType<typeof setTimeout> | null = null;
        const tick = async () => {
            try {
                const res = await fetch(`/api/dealer/other-finance/by-lead/${leadId}`, { cache: 'no-store' });
                const json = await res.json().catch(() => null);
                const st: string | null = json?.data?.plan?.status ?? null;
                if (!alive) return;
                setOfFileStatus(st);
                if (!['approved', 'active', 'closed', 'rejected', 'cancelled'].includes(st || '')) t = setTimeout(tick, 15_000);
            } catch { /* best-effort */ }
        };
        void tick();
        return () => { alive = false; if (t) clearTimeout(t); };
    }, [leadIsOf, leadId]);

    // Reupload state
    const reuploadInputRef = useRef<HTMLInputElement>(null);
    const [reuploadType, setReuploadType] = useState<string | null>(null);
    const [reuploading, setReuploading] = useState(false);

    // ─── Data Loading ───────────────────────────────────────────────────────

    const loadPageData = async (soft = false) => {
        if (soft) setRefreshing(true);
        else setLoading(true);

        try {
            setApiError(null);
            const accessRes = await fetch(`/api/kyc/${leadId}/access-check`, { cache: 'no-store' });
            const accessJson = await accessRes.json();

            const canAccess = accessJson?.data?.canAccess ?? accessJson?.allowed ?? false;
            const fetchedLead = accessJson?.data?.lead ?? accessJson?.lead ?? null;

            if (!canAccess) {
                setAccessDenied(true);
                setLead(fetchedLead);
                return;
            }

            if (!fetchedLead) {
                setAccessDenied(true);
                setApiError('Couldn\'t load this lead. Go back to Create lead and try again.');
                return;
            }

            setAccessDenied(false);
            setLead(fetchedLead);
            if (fetchedLead?.consent_status) setConsentStatus(fetchedLead.consent_status);

            // Surface the "resumed from draft" banner when arriving at a draft-state lead
            if (!soft && fetchedLead?.kyc_status === 'draft' && fetchedLead?.draft_updated_at) {
                setDraftResumedAt(fetchedLead.draft_updated_at);
            }

            // Restore coupon state from lead
            if (fetchedLead?.coupon_code && fetchedLead?.coupon_status === 'reserved') {
                setCouponCode(fetchedLead.coupon_code);
                setCouponResult({ valid: true, success: true, coupon_code: fetchedLead.coupon_code, status: 'reserved', message: 'Coupon reserved' });
                if (fetchedLead?.payment_method === 'other_finance') void loadWalletGate();
            } else if (fetchedLead?.coupon_code && fetchedLead?.coupon_status === 'used') {
                setCouponCode(fetchedLead.coupon_code);
                setCouponResult({ valid: true, success: true, coupon_code: fetchedLead.coupon_code, status: 'used', message: 'Coupon used' });
                setSubmittedForVerification(true);
            }

            const [docsRes, verificationsRes, consentRes] = await Promise.allSettled([
                fetch(`/api/kyc/${leadId}/documents?doc_for=customer`, { cache: 'no-store' }),
                fetch(`/api/kyc/${leadId}/verifications?verification_for=customer`, { cache: 'no-store' }),
                fetch(`/api/kyc/${leadId}/consent/status?consent_for=customer`, { cache: 'no-store' }),
            ]);

            if (docsRes.status === 'fulfilled') {
                const docsJson = await docsRes.value.json();
                if (docsJson?.success && Array.isArray(docsJson.data)) {
                    const mapped: Record<string, UploadedDoc> = {};
                    for (const doc of docsJson.data) mapped[doc.doc_type] = doc;
                    setUploadedDocs(mapped);
                }
            }

            if (verificationsRes.status === 'fulfilled') {
                const verJson = await verificationsRes.value.json();
                if (verJson?.success && Array.isArray(verJson.data) && verJson.data.length > 0) {
                    setVerifications(verJson.data);
                }
            }

            if (consentRes.status === 'fulfilled') {
                const consentJson = await consentRes.value.json();
                if (consentJson?.success && consentJson.data) {
                    setConsentRecord(consentJson.data);
                    // Sync consent status from record (most up-to-date source)
                    if (consentJson.data.consent_status) setConsentStatus(consentJson.data.consent_status);
                    // Restore the generated/signed PDF URL so the "View / Download
                    // Consent PDF" link survives a page reload (the manual-consent
                    // auto-download only fires once, on the original generate call).
                    const pdf = consentJson.data.signed_consent_url || consentJson.data.generated_pdf_url;
                    if (pdf) setConsentPdfUrl(pdf);
                }
            }
        } catch {
            setApiError('Failed to load KYC data');
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    };

    useEffect(() => { loadPageData(); }, [leadId]);

    // Auto-poll consent status while anything is in-flight:
    //  - link_sent / link_opened / esign_in_progress → waiting for customer to sign (calls Digio sync)
    //  - esign_completed / admin_review_pending / consent_uploaded → waiting for admin to verify
    useEffect(() => {
        const digioSyncStatuses = ['link_sent', 'link_opened', 'esign_in_progress'];
        const adminWaitStatuses = ['esign_completed', 'admin_review_pending', 'consent_uploaded'];
        const needsPoll = digioSyncStatuses.includes(consentStatus) || adminWaitStatuses.includes(consentStatus);
        if (!needsPoll) return;
        const tick = async () => {
            if (digioSyncStatuses.includes(consentStatus)) {
                try { await fetch(`/api/kyc/${leadId}/consent/sync`, { method: 'POST', cache: 'no-store' }); } catch {}
            }
            loadPageData(true);
        };
        const interval = setInterval(tick, 10000);
        return () => clearInterval(interval);
    }, [consentStatus, leadId]);

    // Auto-save every 2 minutes
    useEffect(() => {
        const interval = setInterval(() => {
            if (!loading && !accessDenied && Object.keys(uploadedDocs).length > 0) handleSaveDraft(true);
        }, 120000);
        return () => clearInterval(interval);
    }, [loading, accessDenied, uploadedDocs, consentStatus]);

    // ─── Document Stats ─────────────────────────────────────────────────────

    // E-392 — which documents are asked comes from Settings › Customer KYC
    // documents (Aadhaar front/back + PAN always). An asked document other than
    // Aadhaar / PAN may be skipped with a reason. Until the list loads, the
    // FINANCE_DOCUMENTS flags (constants.ts) stand in.
    const [docReq, setDocReq] = useState<{
        asked: string[];
        mandatory: string[];
        skipped: Array<{ docType: string; reason: string }>;
    } | null>(null);
    const loadDocReq = useCallback(async () => {
        try {
            const r = await fetch(`/api/kyc/${leadId}/doc-requirements`, { cache: 'no-store' });
            const j = await r.json().catch(() => null);
            if (j?.success) setDocReq(j.data);
        } catch { /* keep the defaults */ }
    }, [leadId]);
    useEffect(() => { void loadDocReq(); }, [loadDocReq, uploadedDocs]);
    const skipMap = useMemo(
        () => new Map((docReq?.skipped ?? []).map((s) => [s.docType, s] as const)),
        [docReq],
    );
    const isMandatoryDoc = useCallback(
        (key: string) => (docReq ? docReq.mandatory.includes(key) : ['aadhaar_front', 'aadhaar_back', 'pan_card'].includes(key)),
        [docReq],
    );
    const skipDoc = useCallback(async (key: string, reason: string) => {
        const r = await fetch(`/api/kyc/${leadId}/skip-document`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ doc_type: key, reason }),
        });
        const j = await r.json().catch(() => null);
        if (!j?.success) { setApiError(j?.error?.message || 'Could not skip the document'); return; }
        await loadDocReq();
    }, [leadId, loadDocReq]);
    const undoSkipDoc = useCallback(async (key: string) => {
        await fetch(`/api/kyc/${leadId}/skip-document?doc_type=${encodeURIComponent(key)}`, { method: 'DELETE' });
        await loadDocReq();
    }, [leadId, loadDocReq]);

    const requiredDocs = useMemo(
        () => FINANCE_DOCUMENTS.map(doc => ({ ...doc, required: docReq ? docReq.asked.includes(doc.key) : doc.required })),
        [docReq],
    );

    const docStats = useMemo(() => {
        const required = requiredDocs.filter(d => d.required);
        const uploaded = required.filter(d => uploadedDocs[d.key]?.file_url);
        const pending = required.filter(d => !uploadedDocs[d.key]?.file_url && !(skipMap.has(d.key) && !isMandatoryDoc(d.key)));
        return { total: required.length, uploadedCount: uploaded.length, pending };
    }, [requiredDocs, uploadedDocs, skipMap, isMandatoryDoc]);

    // Split required vs optional docs so the required ones show up front,
    // followed by the optional ones (both always visible).
    const requiredOnlyDocs = useMemo(() => requiredDocs.filter(d => d.required), [requiredDocs]);
    const optionalOnlyDocs = useMemo(() => requiredDocs.filter(d => !d.required), [requiredDocs]);

    // Submit-for-Verification gate: dealer can only submit when admin has
    // verified the customer consent AND every required document has a file
    // AND coupon is reserved. Optional documents (cheques, bank statement,
    // RC for non-vehicle leads) never gate this button.
    const consentAdminVerified = useMemo(
        () => isFinalConsentStatus((consentStatus || '').toLowerCase()),
        [consentStatus],
    );

    const allRequiredDocsUploaded = useMemo(
        () => docStats.total > 0 && docStats.pending.length === 0,
        [docStats],
    );

    const submitGate = useMemo(() => {
        const missing: string[] = [];
        if (!consentAdminVerified) missing.push('Wait for admin to verify customer consent');
        if (!allRequiredDocsUploaded) missing.push(`Upload ${docStats.pending.length || 'all'} required document${docStats.pending.length === 1 ? '' : 's'}`);
        if (lead?.coupon_status !== 'reserved') missing.push('Validate coupon');
        // Other/Self Finance: the wallet must cover the document verification charge.
        if (walletGate?.applies && !walletGate.ok) missing.push(`Recharge your wallet (₹${walletGate.balance} is below the ₹${walletGate.charge} document verification charge)`);
        return { ok: missing.length === 0, missing };
    }, [consentAdminVerified, allRequiredDocsUploaded, docStats.pending.length, lead?.coupon_status, walletGate]);

    // Surface dealer-uploaded additional documents inside the customer
    // verification table so admins/dealers see them alongside the standard
    // KYC checks. Each row is labelled "<doc name> (Additional Doc)" so it's
    // visually distinct from the fixed Aadhaar/PAN/Bank/etc. rows. Re-uploads
    // for these docs happen via the Additional Documents section above; the
    // Action column intentionally stays "—" here.
    const customerVerificationRows = useMemo<VerificationRow[]>(() => {
        const additionalRows: VerificationRow[] = additionalDocs.map((d) => ({
            type: `additional:${d.id}`,
            label: `${d.doc_label} (Additional Doc)`,
            status: d.upload_status || 'not_uploaded',
            last_update: d.uploaded_at || d.created_at || null,
            failed_reason: d.rejection_reason || null,
        }));
        return [...verifications, ...additionalRows];
    }, [verifications, additionalDocs]);

    // ─── Document Upload ────────────────────────────────────────────────────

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
            formData.append('docFor', 'customer');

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
                    // The dealer's own upload: it may open it (ID 166).
                    file_viewable: true,
                    file_name: serverDoc?.file_name || file.name,
                    file_size: serverDoc?.file_size || file.size,
                    uploaded_at: serverDoc?.uploaded_at || new Date().toISOString(),
                },
            }));
            // The optimistic state above already shows the uploaded file, so we
            // don't block the UI on a full reload (access-check + 3 fetches).
            // Refresh verifications/consent in the background instead — the
            // upload feels instant.
            void loadPageData(true);
        } catch (err: any) {
            setApiError(err?.message || 'Document upload failed');
        }
    };

    // ─── Verification Re-upload ──────────────────────────────────────────────

    const triggerReupload = (verificationType: string) => {
        setReuploadType(verificationType);
        reuploadInputRef.current?.click();
    };

    const handleReuploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file || !reuploadType) return;

        if (!['image/png', 'image/jpeg', 'image/jpg', 'application/pdf'].includes(file.type)) {
            setApiError('Only PNG, JPEG, JPG, and PDF files are allowed');
            return;
        }
        if (file.size > 5 * 1024 * 1024) {
            setApiError('File size must be 5MB or smaller');
            return;
        }

        setReuploading(true);
        setApiError(null);
        try {
            const formData = new FormData();
            formData.append('file', file);
            formData.append('verificationType', reuploadType);
            formData.append('docFor', 'customer');

            const res = await fetch(`/api/kyc/${leadId}/re-upload`, { method: 'POST', body: formData });
            const data = await res.json();

            if (!res.ok || !data?.success) throw new Error(data?.error?.message || 'Re-upload failed');

            await loadPageData(true);
        } catch (err: any) {
            setApiError(err?.message || 'Re-upload failed');
        } finally {
            setReuploading(false);
            setReuploadType(null);
            // Reset file input so same file can be re-selected
            if (reuploadInputRef.current) reuploadInputRef.current.value = '';
        }
    };

    // ─── Save Draft ─────────────────────────────────────────────────────────

    const handleSaveDraft = async (auto = false) => {
        try {
            setSavingDraft(true);
            const docsUploaded = Object.values(uploadedDocs).filter((d) => d?.file_url).length;
            const docsRequired = requiredDocs.filter((d) => d.required).length;
            const consentComplete = isFinalConsentStatus(consentStatus);
            const progress = { docsUploaded, docsRequired, consentComplete };

            const res = await fetch(`/api/kyc/${leadId}/save-draft`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    step: 2,
                    data: { documents: uploadedDocs, consentStatus, progress },
                }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok || json?.success === false) {
                throw new Error(json?.error?.message || 'Failed to save draft');
            }
            setLastSaved(`${auto ? 'Auto-saved' : 'Saved'} at ${new Date().toLocaleTimeString()}`);
            if (!auto) {
                toast.success('Draft saved', {
                    description: `Progress: ${docsUploaded}/${docsRequired} documents${consentComplete ? ', consent verified' : ''}`,
                });
            }
        } catch (err: any) {
            const message = err?.message || 'Failed to save draft';
            if (auto) {
                // Auto-save failures surface quietly in the error banner only
                setApiError(message);
            } else {
                toast.error(message);
            }
        } finally {
            setSavingDraft(false);
        }
    };

    // ─── Consent ────────────────────────────────────────────────────────────

    const handleSendConsent = async (channel: 'sms' | 'whatsapp') => {
        try {
            setApiError(null);
            setConsentLoading(true);
            setConsentPath('digital');
            const res = await fetch(`/api/kyc/${leadId}/send-consent`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ channel, consent_for: 'customer' }),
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
            const res = await fetch(`/api/kyc/${leadId}/generate-consent-pdf`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ consent_for: 'customer' }),
            });
            const data = await res.json();
            if (!res.ok || !data?.success) throw new Error(data?.error?.message || data?.message || 'Failed to generate consent PDF');
            setConsentStatus('consent_generated');
            setConsentPdfUrl(data.pdfUrl || null);
            // Auto-download PDF locally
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
            formData.append('consent_for', 'customer');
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

    // Determine which consent path is active based on status
    useEffect(() => {
        const digitalStatuses = ['link_sent', 'link_opened', 'esign_in_progress', 'esign_completed'];
        const manualStatuses = ['consent_generated', 'consent_uploaded'];
        if (digitalStatuses.includes(consentStatus)) setConsentPath('digital');
        else if (manualStatuses.includes(consentStatus)) setConsentPath('manual');
        else if (isFinalConsentStatus(consentStatus) || consentStatus === 'admin_review_pending' || consentStatus === 'admin_rejected') {
            // Keep whatever path was set, or detect from status
        }
    }, [consentStatus]);

    // ─── Coupon Validation ──────────────────────────────────────────────────

    const handleValidateCoupon = async () => {
        if (!couponCode.trim()) { setApiError('Please enter coupon code'); return; }
        setCouponValidating(true);
        setCouponResult(null);
        try {
            const res = await fetch(`/api/kyc/${leadId}/validate-coupon`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ couponCode: couponCode.trim() }),
            });
            const data = await res.json();
            setCouponResult(data);
            if (data.success || data.valid) {
                if (data.already_used) {
                    // Repeat validation — show inline message, no alert
                    setLead((prev: any) => prev ? { ...prev, coupon_code: data.coupon_code, coupon_status: data.status } : prev);
                } else {
                    // First validation — show success alert
                    setLead((prev: any) => prev ? { ...prev, coupon_code: data.coupon_code, coupon_status: 'reserved' } : prev);
                    if (data.walletGate) setWalletGate(data.walletGate as WalletGate);
                    toast.success('Coupon validated', {
                        description: `"${data.coupon_code}" has been reserved for this lead.`,
                    });
                }
            } else {
                setApiError(data.message || data.error || 'Invalid coupon');
            }
        } catch {
            setApiError('Coupon validation failed');
        } finally {
            setCouponValidating(false);
        }
    };

    const handleReleaseCoupon = async () => {
        setReleasingCoupon(true);
        setApiError(null);
        try {
            const res = await fetch(`/api/kyc/${leadId}/release-coupon`, { method: 'POST' });
            const data = await res.json();
            if (data.success) {
                setCouponCode('');
                setCouponResult(null);
            } else {
                setApiError(data.error?.message || 'Failed to release coupon');
            }
        } catch {
            setApiError('Failed to release coupon');
        } finally {
            setReleasingCoupon(false);
        }
    };

    const handleSubmitForVerification = async () => {
        try {
            setApiError(null);
            setSubmitting(true);
            const res = await fetch(`/api/kyc/${leadId}/submit-verification`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ verification_for: 'customer' }),
            });
            const data = await res.json();
            if (data.success) {
                setSubmittedForVerification(true);
                setLead((prev: any) => prev ? { ...prev, coupon_status: 'used' } : prev);
                toast.success('Verification submitted', {
                    description: 'KYC verification is now in progress.',
                });
                await loadPageData(true);
            } else {
                // Other/Self Finance wallet short (402): show the recharge block with fresh numbers.
                if (data.walletGate) setWalletGate(data.walletGate as WalletGate);
                setApiError(data.message || data.error?.message || 'Submission failed');
            }
        } catch {
            setApiError('Failed to submit for verification');
        } finally {
            setSubmitting(false);
        }
    };

    // ─── Save & Next ────────────────────────────────────────────────────────

    const handleSaveAndNext = async () => {
        try {
            setSubmitting(true);
            setApiError(null);
            // Match the gate: if admin approved → Step 4, else if admin
            // requested Step 3 → Step 3. Approval wins over step3 request
            // so step_3_cleared still goes straight to product selection.
            const approved =
                ['kyc_approved', 'step_3_cleared'].includes(lead?.kyc_status || '') ||
                (lead as any)?.final_decision === 'approved' ||
                lead?.payment_method === 'other_finance';
            const route = approved
                ? `/dealer-portal/leads/${leadId}/product-selection`
                : `/dealer-portal/leads/${leadId}/borrower-consent`;
            router.push(route);
        } catch (err: any) {
            setApiError(err?.message || 'Failed to proceed');
        } finally {
            setSubmitting(false);
        }
    };

    // 9 Dec 2026 — Other/Self Finance: the dealer may add a co-borrower by
    // choice, at any time (even after approval). Opens Step 3; the file's status
    // is not touched, and Next still goes to Step 4 as before.
    const handleAddCoBorrower = async () => {
        setAddingCoBorrower(true);
        setApiError(null);
        try {
            const res = await fetch(`/api/kyc/${leadId}/optional-coborrower`, { method: 'POST' });
            const json = await res.json().catch(() => null);
            if (!res.ok || !json?.success) {
                setApiError(json?.error?.message || 'Could not open the co-borrower step');
                return;
            }
            router.push(json.next || `/dealer-portal/leads/${leadId}/borrower-consent`);
        } catch {
            setApiError('Could not open the co-borrower step');
        } finally {
            setAddingCoBorrower(false);
        }
    };

    // ─── Render ─────────────────────────────────────────────────────────────

    if (loading) return <FullPageLoader />;

    if (accessDenied) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-[#F8F9FB]">
                <div className="text-center max-w-md">
                    <Shield className="w-14 h-14 text-red-400 mx-auto mb-4" />
                    <h2 className="text-2xl font-bold text-gray-900">KYC not open for this lead</h2>
                    <p className="mt-2 text-sm text-gray-500">
                        {apiError || 'KYC (step 2) is only for Hot leads paying with finance.'}
                    </p>
                    <button onClick={() => router.push('/dealer-portal/leads/new')} className="mt-6 px-6 py-3 bg-[#0047AB] text-white rounded-xl font-bold">Back to Lead Creation</button>
                </div>
            </div>
        );
    }

    // ─── Gating & Stepper ───────────────────────────────────────────────────
    // Step 2 Next is gated purely on the admin's final decision:
    //   • Approve Lead              → kyc_status = 'kyc_approved' / 'step_3_cleared' → route to Step 4
    //   • Request Co-Borrower KYC   → has_co_borrower=true                            → route to Step 3
    //   • Request Docs              → has_additional_docs_required=true               → route to Step 3
    // Until the admin clicks one of those, Next stays disabled regardless of
    // dealer-side state (consent / docs / coupon are tracked elsewhere).
    const adminApprovedFinal =
        ['kyc_approved', 'step_3_cleared'].includes(lead?.kyc_status || '') ||
        (lead as any)?.final_decision === 'approved';
    const adminRequestedStep3 = !!(lead?.has_co_borrower || lead?.has_additional_docs_required);
    const isOtherFinanceLead = lead?.payment_method === 'other_finance';
    const ofReleased = isOtherFinanceLead && ['approved', 'active', 'closed'].includes(ofFileStatus || '');

    const pendingRequirements: string[] = [];
    if (isOtherFinanceLead) {
        // Other/Self Finance: no co-borrower stage unless the dealer adds one —
        // Next goes straight to Step 4 (plan) once the verification result is in.
        if (!ofReleased && !adminApprovedFinal) pendingRequirements.push('verification result (runs on its own after Submit)');
    } else if (!adminApprovedFinal && !adminRequestedStep3) {
        pendingRequirements.push('admin final decision');
    }
    const canProceed = isOtherFinanceLead ? ofReleased || adminApprovedFinal : adminApprovedFinal || adminRequestedStep3;

    // Approval takes precedence: if the admin approved Step 3 (step_3_cleared)
    // even after a co-borrower flow, route straight to Step 4.
    const nextStepRoute = adminApprovedFinal || isOtherFinanceLead
        ? `/dealer-portal/leads/${leadId}/product-selection`
        : `/dealer-portal/leads/${leadId}/borrower-consent`;

    const stepRoutes: Record<number, string> = {
        // Carry the lead id so Step 1 reopens this lead (prefilled) instead of a
        // blank draft when the dealer steps back.
        1: `/dealer-portal/leads/new?id=${leadId}`,
        2: `/dealer-portal/leads/${leadId}/kyc`,
        3: `/dealer-portal/leads/${leadId}/borrower-consent`,
        4: `/dealer-portal/leads/${leadId}/product-selection`,
        5: `/dealer-portal/leads/${leadId}/step-5`,
    };
    const jumpToStep = (target: number) => {
        if (target === 2) return; // already here
        if (target > 2 && !canProceed && !(target === 3 && isOtherFinanceLead)) {
            setApiError('Complete this step before jumping ahead.');
            return;
        }
        if (target === 3 && isOtherFinanceLead) {
            // Optional co-borrower: Step 3 opens only when the dealer added one
            // (the "Add co-borrower" button) — clicking the dot never adds one.
            if (lead?.has_co_borrower) router.push(stepRoutes[3]);
            else setApiError('No co-borrower on this file. Use "Add co-borrower" if one is needed, otherwise press Next.');
            return;
        }
        if (target === 3 && !adminRequestedStep3) {
            // Step 3 only opens when admin has requested co-borrower or additional documents.
            router.push(stepRoutes[4]);
            return;
        }
        const route = stepRoutes[target];
        if (route) router.push(route);
    };

    // -mx-6 cancels the dashboard layout's mobile p-6 so cards run edge-to-edge
    // on phones; reverts at sm+ (desktop/tablet unchanged).
    return (
        <div className="min-h-screen bg-[#F8F9FB] -mx-6 sm:mx-0">
            <div className="max-w-[1200px] mx-auto px-0 sm:px-6 py-8 pb-40">
                {/* Header */}
                <ProgressHeader
                    title="KYC"
                    subtitle={`Lead ID: ${leadId}${lead?.full_name ? ` — ${lead.full_name}` : ''}`}
                    step={2}
                    onBack={() => router.push(`/dealer-portal/leads/new?id=${leadId}`)}
                    onPrev={() => jumpToStep(1)}
                    onNext={() => router.push(nextStepRoute)}
                    onStepClick={jumpToStep}
                    rightAction={
                        <button onClick={async () => {
                            try { await fetch(`/api/kyc/${leadId}/consent/sync`, { method: 'POST', cache: 'no-store' }); } catch {}
                            loadPageData(true);
                        }} className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white border border-gray-200 hover:bg-gray-50 text-sm font-semibold">
                            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
                        </button>
                    }
                />

                <ErrorBanner message={apiError} onDismiss={() => setApiError(null)} />
                {/* E-390: dealer-assignment check (initiator re-picks after a rejection). */}
                <div className="mb-4 empty:hidden">
                    <DealerCheckBanner leadId={leadId} />
                </div>

                {/* ID 183: the dealer may ask iTarang to work this file for him. */}
                {/* ID 183 (21 Oct): "being worked by" — and the house login's dealer-wins check. */}
                <LeadWorkNote leadId={leadId} />
                <AskItarangHelp leadId={leadId} />
                {/* KYC history: who did what on this file's KYC, and when. */}
                <KycTimeline leadId={leadId} />

                {draftResumedAt && !draftBannerDismissed && (
                    <div className="mb-4 flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-blue-50 border border-blue-200">
                        <div className="flex items-center gap-3 text-sm">
                            <FileText className="w-4 h-4 text-blue-700 flex-shrink-0" />
                            <span className="text-blue-900">
                                Resumed from your saved draft — last updated {new Date(draftResumedAt).toLocaleString()}. Continue where you left off.
                            </span>
                        </div>
                        <button
                            onClick={() => setDraftBannerDismissed(true)}
                            className="text-blue-700/60 hover:text-blue-900 flex-shrink-0"
                            aria-label="Dismiss"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    </div>
                )}

                <main className="grid grid-cols-1 gap-4 sm:gap-6">
                    {/* Other/Self Finance — the customer's verification link, created on its own at Submit. */}
                    {isOtherFinanceLead && <VerificationLinkCard leadId={leadId} />}
                    {/* ─── Customer Consent ───────────────────────────── */}
                    <SectionCard title="Customer Consent" action={
                        <ConsentStatusBadge status={consentStatus} />
                    }>
                        <div className="mb-4 flex items-center gap-2 text-sm">
                            <Phone className="w-4 h-4 text-gray-500" />
                            <span className="text-gray-500">Consent link will be sent to:</span>
                            <span className="font-bold text-gray-900">{lead?.phone || lead?.owner_contact || '—'}</span>
                        </div>
                        {isFinalConsentStatus(consentStatus) ? (
                            /* ── Admin Verified Successfully ─────────────── */
                            <div className="space-y-3">
                                <div className="flex items-center gap-3 p-4 bg-emerald-50 border border-emerald-200 rounded-xl">
                                    <div className="w-10 h-10 rounded-full bg-emerald-100 flex items-center justify-center flex-shrink-0">
                                        <CheckCircle2 className="w-6 h-6 text-emerald-600" />
                                    </div>
                                    <div className="flex-1">
                                        <p className="text-sm font-bold text-emerald-800">Admin Verified Successfully</p>
                                        <p className="text-xs text-emerald-600 mt-0.5">The admin has verified the customer consent. You can now proceed to the next step.</p>
                                        {consentRecord?.verified_at && (
                                            <p className="text-xs text-emerald-500 mt-1">
                                                Verified at: {new Date(consentRecord.verified_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
                                                {consentRecord.signer_aadhaar_masked && ` · Aadhaar: ${consentRecord.signer_aadhaar_masked}`}
                                            </p>
                                        )}
                                    </div>
                                    <div className="flex-shrink-0">
                                        <span className="inline-flex items-center gap-1 px-3 py-1.5 bg-emerald-600 text-white rounded-lg text-xs font-bold">
                                            <CheckCircle2 className="w-3.5 h-3.5" /> Verified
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
                        ) : consentStatus === 'admin_review_pending' ? (
                            /* ── Awaiting Admin Review ────────────────────── */
                            <div className="flex items-center gap-3 p-4 bg-amber-50 border border-amber-200 rounded-xl">
                                <Clock className="w-5 h-5 text-amber-600 flex-shrink-0" />
                                <div>
                                    <p className="text-sm font-bold text-amber-800">Awaiting Admin Verification</p>
                                    <p className="text-xs text-amber-600 mt-0.5">Signed consent uploaded. We&apos;ll tell you when Admin verifies it.</p>
                                </div>
                            </div>
                        ) : consentStatus === 'esign_failed' ? (
                            /* ── eSign Failed — Retry ─────────────────────── */
                            <div className="space-y-4">
                                <div className="flex items-center gap-3 p-4 bg-red-50 border border-red-200 rounded-xl">
                                    <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0" />
                                    <div>
                                        <p className="text-sm font-bold text-red-800">Aadhaar eSign Failed</p>
                                        <p className="text-xs text-red-600 mt-0.5">Customer eSign was unsuccessful. You can resend the consent link or switch to manual consent.</p>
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
                            /* ── eSign Blocked — Must use manual ──────────── */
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
                            /* ── Link Expired — Resend ────────────────────── */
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
                            /* ── Customer Signed Successfully ────────────── */
                            <div className="space-y-3">
                                <div className="flex items-center gap-3 p-4 bg-emerald-50 border border-emerald-200 rounded-xl">
                                    <div className="w-10 h-10 rounded-full bg-emerald-100 flex items-center justify-center flex-shrink-0">
                                        <CheckCircle2 className="w-6 h-6 text-emerald-600" />
                                    </div>
                                    <div className="flex-1">
                                        <p className="text-sm font-bold text-emerald-800">Customer Signed Successfully</p>
                                        <p className="text-xs text-emerald-600 mt-0.5">The customer has completed Aadhaar eSign. Consent is now pending admin verification.</p>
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
                            /* ── eSign In Progress ───────────────────────── */
                            <div className="flex items-center gap-3 p-4 bg-blue-50 border border-blue-200 rounded-xl">
                                <div className="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center flex-shrink-0">
                                    <Loader2 className="w-6 h-6 text-blue-600 animate-spin" />
                                </div>
                                <div className="flex-1">
                                    <p className="text-sm font-bold text-blue-800">Customer is Signing...</p>
                                    <p className="text-xs text-blue-600 mt-0.5">The customer is signing with Aadhaar eSign. This page updates on its own.</p>
                                </div>
                            </div>
                        ) : consentStatus === 'admin_rejected' ? (
                            /* ── Rejected — Re-consent ────────────────────── */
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
                                <p className="text-sm text-gray-500">Choose one method to obtain customer consent.</p>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    {/* Digital Consent Card — OTP via SMS (call fallback) */}
                                    <div className="relative p-5 rounded-2xl border-2 border-gray-200 bg-white">
                                        <div className="flex items-start gap-3 mb-3">
                                            <div className="w-10 h-10 rounded-xl bg-blue-100 flex items-center justify-center flex-shrink-0">
                                                <Phone className="w-5 h-5 text-[#0047AB]" />
                                            </div>
                                            <div>
                                                <h4 className="text-sm font-bold text-gray-900">Digital Consent (OTP)</h4>
                                                <p className="text-xs text-gray-500 mt-0.5">Verify the customer with a 6-digit OTP delivered by SMS (or an automated call).</p>
                                            </div>
                                        </div>
                                        <ConsentOtpCard
                                            leadId={leadId}
                                            consentFor="customer"
                                            phone={lead?.phone || lead?.owner_contact}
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
                                                <p className="text-xs text-gray-500 mt-0.5">Generate PDF, print, get customer signature, scan and upload.</p>
                                            </div>
                                        </div>
                                        {consentPath !== 'digital' && (
                                            <div className="space-y-2">
                                                {/* Step 1: Generate PDF */}
                                                <button onClick={handleGenerateConsentPDF}
                                                    disabled={consentLoading || consentStatus === 'consent_generated' || consentStatus === 'consent_uploaded'}
                                                    className="w-full px-3 py-2 bg-teal-600 text-white rounded-lg text-xs font-bold hover:bg-teal-700 transition-all disabled:opacity-50 flex items-center justify-center gap-1.5">
                                                    {consentLoading && consentPath === 'manual' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
                                                    {consentStatus === 'consent_generated' ? 'PDF Generated' : 'Generate Consent PDF'}
                                                </button>

                                                {/* Step 2: Upload Signed PDF (enabled after generate) */}
                                                {(consentStatus === 'consent_generated' || consentStatus === 'consent_uploaded' || consentPdfUrl) && (
                                                    <>
                                                        {consentPdfUrl && (
                                                            <a href={consentPdfUrl} onClick={(e) => onFreshFileClick(e, consentPdfUrl)} target="_blank" rel="noopener noreferrer"
                                                                className="w-full px-3 py-2 bg-white border border-teal-300 text-teal-700 rounded-lg text-xs font-bold hover:bg-teal-50 transition-all flex items-center justify-center gap-1.5">
                                                                <Eye className="w-3 h-3" /> View / Download Consent PDF
                                                            </a>
                                                        )}
                                                        <div className="p-2.5 bg-green-50 border border-green-200 rounded-lg">
                                                            <p className="text-xs text-green-700 font-medium"><CheckCircle2 className="w-3 h-3 inline mr-1" />Print the PDF, get the customer's signature, scan it, then upload below.</p>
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

                    {/* ─── Loan Documents ─────────────────────────────── */}
                    <SectionCard title="Loan Documents" action={
                        <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-gray-500">Uploaded:</span>
                            <span className={`text-sm font-black ${docStats.uploadedCount === docStats.total ? 'text-emerald-600' : 'text-[#0047AB]'}`}>
                                {docStats.uploadedCount}/{docStats.total}
                            </span>
                            {docStats.uploadedCount === docStats.total && <CheckCircle2 className="w-4 h-4 text-emerald-500" />}
                        </div>
                    }>
                        {/* Progress Bar */}
                        <div className="h-2 w-full bg-gray-100 rounded-full overflow-hidden mb-4">
                            <div
                                className={`h-full rounded-full transition-all duration-500 ${
                                    docStats.uploadedCount === docStats.total ? 'bg-emerald-500' : 'bg-[#0047AB]'
                                }`}
                                style={{ width: `${docStats.total > 0 ? (docStats.uploadedCount / docStats.total) * 100 : 0}%` }}
                            />
                        </div>

                        {/* Required-docs-missing banner */}
                        {docStats.pending.length > 0 && (
                            <div className="mb-4 flex items-center gap-2 px-4 py-3 rounded-xl bg-red-50 border border-red-200">
                                <AlertCircle className="w-4 h-4 text-red-600 flex-shrink-0" />
                                <p className="text-sm font-bold text-red-700">
                                    {docStats.pending.length} required doc{docStats.pending.length === 1 ? '' : 's'} missing
                                </p>
                            </div>
                        )}

                        {/* Required Document Cards */}
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                            {requiredOnlyDocs.map(doc => (
                                <DocumentCard
                                    key={doc.key}
                                    label={doc.label}
                                    required={doc.required}
                                    hint={(doc as { hint?: string }).hint}
                                    hintTip={(doc as { hintTip?: string }).hintTip}
                                    uploaded={!!uploadedDocs[doc.key]?.file_url}
                                    status={uploadedDocs[doc.key]?.doc_status || uploadedDocs[doc.key]?.verification_status}
                                    failedReason={uploadedDocs[doc.key]?.rejection_reason || uploadedDocs[doc.key]?.failed_reason}
                                    onUpload={file => handleDocUpload(doc.key, file)}
                                    fileUrl={uploadedDocs[doc.key]?.file_viewable === false ? null : uploadedDocs[doc.key]?.file_url}
                                    skipped={skipMap.get(doc.key) ?? null}
                                    onSkip={doc.required && !isMandatoryDoc(doc.key) ? (reason) => skipDoc(doc.key, reason) : undefined}
                                    onUndoSkip={() => undoSkipDoc(doc.key)}
                                />
                            ))}
                        </div>

                        {/* Optional docs — always shown (desktop and mobile) */}
                        {optionalOnlyDocs.length > 0 && (
                            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4 mt-4">
                                {optionalOnlyDocs.map(doc => (
                                    <DocumentCard
                                        key={doc.key}
                                        label={doc.label}
                                        required={doc.required}
                                        hint={(doc as { hint?: string }).hint}
                                        hintTip={(doc as { hintTip?: string }).hintTip}
                                        uploaded={!!uploadedDocs[doc.key]?.file_url}
                                        status={uploadedDocs[doc.key]?.doc_status || uploadedDocs[doc.key]?.verification_status}
                                        failedReason={uploadedDocs[doc.key]?.rejection_reason || uploadedDocs[doc.key]?.failed_reason}
                                        onUpload={file => handleDocUpload(doc.key, file)}
                                        fileUrl={uploadedDocs[doc.key]?.file_viewable === false ? null : uploadedDocs[doc.key]?.file_url}
                                    />
                                ))}
                            </div>
                        )}
                    </SectionCard>

                    {/* ─── Reference contacts (E-407, optional) ─────────── */}
                    <ReferenceContactsCard leadId={leadId} docFor="customer" />

                    {/* ─── Additional Documents (BRD §2.9.3) ──────────── */}
                    {/* Dealer-extensible extras: any admin-requested supporting
                        docs surface here, and the dealer can add custom items
                        proactively. These never gate Submit-for-Verification —
                        only the standard 9 required docs do. */}
                    <div id="other-documentation" className="scroll-mt-24">
                        <OtherDocumentsSection leadId={leadId} docFor="primary" scopeLabel="Primary Borrower (Customer)" onChanged={setAdditionalDocs} />
                    </div>

                    {/* ─── Verification Action ────────────────────────── */}
                    <SectionCard title="Verification Action" action={
                        lead?.coupon_status === 'used'
                            ? <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-100 text-emerald-700 rounded-full text-xs font-bold"><CheckCircle2 className="w-3 h-3" />Submitted</span>
                            : lead?.coupon_status === 'reserved'
                                ? <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-blue-100 text-blue-700 rounded-full text-xs font-bold"><Shield className="w-3 h-3" />Reserved</span>
                                : <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-gray-100 text-gray-600 rounded-full text-xs font-bold">Awaiting Coupon</span>
                    }>
                        {lead?.coupon_status === 'used' || submittedForVerification ? (
                            /* ── Coupon Used / Verification Submitted ──── */
                            <div className="flex items-center gap-3 p-4 bg-emerald-50 border border-emerald-200 rounded-xl">
                                <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0" />
                                <div>
                                    <p className="text-sm font-bold text-emerald-800">Verification Submitted</p>
                                    <p className="text-xs text-emerald-600 mt-0.5">Coupon <span className="font-mono font-bold">{couponCode}</span> used. Verification has started.</p>
                                </div>
                            </div>
                        ) : lead?.coupon_status === 'reserved' ? (
                            /* ── Coupon Reserved ──────────────────────── */
                            <div className="space-y-3">
                                <div className="flex items-center gap-3 p-4 bg-blue-50 border border-blue-200 rounded-xl">
                                    <Shield className="w-5 h-5 text-blue-600 flex-shrink-0" />
                                    <div className="flex-1">
                                        <p className="text-sm font-bold text-blue-800">
                                            Coupon Reserved: <span className="font-mono">{couponCode}</span>
                                        </p>
                                        {couponResult?.discount_amount > 0 && (
                                            <p className="text-xs text-blue-600 mt-0.5">Discount: ₹{couponResult.discount_amount} off (Final: ₹{couponResult.final_amount})</p>
                                        )}
                                        <p className="text-xs text-blue-500 mt-0.5">This coupon is locked to this lead. Click Submit to start verification.</p>
                                    </div>
                                    <button
                                        onClick={handleReleaseCoupon}
                                        disabled={releasingCoupon}
                                        className="px-4 py-2 bg-white border border-gray-200 rounded-xl text-xs font-bold text-gray-600 hover:bg-gray-50 transition-all disabled:opacity-50 flex items-center gap-1.5"
                                    >
                                        {releasingCoupon ? <Loader2 className="w-3 h-3 animate-spin" /> : <X className="w-3 h-3" />}
                                        Change Coupon
                                    </button>
                                </div>
                                {/* 8 Dec 2026 — Other/Self Finance: the wallet pays for document verification. */}
                                {walletGate?.applies && (
                                    <div className={`flex items-start gap-3 p-4 rounded-xl border ${walletGate.ok ? 'bg-emerald-50 border-emerald-200' : 'bg-red-50 border-red-200'}`}>
                                        <Wallet className={`w-5 h-5 flex-shrink-0 ${walletGate.ok ? 'text-emerald-600' : 'text-red-600'}`} />
                                        <div className="flex-1">
                                            <p className={`text-sm font-bold ${walletGate.ok ? 'text-emerald-800' : 'text-red-800'}`}>
                                                {walletGate.ok ? (walletGate.alreadyCharged ? 'Wallet charges for this file' : `Wallet: ₹${walletGate.charge} for this file's verification`) : 'Wallet balance too low for document verification'}
                                            </p>
                                            <p className={`text-xs mt-0.5 ${walletGate.ok ? 'text-emerald-700' : 'text-red-700'}`}>{walletGate.message}</p>
                                            {!walletGate.ok && (
                                                <div className="flex flex-wrap items-center gap-2 mt-3">
                                                    <a
                                                        href={walletGate.rechargeUrl}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className="px-4 py-2 bg-[#0047AB] text-white rounded-xl text-xs font-bold hover:bg-[#003580] transition-all inline-flex items-center gap-1.5"
                                                    >
                                                        <Wallet className="w-3.5 h-3.5" /> Recharge wallet
                                                    </a>
                                                    <button
                                                        type="button"
                                                        onClick={() => void loadWalletGate()}
                                                        disabled={walletGateLoading}
                                                        className="px-4 py-2 bg-white border border-gray-200 rounded-xl text-xs font-bold text-gray-600 hover:bg-gray-50 transition-all disabled:opacity-50 inline-flex items-center gap-1.5"
                                                    >
                                                        <RefreshCw className={`w-3.5 h-3.5 ${walletGateLoading ? 'animate-spin' : ''}`} /> Check balance again
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                )}
                                {!submitGate.ok && (
                                    <div className="px-4 py-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800">
                                        <p className="font-bold mb-1">Complete these steps before submitting:</p>
                                        <ul className="list-disc list-inside space-y-0.5">
                                            {submitGate.missing.map((m) => (
                                                <li key={m}>{m}</li>
                                            ))}
                                        </ul>
                                    </div>
                                )}
                                <button
                                    onClick={handleSubmitForVerification}
                                    disabled={submitting || !submitGate.ok}
                                    title={submitGate.ok ? 'Submit for admin verification' : 'Complete all steps above first'}
                                    className="w-full px-6 py-3 bg-[#0047AB] text-white rounded-xl text-sm font-bold hover:bg-[#003580] transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                                >
                                    {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                                    Submit for verification
                                </button>
                            </div>
                        ) : (
                            /* ── Enter Coupon Code ────────────────────── */
                            <div className="space-y-3">
                                <p className="text-xs text-gray-500">Enter your verification coupon code to proceed. Each coupon allows one KYC verification.</p>
                                <div className="flex items-center gap-3">
                                    <input
                                        type="text"
                                        value={couponCode}
                                        onChange={e => setCouponCode(e.target.value.toUpperCase())}
                                        placeholder="Enter coupon code (e.g., ITARANG-FREE)"
                                        maxLength={20}
                                        className="flex-1 h-11 px-4 bg-white border-2 border-[#EBEBEB] rounded-xl outline-none text-sm font-mono focus:border-[#1D4ED8] transition-all"
                                    />
                                    <button
                                        onClick={handleValidateCoupon}
                                        disabled={couponValidating || !couponCode.trim()}
                                        className="px-6 py-2.5 bg-[#0047AB] text-white rounded-xl text-sm font-bold hover:bg-[#003580] transition-all disabled:opacity-50 flex items-center gap-2"
                                    >
                                        {couponValidating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />}
                                        Validate
                                    </button>
                                </div>
                                {couponResult && couponResult.already_used && (
                                    <div className="px-4 py-2 bg-amber-50 border border-amber-200 rounded-xl">
                                        <p className="text-sm font-medium text-amber-700">
                                            <AlertCircle className="w-4 h-4 inline mr-1" />
                                            Coupon <span className="font-mono font-bold">{couponResult.coupon_code}</span> is already applied to this lead.
                                        </p>
                                    </div>
                                )}
                                {couponResult && !couponResult.valid && !couponResult.success && (
                                    <div className="px-4 py-2 bg-red-50 border border-red-200 rounded-xl">
                                        <p className="text-sm font-medium text-red-700">
                                            <AlertCircle className="w-4 h-4 inline mr-1" />
                                            {couponResult.message || 'Invalid coupon code'}
                                        </p>
                                    </div>
                                )}
                            </div>
                        )}
                    </SectionCard>

                    {/* Hidden file input for verification re-uploads */}
                    <input
                        ref={reuploadInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/jpg,application/pdf"
                        className="hidden"
                        onChange={handleReuploadFile}
                    />

                    {/* ─── Verification Status ────────────────────────── */}
                    <SectionCard title="Verification Status (Customer)">
                            {/* Mobile: each check rendered as a stacked card with all
                                the same fields as the desktop table (the 5-col table
                                below overflows on phones, so it's desktop-only). */}
                            <div className="sm:hidden divide-y divide-gray-100">
                                {customerVerificationRows.map((v, i) => {
                                    const isVerified = v.status === 'success' || v.status === 'verified';
                                    const canReupload = v.status === 'failed' || v.status === 'awaiting_action';
                                    return (
                                        <div key={`m-${v.type}-${i}`} className="py-3 space-y-1.5">
                                            <div className="flex items-center justify-between gap-3">
                                                <span className="text-sm font-bold text-gray-900">{v.label}</span>
                                                <StatusBadge status={v.status} />
                                            </div>
                                            <div className="flex items-start justify-between gap-3 text-xs">
                                                <span className="text-gray-400">Last Update</span>
                                                <span className="text-gray-600 text-right">{v.last_update ? new Date(v.last_update).toLocaleString() : '-'}</span>
                                            </div>
                                            <div className="flex items-start justify-between gap-3 text-xs">
                                                <span className="text-gray-400">Action</span>
                                                <span className="text-right">
                                                    {isVerified ? (
                                                        <span className="text-green-600 font-bold">Verified</span>
                                                    ) : canReupload ? (
                                                        <button
                                                            onClick={() => triggerReupload(v.type)}
                                                            disabled={reuploading && reuploadType === v.type}
                                                            className="font-bold text-[#0047AB] hover:underline inline-flex items-center gap-1 disabled:opacity-50"
                                                        >
                                                            {reuploading && reuploadType === v.type
                                                                ? <><Loader2 className="w-3 h-3 animate-spin" /> Uploading...</>
                                                                : <><Upload className="w-3 h-3" /> Re-upload</>}
                                                        </button>
                                                    ) : (
                                                        <span className="text-gray-400">—</span>
                                                    )}
                                                </span>
                                            </div>
                                            <div className="flex items-start justify-between gap-3 text-xs">
                                                <span className="text-gray-400">Failed Reason</span>
                                                <span className="text-red-600 text-right">{v.failed_reason || '-'}</span>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>

                            <div className="hidden sm:block overflow-x-auto">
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
                                        {customerVerificationRows.map((v, i) => (
                                            <tr key={`${v.type}-${i}`} className="border-b border-gray-50 hover:bg-gray-50/50">
                                                <td className="py-3 px-3 font-medium text-gray-900">{v.label}</td>
                                                <td className="py-3 px-3"><StatusBadge status={v.status} /></td>
                                                <td className="py-3 px-3 text-gray-500 text-xs">
                                                    {v.last_update ? new Date(v.last_update).toLocaleString() : '-'}
                                                </td>
                                                <td className="py-3 px-3">
                                                    {v.status === 'success' || v.status === 'verified' ? (
                                                        <span className="text-green-600 font-bold text-xs">Verified</span>
                                                    ) : (v.status === 'failed' || v.status === 'awaiting_action') ? (
                                                        <button
                                                            onClick={() => triggerReupload(v.type)}
                                                            disabled={reuploading && reuploadType === v.type}
                                                            className="text-xs font-bold text-[#0047AB] hover:underline flex items-center gap-1 disabled:opacity-50"
                                                        >
                                                            {reuploading && reuploadType === v.type ? (
                                                                <><Loader2 className="w-3 h-3 animate-spin" /> Uploading...</>
                                                            ) : (
                                                                <><Upload className="w-3 h-3" /> Re-upload</>
                                                            )}
                                                        </button>
                                                    ) : (
                                                        <span className="text-gray-400 text-xs">—</span>
                                                    )}
                                                </td>
                                                <td className="py-3 px-3 text-xs text-red-600">{v.failed_reason || '-'}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>

                            <div className="mt-4 flex items-center gap-4 text-xs">
                                <span className="font-bold text-gray-500">Consent:</span>
                                <ConsentStatusBadge status={consentStatus} />
                            </div>
                    </SectionCard>
                </main>

                {/* ─── Bottom Bar ────────────────────────────────────── */}
                {!canProceed && pendingRequirements.length > 0 && (
                    <div className="mt-6 flex items-center justify-end">
                        <p className="text-xs font-medium text-amber-600 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                            Complete to proceed: {pendingRequirements.join(', ')}
                        </p>
                    </div>
                )}
                <StickyBottomBar lastSaved={lastSaved}>
                    <OutlineButton onClick={() => router.push(`/dealer-portal/leads/new?id=${leadId}`)}>Back</OutlineButton>
                    <SecondaryButton onClick={() => handleSaveDraft(false)} loading={savingDraft}>Save Draft</SecondaryButton>
                    {isOtherFinanceLead && (
                        <SecondaryButton onClick={handleAddCoBorrower} loading={addingCoBorrower}>
                            <UserPlus className="w-4 h-4" /> {lead?.has_co_borrower ? 'Co-borrower' : 'Add co-borrower'}
                        </SecondaryButton>
                    )}
                    <PrimaryButton onClick={handleSaveAndNext} loading={submitting} disabled={submitting || !canProceed}>
                        Next <ChevronRight className="w-4 h-4" />
                    </PrimaryButton>
                </StickyBottomBar>
            </div>
        </div>
    );
}
