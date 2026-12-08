'use client';

import { useState, useEffect, useRef, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Plus, X, AlertCircle, Scan, Info, ChevronDown, Loader2, ShieldCheck, UserPlus, ArrowRight } from 'lucide-react';
import { useIndiaLocationData } from '@/lib/location/useIndiaLocationData';
import { useAuth } from '@/components/auth/AuthProvider';
import { DatePicker } from '@/components/ui/date-picker';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import {
    SectionCard, InputField, SelectField, TextAreaField,
    ProgressHeader, StickyBottomBar, ErrorBanner,
    PrimaryButton, SecondaryButton, OCRModal, FullPageLoader,
    DigilockerKycButton,
} from '@/components/dealer-portal/lead-wizard/shared';
import {
    INTEREST_LEVELS, PAYMENT_METHODS, OTHER_FINANCE_PAYMENT_METHOD, VEHICLE_OWNERSHIP_OPTIONS,
    VEHICLE_CATEGORIES, isFinanceMethod, isCashMethod,
} from '@/components/dealer-portal/lead-wizard/constants';
import ProductSelector, {
    EMPTY_PRODUCT_SELECTION,
    type ProductSelectorValue,
} from '@/components/dealer-portal/lead-wizard/ProductSelector';
import LeadWorkNote from '@/components/dealer-portal/lead-wizard/LeadWorkNote';
import { InfoTip } from '@/components/ui/info-tip';

const emptyFormData = {
    full_name: '',
    phone: '',
    email: '',
    father_or_husband_name: '',
    dob: '',
    current_address: '',
    permanent_address: '',
    is_current_same: false,
    // Structured location — feeds the BRE's geo match at Section G.
    // Sourced from `country-state-city` (same package as NBFC loan-product
    // active_locations) so string comparison stays exact.
    state: '',
    city: '',
    product_category_id: '',
    product_type_id: '',
    primary_product_id: '',
    interested_in: [] as string[],
    vehicle_rc: '',
    vehicle_ownership: '',
    vehicle_owner_name: '',
    vehicle_owner_phone: '',
    interest_level: 'hot',
    payment_method: 'finance',
    asset_model: '',
    asset_model_label: '',
    is_vehicle_category: false,
    asset_type: '',
    product_name: '',
    // E-130 / Addendum §3.2, §3.3 — required for finance leads only.
    resident_status: '',           // 'owned' | 'rented'
    has_health_insurance: null,    // boolean | null (null = unanswered)
    has_life_insurance: null,      // boolean | null
};

// Human labels for the validation summary, in visual (top-to-bottom) order so
// the "missing fields" message reads the same way the form is laid out.
const FIELD_LABELS: Record<string, string> = {
    full_name: 'Full Name',
    father_or_husband_name: 'Father/Husband Name',
    dob: 'Date of Birth',
    phone: 'Phone Number',
    email: 'Email Address',
    current_address: 'Current Address',
    state: 'State',
    city: 'City',
    permanent_address: 'Permanent Address',
    product_category_id: 'Product Category',
    primary_product_id: 'Product',
    vehicle_rc: 'Vehicle Reg. Number',
    vehicle_ownership: 'Vehicle Ownership',
    vehicle_owner_name: 'Vehicle Owner Name',
    vehicle_owner_phone: 'Vehicle Owner Phone',
    resident_status: 'Residence Status',
    has_health_insurance: 'Health Insurance',
    has_life_insurance: 'Life Insurance',
};

// Phone fields are stored E.164 (+91…) in the DB, but the Step-1 inputs expect
// the bare 10-digit national number (validated as exactly 10 digits). Strip any
// country code / formatting to the last 10 digits when loading a saved lead, so
// a resumed/edited draft doesn't show "+918208677782" and fail validation.
const to10Digits = (p?: string | null) => (p ?? '').replace(/\D/g, '').slice(-10);
const normalizeLoadedPhones = (fd: any) => {
    if (!fd) return fd;
    const out = { ...fd };
    if (out.phone != null) out.phone = to10Digits(out.phone);
    if (out.vehicle_owner_phone != null) out.vehicle_owner_phone = to10Digits(out.vehicle_owner_phone);
    return out;
};

function NewLeadWizardContent() {
    // Lazy-loaded ~MB-scale dataset; dropdowns render disabled until it lands.
    const indiaLocations = useIndiaLocationData();
    const router = useRouter();
    const searchParams = useSearchParams();
    const fromScraped = searchParams.get('from_scraped');
    const prefillName = searchParams.get('name');
    const prefillPhone = searchParams.get('phone');
    // ?id=LEAD-... → load that specific lead and prefill the wizard so the
    // dealer can edit an existing Step 1 (e.g. update address). Without this
    // the form always loaded a fresh draft.
    const editLeadId = searchParams.get('id');
    const { user } = useAuth();

    const [leadId, setLeadId] = useState<string | null>(null);
    const [referenceId, setReferenceId] = useState<string | null>(null);
    // E-404 (7 Dec 2026) — "Other Finance" (the dealer finances the customer,
    // iTarang verifies) is offered only to dealers iTarang has switched on.
    const [otherFinanceEnabled, setOtherFinanceEnabled] = useState(false);
    useEffect(() => {
        let alive = true;
        fetch('/api/dealer/other-finance/eligibility', { cache: 'no-store' })
            .then(r => (r.ok ? r.json() : null))
            .then(j => { if (alive) setOtherFinanceEnabled(Boolean(j?.data?.enabled)); })
            .catch(() => { /* not enabled / not set up — keep the three usual options */ });
        return () => { alive = false; };
    }, []);
    const paymentMethods = otherFinanceEnabled ? [...PAYMENT_METHODS, OTHER_FINANCE_PAYMENT_METHOD] : PAYMENT_METHODS;
    const [loading, setLoading] = useState(false);
    const [savingDraft, setSavingDraft] = useState(false);
    const [initLoading, setInitLoading] = useState(true);
    const [lastSaved, setLastSaved] = useState<string | null>(null);
    // 14 Oct: the file's version when loaded — a save on a stale copy (the other
    // side changed it meanwhile) is refused instead of overwriting their work.
    const [loadedVersion, setLoadedVersion] = useState<string | null>(null);
    const [isModified, setIsModified] = useState(false);

    const [formData, setFormData] = useState<any>(emptyFormData);
    const [additionalProducts, setAdditionalProducts] = useState<ProductSelectorValue[]>([]);

    const [errors, setErrors] = useState<Record<string, string>>({});
    const [apiError, setApiError] = useState<string | null>(null);
    const [duplicateMatch, setDuplicateMatch] = useState<any>(null);
    const [showOCR, setShowOCR] = useState(false);
    const [showHelp, setShowHelp] = useState(false);
    const [showConfirm, setShowConfirm] = useState(false);
    const [showDraftPrompt, setShowDraftPrompt] = useState(false);
    const [hasDraft, setHasDraft] = useState(false);

    // ─── ID 33: iTarang-team submission → onboarded dealer ─────────────────
    // Shown only to the house-dealer login / internal roles (the lookup API
    // answers 403 to anyone else). Blank keeps the lead with iTarang House.
    const [pushEligible, setPushEligible] = useState(false);
    // 14 Oct: search by dealer company name OR mobile, then pick from the list.
    const [dealerQuery, setDealerQuery] = useState('');
    const [dealerMatch, setDealerMatch] = useState<{ dealerId: string; name: string } | null>(null);
    const [dealerResults, setDealerResults] = useState<{ dealerId: string; name: string }[]>([]);
    const [dealerLookupMsg, setDealerLookupMsg] = useState<string | null>(null);
    const [dealerLookupLoading, setDealerLookupLoading] = useState(false);

    useEffect(() => {
        let alive = true;
        fetch('/api/leads/dealer-lookup', { cache: 'no-store' })
            .then((r) => { if (alive && r.ok) setPushEligible(true); })
            .catch(() => { /* not eligible */ });
        return () => { alive = false; };
    }, []);

    const dealerFinanceOnly = isFinanceMethod(formData.payment_method);
    useEffect(() => {
        setDealerResults([]);
        setDealerLookupMsg(null);
        const q = dealerQuery.trim();
        if (!pushEligible || !q || dealerMatch) return;
        const digits = q.replace(/\D/g, '');
        const looksLikeMobile = /^[\d\s+()-]+$/.test(q);
        if (looksLikeMobile && digits.length < 10) { setDealerLookupMsg('Keep typing — a mobile needs 10 digits'); return; }
        if (!looksLikeMobile && q.length < 2) return;
        let alive = true;
        setDealerLookupLoading(true);
        const t = setTimeout(async () => {
            try {
                const finance = dealerFinanceOnly ? '&finance=1' : '';
                const r = await fetch(`/api/leads/dealer-lookup?q=${encodeURIComponent(looksLikeMobile ? digits : q)}${finance}`, { cache: 'no-store' });
                const j = await r.json().catch(() => null);
                if (!alive) return;
                const found: { dealerId: string; name: string }[] = j?.success ? j.data?.dealers ?? [] : [];
                if (found.length) setDealerResults(found);
                else setDealerLookupMsg(
                    j?.error?.message
                    || (dealerFinanceOnly ? 'No finance-enabled dealer matches' : looksLikeMobile ? 'No active dealer with this number' : 'No active dealer matches this name'),
                );
            } catch {
                if (alive) setDealerLookupMsg('Could not look up the dealer. Try again.');
            } finally {
                if (alive) setDealerLookupLoading(false);
            }
        }, 400);
        return () => { alive = false; clearTimeout(t); setDealerLookupLoading(false); };
    }, [dealerQuery, dealerMatch, dealerFinanceOnly, pushEligible]);

    const clearDealerPick = () => { setDealerMatch(null); setDealerQuery(''); setDealerResults([]); setDealerLookupMsg(null); };

    // E-390 — Battery Pool diagram 1: the dealers the iTarang sales person
    // linked to this login owns (Account ownership). One → pre-picked; several
    // → quick-pick buttons. Every pick goes to the iTarang admin's dealer check.
    const [myDealers, setMyDealers] = useState<{ dealerId: string; name: string }[]>([]);
    const myDealersAutoPicked = useRef(false);
    useEffect(() => {
        if (!pushEligible) return;
        let alive = true;
        const finance = dealerFinanceOnly ? '?finance=1' : '';
        fetch(`/api/leads/my-dealers${finance}`, { cache: 'no-store' })
            .then((r) => r.json())
            .then((j) => {
                if (!alive || !j?.success) return;
                const list: { dealerId: string; name: string }[] = j.data?.dealers ?? [];
                setMyDealers(list);
                if (list.length === 1 && !myDealersAutoPicked.current) {
                    myDealersAutoPicked.current = true;
                    setDealerMatch((cur) => cur ?? list[0]);
                }
            })
            .catch(() => { /* no list */ });
        return () => { alive = false; };
    }, [pushEligible, dealerFinanceOnly]);

    // ─── Draft Init ─────────────────────────────────────────────────────────

    // The lead-create API uses two error shapes:
    //   errorResponse → { error: { message } }
    //   gateError     → { error: '<CODE>', message }   (e.g. DEALER_NOT_ACTIVE)
    // Read both so structured gate errors surface their human message instead
    // of falling back to a generic "retry" string.
    const readApiError = (r: any, fallback: string) =>
        r?.error?.message || r?.message || (typeof r?.error === 'string' ? r.error : null) || fallback;

    const initDraft = async (fresh = false) => {
        setInitLoading(true);
        setApiError(null);
        try {
            const res = await fetch('/api/leads/create', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ initializeDraft: true, fresh })
            });
            const result = await res.json();
            if (result.success) {
                setLeadId(result.data.leadId);
                setReferenceId(result.data.referenceId);
                if (result.data.formData && !fresh) {
                    const fd = normalizeLoadedPhones(result.data.formData);
                    const hasData = fd.full_name || fd.phone || fd.dob || fd.father_or_husband_name;
                    if (hasData && result.data.resumed) {
                        setHasDraft(true);
                        setShowDraftPrompt(true);
                        setFormData((prev: any) => ({ ...prev, ...fd }));
                        setLastSaved('Draft resumed');
                    } else {
                        setFormData((prev: any) => ({ ...prev, ...fd }));
                    }
                }
            } else {
                setApiError(readApiError(result, 'Couldn\'t start the form. Try again.'));
            }
        } catch {
            setApiError('Connection lost. Please try again.');
        } finally {
            setInitLoading(false);
        }
    };

    const handleStartFresh = async () => {
        setShowDraftPrompt(false);
        setFormData(emptyFormData);
        setLeadId(null);
        setReferenceId(null);
        setIsModified(false);
        setAdditionalProducts([]);
        await initDraft(true);
    };

    // Load an existing lead by id (edit mode) — bypasses the draft system.
    const loadExistingLead = async (id: string) => {
        setInitLoading(true);
        setApiError(null);
        try {
            const res = await fetch(`/api/dealer/leads/${id}`);
            const result = await res.json();
            if (result.success) {
                setLeadId(result.data.leadId);
                setReferenceId(result.data.referenceId);
                setFormData((prev: any) => ({ ...prev, ...normalizeLoadedPhones(result.data.formData) }));
                setAdditionalProducts(result.data.additional_products ?? []);
                setLoadedVersion(result.data.updatedAt ?? null);
                setLastSaved('Loaded for editing');
            } else {
                setApiError(readApiError(result, 'Could not load lead.'));
            }
        } catch {
            setApiError('Could not load lead.');
        } finally {
            setInitLoading(false);
        }
    };

    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const fresh = params.get('fresh') === 'true';
        const idParam = params.get('id');
        if (idParam) {
            loadExistingLead(idParam);
            return;
        }
        initDraft(fresh);
    }, []);

    useEffect(() => {
        if (prefillName || prefillPhone) {
            setFormData((prev: any) => ({
                ...prev,
                full_name: prefillName || prev.full_name,
                phone: prefillPhone || prev.phone,
            }));
        }
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // Categories & products are fetched inside <ProductSelector>, scoped to the
    // chosen asset kind — see the Product Details card below.

    // ─── Field Handlers ─────────────────────────────────────────────────────

    const updateField = (field: string, value: any) => {
        let fin = value;
        if (['full_name', 'father_or_husband_name', 'vehicle_owner_name'].includes(field)) {
            // Strip digits and other non-name characters; allow letters, spaces, dots, apostrophes, hyphens
            const lettersOnly = String(value ?? '').replace(/[^A-Za-z\s.'-]/g, '');
            fin = lettersOnly.split(' ').map((s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '')).join(' ');
        }
        if (['phone', 'vehicle_owner_phone'].includes(field)) {
            // Strip all non-digits and cap at 10
            fin = String(value ?? '').replace(/\D/g, '').slice(0, 10);
        }
        if (field === 'vehicle_rc') fin = value.toUpperCase();

        setFormData((prev: any) => {
            const next = { ...prev, [field]: fin };
            if (field === 'is_current_same' && fin) next.permanent_address = next.current_address;
            if (field === 'current_address' && next.is_current_same) next.permanent_address = fin;
            return next;
        });
        setIsModified(true);
        if (errors[field]) setErrors(prev => { const n = { ...prev }; delete n[field]; return n; });
    };

    const handlePhoneBlur = async () => {
        if (!formData.phone || formData.phone.length < 10) return;
        try {
            const res = await fetch(`/api/leads/check-duplicate?phone=${encodeURIComponent(formData.phone)}`);
            const data = await res.json();
            setDuplicateMatch(data.success && data.data.length > 0 ? data.data[0] : null);
        } catch { /* ignore */ }
    };

    const handleOCRResult = (data: any) => {
        if (data.full_name) updateField('full_name', data.full_name);
        if (data.father_or_husband_name) updateField('father_or_husband_name', data.father_or_husband_name);
        if (data.phone) updateField('phone', data.phone);
        if (data.dob) updateField('dob', data.dob);
        if (data.current_address) updateField('current_address', data.current_address);
        if (data.permanent_address) updateField('permanent_address', data.permanent_address);
    };

    // ─── Validation ─────────────────────────────────────────────────────────

    const calculateAge = (dob: string) => {
        if (!dob) return 0;
        const birthDate = new Date(dob);
        const today = new Date();
        let age = today.getFullYear() - birthDate.getFullYear();
        const m = today.getMonth() - birthDate.getMonth();
        if (m < 0 || (m === 0 && today.getDate() < birthDate.getDate())) age--;
        return age;
    };

    const validate = () => {
        const e: Record<string, string> = {};
        const finFlow = isFinanceMethod(formData.payment_method);

        const nameRegex = /^[A-Za-z\s.'-]+$/;
        const phoneRegex = /^[0-9]{10}$/;

        if (!formData.full_name || formData.full_name.trim().length < 2) e.full_name = 'Minimum 2 characters required';
        else if (!nameRegex.test(formData.full_name.trim())) e.full_name = 'Only letters allowed';

        if (finFlow && !formData.father_or_husband_name?.trim()) e.father_or_husband_name = 'Required for finance cases';
        else if (formData.father_or_husband_name?.trim() && !nameRegex.test(formData.father_or_husband_name.trim())) e.father_or_husband_name = 'Only letters allowed';

        if (!formData.phone) e.phone = 'Phone is required';
        else if (!phoneRegex.test(formData.phone)) e.phone = 'Must be exactly 10 digits';

        // Email — optional. Only validated when the dealer actually fills it in.
        // It still doubles as the Digio e-sign signer id, so the agreement /
        // consent routes ask for it later if a finance lead reaches e-sign
        // without one.
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (formData.email?.trim() && !emailRegex.test(formData.email.trim())) {
            e.email = 'Enter a valid email address';
        }

        if (!formData.dob) e.dob = 'Required';
        else if (calculateAge(formData.dob) < 18) e.dob = 'Must be 18+';
        if (!formData.product_category_id) e.product_category_id = 'Required';
        if (!formData.primary_product_id) e.primary_product_id = 'Required';
        if (!formData.current_address || formData.current_address.trim().length < 20) e.current_address = 'Minimum 20 characters required';
        if (formData.permanent_address && formData.permanent_address.trim().length < 20) e.permanent_address = 'Minimum 20 characters required';

        // State + City — mandatory for every lead. Also feed the BRE's Section G
        // geo match: without them, every product with active_locations passes
        // vacuously (the matcher treats a null customer attr as a wildcard).
        if (!formData.state) e.state = 'State is required';
        if (!formData.city) e.city = 'City is required';

        // Addendum §3.2, §3.3 — these three remain finance-only.
        // resident_status drives the BRE's Owned/Rented housing-variant match.
        if (finFlow) {
            if (!formData.resident_status) e.resident_status = 'Required for finance cases';
            if (formData.has_health_insurance === null || formData.has_health_insurance === undefined) {
                e.has_health_insurance = 'Required for finance cases';
            }
            if (formData.has_life_insurance === null || formData.has_life_insurance === undefined) {
                e.has_life_insurance = 'Required for finance cases';
            }
        }

        const isVehicle = formData.is_vehicle_category;
        if (isVehicle && !formData.vehicle_rc?.trim()) e.vehicle_rc = 'Required';
        if (isVehicle && formData.vehicle_rc?.trim()) {
            if (!formData.vehicle_ownership) e.vehicle_ownership = 'Required';
            if (!formData.vehicle_owner_name?.trim()) e.vehicle_owner_name = 'Required';
            else if (!nameRegex.test(formData.vehicle_owner_name.trim())) e.vehicle_owner_name = 'Only letters allowed';
            if (!formData.vehicle_owner_phone?.trim()) e.vehicle_owner_phone = 'Required';
            else if (!phoneRegex.test(formData.vehicle_owner_phone)) e.vehicle_owner_phone = 'Must be exactly 10 digits';
        }

        setErrors(e);
        return e;
    };

    // ─── Submit ─────────────────────────────────────────────────────────────

    const commitStep = () => {
        if (!leadId) { setApiError('The form didn\'t load. Refresh the page.'); return; }
        const errs = validate();
        if (Object.keys(errs).length > 0) {
            // Popup: name the missing/invalid fields in form order.
            const missing = Object.keys(FIELD_LABELS).filter((k) => errs[k]);
            const labels = missing.map((k) => FIELD_LABELS[k]);
            setApiError(
                labels.length
                    ? `Please complete ${labels.length} required field${labels.length > 1 ? 's' : ''}: ${labels.join(', ')}.`
                    : 'Please fix the highlighted fields before creating the lead.',
            );
            // Direction: jump to the first field with an error. The inline error
            // markers (`p.text-red-500.font-bold`) render in DOM = visual order,
            // so the first match is the topmost missing field. Defer one tick so
            // the just-set errors have painted before we query for them.
            setTimeout(() => {
                const marker = document.querySelector('main p.font-bold.text-red-500');
                const box = marker?.closest('div');
                box?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                (box?.querySelector('input, select, textarea') as HTMLElement | null)?.focus({ preventScroll: true });
            }, 60);
            return;
        }
        // ID 33 — typed text in the dealer search must end in a picked dealer.
        if (pushEligible && dealerQuery.trim() && !dealerMatch) {
            setApiError('Pick a dealer from the list, or clear the search. If you clear it, the lead stays with iTarang House.');
            return;
        }
        setShowConfirm(true);
    };

    const handleFinalConfirm = async () => {
        setShowConfirm(false);
        setLoading(true);
        const leadScoreMap: Record<string, number> = { hot: 90, warm: 60, cold: 30 };

        try {
            const res = await fetch('/api/leads/create', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ...formData,
                    leadId,
                    commitStep: true,
                    expected_updated_at: loadedVersion ?? undefined,
                    lead_score: leadScoreMap[formData.interest_level] || 30,
                    additional_products: additionalProducts.filter(p => p.product_id),
                    // ID 33 — only sent once a dealer was picked from the search.
                    push_to_dealer_id: pushEligible && dealerMatch ? dealerMatch.dealerId : undefined,
                })
            });
            const result = await res.json();

            if (result.success) {
                const { leadId: updatedLeadId } = result.data;
                if (fromScraped && updatedLeadId) {
                    fetch(`/api/scraper/leads/${fromScraped}/convert`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ converted_lead_id: updatedLeadId }),
                    }).catch(console.error);
                }

                // Post-Step-1 routing matrix (BRD §2.1):
                //                        Non-Cash (finance)        Cash
                //   Hot                  → Step 2 (KYC)            → Step 4 (Product Selection)
                //   Warm / Cold          → exit to Lead List       → exit to Lead List (cash flag stored, no Step 4 yet)
                const isHot = formData.interest_level === 'hot';
                const cash = isCashMethod(formData.payment_method);
                const finance = isFinanceMethod(formData.payment_method);

                if (isHot && cash && updatedLeadId) {
                    router.push(`/dealer-portal/leads/${updatedLeadId}/product-selection`);
                } else if (isHot && finance && updatedLeadId) {
                    router.push(`/dealer-portal/leads/${updatedLeadId}/kyc`);
                } else {
                    router.push('/dealer-portal/leads');
                }
            } else {
                const details = result.error?.details?.map((d: any) => `${d.path}: ${d.message}`).join(', ');
                setApiError(details ? `Some details are wrong: ${details}` : readApiError(result, 'Something went wrong. Try again.'));
            }
        } catch {
            setApiError('Connection failed. Please retry.');
        } finally {
            setLoading(false);
        }
    };

    // Save the current Step-1 progress as a draft without committing. No strict
    // validation — the dealer can resume later from "My Drafts".
    const handleSaveDraft = async () => {
        if (!leadId) { setApiError('The form didn\'t load. Refresh the page.'); return; }
        setSavingDraft(true);
        setApiError(null);
        try {
            const res = await fetch('/api/leads/create', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ...formData,
                    leadId,
                    saveDraft: true,
                    expected_updated_at: loadedVersion ?? undefined,
                    additional_products: additionalProducts.filter(p => p.product_id),
                })
            });
            const result = await res.json();
            if (result.success) {
                setIsModified(false);
                if (result.data?.updatedAt) setLoadedVersion(result.data.updatedAt);
                setLastSaved(`Draft saved ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
            } else {
                setApiError(readApiError(result, 'Could not save draft. Please try again.'));
            }
        } catch {
            setApiError('Connection failed. Could not save draft.');
        } finally {
            setSavingDraft(false);
        }
    };

    const handleCancel = async () => {
        if (!isModified) { router.push('/dealer-portal'); return; }
        const ok = await confirmDialog({
            title: 'Discard draft?',
            message: 'Your unsaved changes to this lead will be lost.',
            confirmText: 'Discard',
            variant: 'danger',
        });
        if (ok) {
            if (leadId) await fetch(`/api/leads/draft/${leadId}`, { method: 'DELETE' }).catch(() => {});
            router.push('/dealer-portal');
        }
    };

    // ─── Loading States ─────────────────────────────────────────────────────

    if (initLoading) return <FullPageLoader />;

    if (!leadId && apiError) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-[#F8F9FB]">
                <div className="text-center space-y-4">
                    <AlertCircle className="w-12 h-12 text-red-500 mx-auto" />
                    <p className="text-red-600 font-medium">{apiError}</p>
                    <button onClick={() => initDraft()} className="px-6 py-2 bg-[#1D4ED8] text-white rounded-lg hover:bg-[#1E40AF]">Retry</button>
                </div>
            </div>
        );
    }

    const isVehicleCategory = formData.is_vehicle_category;
    const finFlow = isFinanceMethod(formData.payment_method);
    const cashFlow = isCashMethod(formData.payment_method);
    const isHotLead = formData.interest_level === 'hot';
    const willGoToKyc = isHotLead && finFlow;          // Step 2
    const willGoToProductSelection = isHotLead && cashFlow; // Step 4
    const willStayAtStep1 = !isHotLead;                // Warm/Cold — parked at Step 1

    return (
        // -mx-6 cancels the dashboard layout's mobile p-6 so cards run edge-to-edge
        // on phones; reverts at sm+ (desktop/tablet unchanged).
        <div className="min-h-screen bg-[#F8F9FB] -mx-6 sm:mx-0">
            {/* Draft Resume Modal */}
            {showDraftPrompt && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm">
                    <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full mx-4 p-6 space-y-4">
                        <h3 className="text-lg font-bold text-gray-900">Resume your draft?</h3>
                        <p className="text-sm text-gray-600">You have an unsaved lead draft. Would you like to continue where you left off?</p>
                        <div className="flex gap-3">
                            <button onClick={handleStartFresh} className="flex-1 px-4 py-2.5 border border-gray-300 rounded-xl font-medium text-gray-700 hover:bg-gray-50">Start Fresh</button>
                            <button onClick={() => setShowDraftPrompt(false)} className="flex-1 px-4 py-2.5 bg-[#1D4ED8] text-white rounded-xl font-medium hover:bg-[#1E40AF]">Resume Draft</button>
                        </div>
                    </div>
                </div>
            )}

            {/* Confirmation Modal */}
            {showConfirm && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm">
                    <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full mx-4 overflow-hidden">
                        {/* Header gradient */}
                        <div className="bg-gradient-to-r from-[#0047AB] to-[#1D4ED8] px-6 py-5">
                            <div className="flex items-center gap-3">
                                <div className="w-10 h-10 bg-white/20 rounded-xl flex items-center justify-center">
                                    <UserPlus className="w-5 h-5 text-white" />
                                </div>
                                <div>
                                    <h3 className="text-lg font-bold text-white">Create this lead?</h3>
                                    <p className="text-blue-100 text-xs mt-0.5">Reference: {referenceId || 'Generating...'}</p>
                                </div>
                            </div>
                        </div>

                        {/* Body */}
                        <div className="px-6 py-5 space-y-4">
                            {/* Summary card */}
                            <div className="bg-gray-50 border border-gray-100 rounded-xl p-4 space-y-2.5">
                                {formData.full_name && (
                                    <div className="flex justify-between items-center">
                                        <span className="text-xs text-gray-500 font-medium">Customer</span>
                                        <span className="text-sm font-semibold text-gray-900">{formData.full_name}</span>
                                    </div>
                                )}
                                {formData.phone && (
                                    <div className="flex justify-between items-center">
                                        <span className="text-xs text-gray-500 font-medium">Phone</span>
                                        <span className="text-sm font-semibold text-gray-900">{formData.phone}</span>
                                    </div>
                                )}
                                {formData.asset_model && (
                                    <div className="flex justify-between items-center">
                                        <span className="text-xs text-gray-500 font-medium">Product</span>
                                        <span className="text-sm font-semibold text-gray-900">{formData.product_name || formData.asset_model}</span>
                                    </div>
                                )}
                                {pushEligible && (
                                    <div className="flex justify-between items-center">
                                        <span className="text-xs text-gray-500 font-medium">Dealer</span>
                                        <span className="text-sm font-semibold text-gray-900">{dealerMatch ? dealerMatch.name : 'iTarang House'}</span>
                                    </div>
                                )}
                                {formData.payment_method && (
                                    <div className="flex justify-between items-center">
                                        <span className="text-xs text-gray-500 font-medium">Payment</span>
                                        <span className="text-sm font-semibold text-gray-900 capitalize">{formData.payment_method?.replace(/_/g, ' ')}</span>
                                    </div>
                                )}
                            </div>

                            {/* Next step info */}
                            <div className={`flex items-start gap-3 p-3 rounded-xl border ${
                                willGoToKyc
                                    ? 'bg-emerald-50 border-emerald-200'
                                    : willGoToProductSelection
                                    ? 'bg-violet-50 border-violet-200'
                                    : 'bg-blue-50 border-blue-200'
                            }`}>
                                <ShieldCheck className={`w-4 h-4 mt-0.5 flex-shrink-0 ${
                                    willGoToKyc ? 'text-emerald-600' : willGoToProductSelection ? 'text-violet-600' : 'text-blue-600'
                                }`} />
                                <p className={`text-xs leading-relaxed ${
                                    willGoToKyc ? 'text-emerald-700' : willGoToProductSelection ? 'text-violet-700' : 'text-blue-700'
                                }`}>
                                    {willGoToKyc
                                        ? 'Next, you\'ll go to KYC (step 2).'
                                        : willGoToProductSelection
                                        ? <>Next, you&apos;ll go to product selection (step 4). <InfoTip>Cash sales don&apos;t need KYC.</InfoTip></>
                                        : <>We&apos;ll save the lead at step 1. <InfoTip>You can continue it later from your lead list.</InfoTip></>}
                                </p>
                            </div>
                        </div>

                        {/* Footer */}
                        <div className="px-6 pb-5 flex gap-3">
                            <button
                                onClick={() => setShowConfirm(false)}
                                className="flex-1 px-4 py-3 border-2 border-gray-200 rounded-xl font-semibold text-sm text-gray-600 hover:bg-gray-50 hover:border-gray-300 transition-all"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleFinalConfirm}
                                disabled={loading}
                                className="flex-1 px-4 py-3 bg-gradient-to-r from-[#0047AB] to-[#1D4ED8] text-white rounded-xl font-semibold text-sm hover:from-[#003580] hover:to-[#1E40AF] transition-all disabled:opacity-50 flex items-center justify-center gap-2 shadow-lg shadow-blue-500/25"
                            >
                                {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowRight className="w-4 h-4" />}
                                {loading ? 'Creating...' : 'Create Lead'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Help Modal */}
            {showHelp && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm">
                    <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full mx-4 p-6 space-y-4">
                        <div className="flex justify-between items-start">
                            <h3 className="text-lg font-bold text-gray-900">Help — Step 1</h3>
                            <button onClick={() => setShowHelp(false)} className="p-1 hover:bg-gray-100 rounded-lg"><X className="w-5 h-5" /></button>
                        </div>
                        <div className="text-sm text-gray-600 space-y-3">
                            <p><strong>Required fields</strong> are marked with a red asterisk (*). Father/Husband Name becomes required for finance cases.</p>
                            <p><strong>Phone</strong> must be a valid 10-digit Indian mobile number. Duplicates are flagged but allowed.</p>
                            <p><strong>Product Category</strong> determines available products and whether vehicle details are shown.</p>
                            <p><strong>Hot leads</strong> with finance will proceed directly to KYC. Warm/Cold leads are saved for later follow-up.</p>
                        </div>
                    </div>
                </div>
            )}

            {/* OCR Modal */}
            <OCRModal open={showOCR} onClose={() => setShowOCR(false)} onResult={handleOCRResult} />

            <div className="max-w-[1600px] mx-auto px-0 sm:px-6 lg:px-10 py-8 pb-28">
                {/* Header */}
                <ProgressHeader
                    title="Create lead"
                    subtitle={`Lead ID: ${referenceId || '#IT-XXXX-XXXXXXX'}`}
                    step={1}
                    onBack={() => router.back()}
                    rightAction={
                        // On mobile these stack full-width below the step row (per
                        // the mockup); on desktop they sit inline as before. The Info
                        // icon is desktop-only to keep the mobile header to two clean
                        // action buttons. Colors unchanged.
                        <div className="flex flex-col w-full gap-2 sm:flex-row sm:w-auto sm:items-center sm:gap-3">
                            <button onClick={() => setShowHelp(true)} className="hidden sm:block p-2 text-gray-400 hover:text-gray-600">
                                <Info className="w-5 h-5" />
                            </button>
                            <button
                                onClick={() => setShowOCR(true)}
                                className="w-full justify-center sm:w-auto flex items-center gap-2 px-5 py-2.5 bg-white border border-gray-200 rounded-xl font-bold text-sm text-gray-800 shadow-sm hover:border-[#1D4ED8] hover:text-[#1D4ED8] transition-all"
                            >
                                <Scan className="w-4 h-4" /> Auto-fill from ID
                            </button>
                            <div className="w-full sm:w-auto [&>div]:w-full sm:[&>div]:w-auto [&_button]:w-full [&_button]:justify-center sm:[&_button]:w-auto">
                                <DigilockerKycButton
                                    leadId={leadId}
                                    phone={formData.phone}
                                    onResult={handleOCRResult}
                                />
                            </div>
                        </div>
                    }
                />

                {/* Error & Duplicate Banners */}
                <ErrorBanner message={apiError} onDismiss={() => setApiError(null)} />
                {/* ID 183 (21 Oct): "being worked by" on an existing file. */}
                {editLeadId && <LeadWorkNote leadId={editLeadId} />}

                {duplicateMatch && (
                    <div className="mb-6 bg-amber-50 border border-amber-200 p-4 rounded-xl flex items-start justify-between gap-4">
                        <div>
                            <p className="text-sm font-semibold text-amber-800">A lead with this phone number already exists</p>
                            <p className="text-xs text-amber-700 mt-1">
                                Existing lead: {duplicateMatch.owner_name || duplicateMatch.full_name || 'Unknown'} ({duplicateMatch.id || 'N/A'})
                            </p>
                        </div>
                        <button onClick={() => router.push(`/dealer-portal/leads?new=${duplicateMatch.id}`)} className="px-3 py-2 rounded-lg bg-white border border-amber-300 text-xs font-bold text-amber-700 hover:bg-amber-100">
                            View Existing Lead
                        </button>
                    </div>
                )}

                <main className="grid grid-cols-1 gap-4 sm:gap-6">
                    {/* ─── Personal Information ──────────────────────────── */}
                    <SectionCard title="Personal Information">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-12 gap-y-4 sm:gap-y-6">
                            <InputField label="Full Name" value={formData.full_name} onChange={v => updateField('full_name', v)} error={errors.full_name} placeholder="Vijay Sharma" required />
                            <InputField label={`Father/Husband Name${finFlow ? '' : ''}`} value={formData.father_or_husband_name} onChange={v => updateField('father_or_husband_name', v)} error={errors.father_or_husband_name} placeholder="Richard Doe" required={finFlow} />

                            <div className="space-y-2">
                                <label className="text-sm font-bold text-gray-900 px-1">Date of Birth <span className="text-red-500">*</span></label>
                                <DatePicker value={formData.dob ?? ''} onChange={(v: string) => updateField('dob', v)} minAge={18} error={!!errors.dob} />
                                {errors.dob && <p className="text-[10px] text-red-500 font-bold px-1">{errors.dob}</p>}
                            </div>

                            <InputField label="Phone Number" value={formData.phone} onChange={v => updateField('phone', v)} onBlur={handlePhoneBlur} error={errors.phone} placeholder="9876543210" required inputMode="numeric" maxLength={10} />

                            {/* Customer email — optional. Still the signer identifier for
                                the Digio loan-agreement e-sign (§11.3), so finance leads
                                are asked for it at that step if it was left blank here. */}
                            <InputField label="Email Address" value={formData.email} onChange={v => updateField('email', v)} error={errors.email} placeholder="customer@example.com (optional)" inputMode="email" type="email" />

                            <div className="md:col-span-2">
                                <TextAreaField label="Current Address" value={formData.current_address} onChange={v => updateField('current_address', v)} error={errors.current_address} placeholder="123, Main Street, City, State - 123456" required />
                            </div>

                            {/* State + City — mandatory for every lead. Sit directly
                                after Current Address (the address they qualify) and
                                feed the BRE's Section G geo match. Source is
                                `country-state-city` so the string matches what NBFCs
                                declare on nbfc_loan_products.active_locations. */}
                            <SelectField
                                label="State"
                                value={formData.state}
                                onChange={(v) => {
                                    updateField('state', v);
                                    // Reset city when state changes — city list is state-scoped.
                                    if (v !== formData.state) updateField('city', '');
                                }}
                                options={indiaLocations.states.map((s) => ({
                                    value: s.name,
                                    label: s.name,
                                }))}
                                error={errors.state}
                                placeholder={indiaLocations.loaded ? 'Select state' : 'Loading states…'}
                                required
                                disabled={!indiaLocations.loaded}
                            />
                            <SelectField
                                label="City"
                                value={formData.city}
                                onChange={(v) => updateField('city', v)}
                                options={(() => {
                                    const iso = indiaLocations.states.find(
                                        (s) => s.name === formData.state,
                                    )?.isoCode;
                                    if (!iso) return [];
                                    const seen = new Set<string>();
                                    return indiaLocations.getCitiesOfState(iso)
                                        .filter((c) => {
                                            if (seen.has(c.name)) return false;
                                            seen.add(c.name);
                                            return true;
                                        })
                                        .map((c) => ({ value: c.name, label: c.name }));
                                })()}
                                error={errors.city}
                                placeholder={formData.state ? 'Select city' : 'Pick a state first'}
                                required
                                disabled={!formData.state}
                            />

                            <div className="md:col-span-2 space-y-2">
                                <div className="flex items-center justify-between px-1">
                                    <label className="text-sm font-bold text-gray-900">Permanent Address</label>
                                    <label className="flex items-center gap-2 cursor-pointer group">
                                        <input
                                            type="checkbox"
                                            checked={formData.is_current_same}
                                            onChange={e => updateField('is_current_same', e.target.checked)}
                                            className="w-4 h-4 rounded border-gray-300 text-[#0047AB] focus:ring-[#0047AB]"
                                        />
                                        <span className="text-xs font-medium text-gray-600">Same as current address</span>
                                    </label>
                                </div>
                                <textarea
                                    value={formData.permanent_address ?? ''}
                                    disabled={formData.is_current_same}
                                    onChange={e => updateField('permanent_address', e.target.value)}
                                    placeholder="123, Main Street, City, State - 123456"
                                    rows={2}
                                    className={`w-full px-4 py-3 bg-white border-2 rounded-xl outline-none transition-all text-sm placeholder-gray-400 resize-none ${
                                        formData.is_current_same ? 'bg-gray-50 border-[#F5F5F5] text-gray-400' :
                                        errors.permanent_address ? 'border-red-400' :
                                        'border-[#EBEBEB] focus:border-[#1D4ED8] focus:ring-4 focus:ring-blue-50/50'
                                    }`}
                                />
                                {errors.permanent_address && <p className="text-[10px] text-red-500 font-bold px-1">{errors.permanent_address}</p>}
                            </div>
                        </div>
                    </SectionCard>

                    {/* ─── Product Details + Vehicle Details (side by side) ─ */}
                    <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
                        {/* Product Details */}
                        <div className="lg:col-span-2">
                            <SectionCard title="Product Details">
                                <div className="space-y-6">
                                    {/* Primary product — 3-level cascade: Asset Type → Category → Product. */}
                                    <ProductSelector
                                        showSerials
                                        value={{
                                            asset_type: formData.asset_type ?? '',
                                            category_id: formData.product_category_id ?? '',
                                            category_slug: formData.asset_model ?? '',
                                            category_name: formData.asset_model_label ?? '',
                                            is_vehicle_category: !!formData.is_vehicle_category,
                                            product_id: formData.primary_product_id ?? '',
                                            product_name: formData.product_name ?? '',
                                        }}
                                        onChange={v => {
                                            setFormData((p: typeof formData) => ({
                                                ...p,
                                                asset_type: v.asset_type,
                                                product_category_id: v.category_id,
                                                asset_model: v.category_slug,
                                                asset_model_label: v.category_name,
                                                is_vehicle_category: v.is_vehicle_category,
                                                primary_product_id: v.product_id,
                                                product_name: v.product_name,
                                            }));
                                            setErrors(prev => {
                                                const n = { ...prev };
                                                delete n.product_category_id;
                                                delete n.primary_product_id;
                                                return n;
                                            });
                                            setIsModified(true);
                                        }}
                                        errors={{ category: errors.product_category_id, product: errors.primary_product_id }}
                                        onOrderFromOem={() => router.push('/dealer-portal/oem-orders/new')}
                                    />

                                    {/* Additional products — each row is its own independent cascade. */}
                                    {additionalProducts.map((ap, idx) => (
                                        <ProductSelector
                                            key={idx}
                                            label={`Additional Product ${idx + 1}`}
                                            value={ap}
                                            onChange={v => {
                                                setAdditionalProducts(prev => prev.map((row, i) => (i === idx ? v : row)));
                                                setIsModified(true);
                                            }}
                                            onRemove={() => {
                                                setAdditionalProducts(prev => prev.filter((_, i) => i !== idx));
                                                setIsModified(true);
                                            }}
                                        />
                                    ))}

                                    <button
                                        type="button"
                                        onClick={() => {
                                            setAdditionalProducts(prev => [...prev, { ...EMPTY_PRODUCT_SELECTION }]);
                                            setIsModified(true);
                                        }}
                                        className="flex items-center gap-2 text-sm font-bold text-[#0047AB] hover:text-[#003580] transition-colors px-1"
                                    >
                                        <Plus className="w-4 h-4" /> Add Another Product
                                    </button>
                                </div>
                            </SectionCard>
                        </div>

                        {/* Vehicle Details */}
                        <div className="lg:col-span-3">
                            <SectionCard title={isVehicleCategory ? 'Vehicle Details' : 'Vehicle Details'}>
                                {!isVehicleCategory && (
                                    <p className="text-sm text-gray-400 font-medium px-1 mb-4">Vehicle details are only applicable for 2W/3W/4W categories.</p>
                                )}
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4 sm:gap-y-6">
                                    <InputField label={`Vehicle Reg. Number${isVehicleCategory ? ' *' : ''}`} value={formData.vehicle_rc} onChange={v => updateField('vehicle_rc', v)} placeholder="HR 35 A 78989" error={errors.vehicle_rc} />
                                    <SelectField
                                        label={`Vehicle Ownership${formData.vehicle_rc?.trim() ? ' *' : ''}`}
                                        value={formData.vehicle_ownership}
                                        onChange={v => updateField('vehicle_ownership', v)}
                                        options={VEHICLE_OWNERSHIP_OPTIONS.map(o => ({ value: o.label, label: o.label }))}
                                        placeholder="Select ownership"
                                        error={errors.vehicle_ownership}
                                    />
                                    <InputField label={`Owner Full Name${formData.vehicle_rc?.trim() ? ' *' : ''}`} value={formData.vehicle_owner_name} onChange={v => updateField('vehicle_owner_name', v)} placeholder="Vijay Sharma" error={errors.vehicle_owner_name} />
                                    <InputField label={`Owner Phone${formData.vehicle_rc?.trim() ? ' *' : ''}`} value={formData.vehicle_owner_phone} onChange={v => updateField('vehicle_owner_phone', v)} placeholder="9876543210" error={errors.vehicle_owner_phone} inputMode="numeric" maxLength={10} />
                                </div>
                                {formData.vehicle_rc?.trim() && (
                                    <div className="mt-4 px-3 py-2 bg-blue-50 border border-blue-100 rounded-lg">
                                        <p className="text-xs font-medium text-blue-700">You&apos;ve entered vehicle details. Ownership, Owner Name, and Owner Phone are now required.</p>
                                    </div>
                                )}
                            </SectionCard>
                        </div>
                    </div>

                    {/* ─── Lead Classification ───────────────────────────── */}
                    <SectionCard title="Lead Classification">
                        <div className="space-y-6">
                            <div>
                                <label className="text-sm font-bold text-gray-900 px-1 mb-3 block">Lead Interest Level</label>
                                <div className="flex bg-[#F1F3F5] rounded-[14px] p-1.5">
                                    {INTEREST_LEVELS.map(lvl => (
                                        <button
                                            key={lvl.value}
                                            onClick={() => updateField('interest_level', lvl.value)}
                                            className={`flex-1 py-3 text-sm font-bold rounded-[10px] transition-all capitalize tracking-tight ${
                                                formData.interest_level === lvl.value
                                                    ? 'bg-[#0047AB] text-white shadow-sm'
                                                    : 'text-gray-500 hover:text-gray-800'
                                            }`}
                                        >
                                            {lvl.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>
                    </SectionCard>

                    {/* ─── ID 33: submit for an onboarded dealer (iTarang team) ── */}
                    {pushEligible && (
                        <SectionCard title="Submitting for a dealer? (iTarang team)">
                            <div className="space-y-2">
                                {dealerMatch ? (
                                    <>
                                        <label className="block text-sm font-semibold text-gray-700">Dealer (optional)</label>
                                        <div className="flex items-center justify-between gap-2 px-4 py-2.5 border border-green-200 bg-green-50 rounded-xl">
                                            <div className="min-w-0">
                                                <p className="text-sm font-semibold text-green-800 truncate">{dealerMatch.name}</p>
                                                <p className="text-xs text-green-700">{dealerMatch.dealerId}</p>
                                            </div>
                                            <button type="button" onClick={clearDealerPick}
                                                className="text-xs font-semibold text-gray-600 hover:text-gray-900 shrink-0">
                                                Change
                                            </button>
                                        </div>
                                    </>
                                ) : (
                                    <>
                                    {myDealers.length > 0 && (
                                        <div className="space-y-1.5">
                                            <p className="text-xs font-semibold text-gray-600">Your dealers</p>
                                            <div className="flex flex-wrap gap-2">
                                                {myDealers.map((d) => (
                                                    <button key={d.dealerId} type="button"
                                                        onClick={() => { setDealerMatch(d); setDealerResults([]); setDealerQuery(''); }}
                                                        className="px-3 py-1.5 rounded-full border border-blue-200 bg-blue-50 text-xs font-semibold text-blue-800 hover:bg-blue-100">
                                                        {d.name}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                    <InputField
                                        label="Dealer (optional)"
                                        value={dealerQuery}
                                        onChange={(v) => setDealerQuery(v)}
                                        placeholder="Dealer company name or 10-digit mobile — leave blank for iTarang House"
                                        maxLength={80}
                                    />
                                    </>
                                )}
                                {dealerMatch ? (
                                    <p className="px-1 text-xs font-semibold text-emerald-700">
                                        This lead will be created under {dealerMatch.name}. It will show in their portal; you can still finish the KYC. The iTarang admin confirms the dealer before the file goes to a lender.
                                    </p>
                                ) : dealerLookupLoading ? (
                                    <p className="px-1 text-xs text-gray-500 flex items-center gap-1.5"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Searching dealers…</p>
                                ) : dealerResults.length ? (
                                    <ul className="max-h-56 overflow-y-auto border border-gray-200 rounded-xl divide-y divide-gray-100">
                                        {dealerResults.map((d) => (
                                            <li key={d.dealerId}>
                                                <button type="button" onClick={() => { setDealerMatch(d); setDealerResults([]); }}
                                                    className="w-full text-left px-4 py-2 hover:bg-gray-50">
                                                    <span className="block text-sm font-medium text-gray-900">{d.name}</span>
                                                    <span className="block text-xs text-gray-500">{d.dealerId}</span>
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                ) : dealerLookupMsg ? (
                                    <p className="px-1 text-xs font-semibold text-amber-700">
                                        {dealerLookupMsg}. Clear the search to keep this lead with iTarang House.
                                    </p>
                                ) : (
                                    <p className="px-1 text-xs text-gray-500">
                                        If the customer came through an onboarded dealer, type the dealer&apos;s company name or mobile and pick them from the list.
                                    </p>
                                )}
                            </div>
                        </SectionCard>
                    )}

                    {/* ─── Select Payment Method ─────────────────────────── */}
                    <SectionCard title="Select Payment Method">
                        <div className="space-y-4">
                            <div className="relative">
                                <select
                                    value={formData.payment_method}
                                    onChange={e => updateField('payment_method', e.target.value)}
                                    className="w-full h-11 px-4 pr-10 bg-white border-2 border-[#EBEBEB] rounded-xl outline-none appearance-none text-sm font-medium text-gray-900 focus:border-[#1D4ED8] transition-all"
                                >
                                    {paymentMethods.map(pm => (
                                        <option key={pm.value} value={pm.value}>{pm.label}</option>
                                    ))}
                                </select>
                                <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
                            </div>

                            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-1">
                                {paymentMethods.map(pm => (
                                    <label key={pm.value} className="flex items-center gap-2 cursor-pointer">
                                        <input
                                            type="radio"
                                            name="payment_method"
                                            checked={formData.payment_method === pm.value}
                                            onChange={() => updateField('payment_method', pm.value)}
                                            className="w-4 h-4 text-[#0047AB] border-gray-300 focus:ring-[#0047AB]"
                                        />
                                        <span className="text-sm font-medium text-gray-700">{pm.label}</span>
                                    </label>
                                ))}
                            </div>

                            {isFinanceMethod(formData.payment_method) && (
                                <div className="px-4 py-3 bg-amber-50 border border-amber-200 rounded-xl">
                                    <p className="text-xs font-medium text-amber-700">
                                        Finance selected. You&apos;ll need KYC documents in the next step.
                                    </p>
                                </div>
                            )}

                            <div className="px-4 py-3 bg-gray-50 rounded-xl border border-gray-100">
                                {formData.payment_method === 'cash' ? (
                                    <p className="text-xs font-medium text-gray-600">
                                        <span className="inline-block w-2 h-2 bg-green-500 rounded-full mr-2" />
                                        <strong>Cash:</strong> no KYC needed. The lead goes straight to product selection.
                                    </p>
                                ) : formData.interest_level === 'hot' ? (
                                    <p className="text-xs font-medium text-gray-600">
                                        <span className="inline-block w-2 h-2 bg-red-500 rounded-full mr-2" />
                                        <strong>Hot Lead:</strong> After creating, you will proceed directly to KYC (Step 2).
                                    </p>
                                ) : (
                                    <p className="text-xs font-medium text-gray-600">
                                        <span className={`inline-block w-2 h-2 ${formData.interest_level === 'warm' ? 'bg-amber-500' : 'bg-blue-400'} rounded-full mr-2`} />
                                        <strong>{formData.interest_level === 'warm' ? 'Warm' : 'Cold'} Lead:</strong> After creating, the lead will be saved and you will return to the leads list.
                                    </p>
                                )}
                            </div>
                        </div>
                    </SectionCard>

                    {/* ─── Additional Finance Details (Addendum §3.2, §3.3) ─
                        Resident status + existing insurance. Shown only for the
                        finance path and placed AFTER payment method, since that
                        choice is what makes these fields applicable. Feeds the
                        BRE's Owned/Rented housing-variant match at Product Selection. */}
                    {finFlow && (
                        <SectionCard title="Additional Finance Details">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-12 gap-y-4 sm:gap-y-6">
                                <div className="md:col-span-2 space-y-2">
                                    <label className="text-sm font-bold text-gray-900 px-1 block">
                                        Resident Status <span className="text-red-500">*</span>
                                    </label>
                                    <p className="text-xs text-gray-500 px-1">Does the customer own or rent their current residence?</p>
                                    <div className="flex bg-[#F1F3F5] rounded-[14px] p-1.5 mt-1">
                                        {[
                                            { value: 'owned', label: 'Owned' },
                                            { value: 'rented', label: 'Rented' },
                                        ].map((opt) => (
                                            <button
                                                key={opt.value}
                                                type="button"
                                                onClick={() => updateField('resident_status', opt.value)}
                                                className={`flex-1 py-3 text-sm font-bold rounded-[10px] transition-all tracking-tight ${
                                                    formData.resident_status === opt.value
                                                        ? 'bg-[#0047AB] text-white shadow-sm'
                                                        : 'text-gray-500 hover:text-gray-800'
                                                }`}
                                            >
                                                {opt.label}
                                            </button>
                                        ))}
                                    </div>
                                    {errors.resident_status && <p className="text-[10px] text-red-500 font-bold px-1">{errors.resident_status}</p>}
                                </div>

                                <div className="space-y-2">
                                    <label className="text-sm font-bold text-gray-900 px-1 block">
                                        Existing Health Insurance <span className="text-red-500">*</span>
                                    </label>
                                    <p className="text-xs text-gray-500 px-1">Does the customer currently hold their own health insurance policy?</p>
                                    <div className="flex bg-[#F1F3F5] rounded-[14px] p-1.5 mt-1">
                                        {[
                                            { value: true, label: 'Yes' },
                                            { value: false, label: 'No' },
                                        ].map((opt) => (
                                            <button
                                                key={String(opt.value)}
                                                type="button"
                                                onClick={() => updateField('has_health_insurance', opt.value)}
                                                className={`flex-1 py-3 text-sm font-bold rounded-[10px] transition-all tracking-tight ${
                                                    formData.has_health_insurance === opt.value
                                                        ? 'bg-[#0047AB] text-white shadow-sm'
                                                        : 'text-gray-500 hover:text-gray-800'
                                                }`}
                                            >
                                                {opt.label}
                                            </button>
                                        ))}
                                    </div>
                                    {errors.has_health_insurance && <p className="text-[10px] text-red-500 font-bold px-1">{errors.has_health_insurance}</p>}
                                </div>

                                <div className="space-y-2">
                                    <label className="text-sm font-bold text-gray-900 px-1 block">
                                        Existing Life Insurance <span className="text-red-500">*</span>
                                    </label>
                                    <p className="text-xs text-gray-500 px-1">Does the customer currently hold their own life insurance policy?</p>
                                    <div className="flex bg-[#F1F3F5] rounded-[14px] p-1.5 mt-1">
                                        {[
                                            { value: true, label: 'Yes' },
                                            { value: false, label: 'No' },
                                        ].map((opt) => (
                                            <button
                                                key={String(opt.value)}
                                                type="button"
                                                onClick={() => updateField('has_life_insurance', opt.value)}
                                                className={`flex-1 py-3 text-sm font-bold rounded-[10px] transition-all tracking-tight ${
                                                    formData.has_life_insurance === opt.value
                                                        ? 'bg-[#0047AB] text-white shadow-sm'
                                                        : 'text-gray-500 hover:text-gray-800'
                                                }`}
                                            >
                                                {opt.label}
                                            </button>
                                        ))}
                                    </div>
                                    {errors.has_life_insurance && <p className="text-[10px] text-red-500 font-bold px-1">{errors.has_life_insurance}</p>}
                                </div>
                            </div>
                        </SectionCard>
                    )}
                </main>

                {/* ─── Bottom Bar ────────────────────────────────────────── */}
                {!showConfirm && (
                    <StickyBottomBar lastSaved={lastSaved}>
                        {/* Cancel is a plain text link (per the mockup) so the two
                            real actions read as the primary buttons. */}
                        <button
                            onClick={handleCancel}
                            className="px-3 py-2 text-sm font-semibold text-gray-500 hover:text-gray-800 transition-colors"
                        >
                            Cancel
                        </button>
                        <SecondaryButton onClick={handleSaveDraft} loading={savingDraft} disabled={loading}>
                            Save draft
                        </SecondaryButton>
                        <PrimaryButton onClick={commitStep} loading={loading} disabled={savingDraft}>
                            <ArrowRight className="w-4 h-4" /> Create Lead
                        </PrimaryButton>
                    </StickyBottomBar>
                )}
            </div>
        </div>
    );
}

export default function NewLeadPage() {
    return (
        <Suspense fallback={<FullPageLoader />}>
            <NewLeadWizardContent />
        </Suspense>
    );
}
