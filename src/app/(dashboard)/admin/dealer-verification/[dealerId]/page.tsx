"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, usePathname, useRouter } from "next/navigation";
import { motion } from "framer-motion";
import RequestCorrectionDialog from "@/components/admin/dealer-verification/RequestCorrectionDialog";
import DealerTypeBadge from "@/components/admin/dealer-verification/DealerTypeBadge";
import { LeadMatchPanel } from "@/components/admin/dealer-verification/LeadMatchPanel";
import TrontekPanel, { type TrontekInfo } from "@/components/admin/dealer-verification/TrontekPanel";
import { dealerTypeLabel } from "@/lib/dealer/dealer-type";
import { usesManualAgreement } from "@/lib/dealer/dealer-capabilities";
import { OVERRIDE_REASON_MIN } from "@/lib/agreement/executedAgreementCheck";
import CorrectionResponsePanel, {
  type CorrectionRound,
} from "@/components/admin/dealer-verification/CorrectionResponsePanel";
import {
  ArrowLeft,
  Building2,
  FileCheck2,
  ShieldCheck,
  Landmark,
  CircleAlert,
  CheckCircle2,
  XCircle,
  Clock3,
  Download,
  ExternalLink,
  RefreshCw,
  FileSignature,
  FileText,
  Pencil,
  Plus,
  X,
  Save,
  Languages,
  AlertTriangle,
  GitBranch,
  MessageCircle,
  UploadCloud,
  Loader2,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { SalespersonSelect } from "@/components/onboarding/SalespersonSelect";

import { onFreshFileClick } from "@/lib/storage/freshFileLink";
type DuplicateFlag = "none" | "branch" | "duplicate" | "pan-mismatch";

type DuplicateExistingAccount = {
  dealerCode: string;
  companyName: string | null;
  pan: string | null;
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
};

type DuplicateCheckResult = {
  conflict: DuplicateFlag;
  existing: DuplicateExistingAccount | null;
  message: string | null;
  isBranchDealer?: boolean;
};

// ─── Types ───────────────────────────────────────────────────────────────────

type DocumentItem = {
  id?: string;
  name: string;
  url?: string | null;
  status?: string;
  documentType?: string;
  verificationStatus?: string | null;
  docStatus?: string | null;
  mimeType?: string | null;
  fileSize?: number | null;
  uploadedAt?: string | null;
  rejectionReason?: string | null;
  storagePath?: string | null;
  bucketName?: string | null;
};

type AgreementParty = {
  name?: string | null;
  designation?: string | null;
  email?: string | null;
  mobile?: string | null;
  address?: string | null;
  signingMethod?: string | null;
};

type AgreementData = {
  agreementId?: string | null;
  signerName?: string | null;
  signerEmail?: string | null;
  status?: string | null;
  // E-225 — 'esign' (Digio) | 'manual' (admin-uploaded paper copy), plus the
  // paper's own provenance. agreementRef is never a Digio document id: that
  // stays agreementId.
  mode?: string | null;
  agreementRef?: string | null;
  agreementSignedOn?: string | null;
  copyUrl?: string | null;
  signedAgreementUrl?: string | null;
  agreementName?: string | null;
  agreementVersion?: string | null;
  dateOfSigning?: string | null;
  mouDate?: string | null;
  financierName?: string | null;
  dealerSignerName?: string | null;
  dealerSignerDesignation?: string | null;
  dealerSignerEmail?: string | null;
  dealerSignerPhone?: string | null;
  dealerSigningMethod?: string | null;
  financierSignatory?: AgreementParty | null;
  itarangSignatory1?: AgreementParty | null;
  itarangSignatory2?: AgreementParty | null;
  signingOrder?: string[] | null;
  isOemFinancing?: boolean;
  vehicleType?: string | null;
  manufacturer?: string | null;
  brand?: string | null;
  statePresence?: string | null;
};

type OwnershipPerson = {
  id?: string;
  name?: string;
  phone?: string;
  landline?: string;
  email?: string;
  age?: string;
  addressLine1?: string;
  city?: string;
  district?: string;
  state?: string;
  pinCode?: string;
};

type AddressRoleUI = "billing" | "dispatch" | "other";
type GstAddressUI = {
  id: string;
  label: string;
  addressLine1: string;
  city: string;
  district: string;
  state: string;
  pincode: string;
  raw: string;
  roles: AddressRoleUI[];
};
type GstAddressesUI = {
  additionalCount: number;
  principal: GstAddressUI;
  additional: GstAddressUI[];
};

type DealerReviewData = {
  id: string;
  dealerId: string;
  companyName?: string;
  companyAddress?: string;
  gstNumber?: string;
  panNumber?: string;
  cinNumber?: string;
  companyType?: string;
  // E-202 — 'new' | 'scrap' | 'both'. Read-only here; the dealer picks it at
  // onboarding Step 1. It decides whether the agreement is e-signed via Digio
  // ('new') or uploaded as a signed paper copy ('scrap' / 'both', E-225).
  dealerType?: string | null;
  ownerName?: string;
  ownerPhone?: string;
  ownerEmail?: string;
  ownerAadhaarNo?: string;
  bankName?: string;
  accountNumber?: string;
  beneficiaryName?: string;
  ifscCode?: string;
  bankBranch?: string;
  accountType?: string;
  ownerAddressLine1?: string;
  ownerCity?: string;
  ownerDistrict?: string;
  ownerState?: string;
  ownerPinCode?: string;
  salesManagerName?: string;
  salesManagerEmail?: string;
  salesManagerMobile?: string;
  /** ID 66 (E-321) — users.id of the salesperson; approval is blocked while empty. */
  salespersonUserId?: string | null;
  /** E-410 — set for a Trontek dealer, null for an iTarang one. */
  trontek?: TrontekInfo | null;
  /** iTarang staff looking at a Trontek dealer: no edits, no actions. The APIs refuse them too. */
  viewOnly?: boolean;
  partners?: OwnershipPerson[];
  directors?: OwnershipPerson[];
  agreementLanguage?: string;   // ✅ NEW
  financeEnabled?: boolean;
  /** Whether financing is actually LIVE (dealers.finance_enabled), as opposed
   *  to merely requested on the application. These diverge while a
   *  post-approval finance enablement is waiting on its agreement. */
  financeLive?: boolean;
  onboardingStatus?: string;
  reviewStatus?: string;
  approvedByTag?: "CEO approved" | "Admin approved" | null;
  submittedAt?: string | null;
  correctionRemarks?: string | null;
  rejectionRemarks?: string | null;
  correctionRound?: CorrectionRound | null;
  documents?: DocumentItem[];
  missingDocuments?: { type: string; label: string }[];
  /** ID 238: documents the dealer tapped Skip on in the WhatsApp chat. */
  skippedDocuments?: { type: string; label: string }[];
  agreement?: AgreementData | null;
  // E-167: collection channel + bot verification warnings.
  source?: string | null;
  waPhone?: string | null;
  verificationWarnings?: string[];
  // GST Principal + Additional Places of Business with billing/dispatch/other tags.
  gstAddresses?: GstAddressesUI;
};

type AgreementSignerRow = {
  id: string;
  signerRole: string;
  signerName: string;
  signerEmail?: string | null;
  signerMobile?: string | null;
  signingMethod?: string | null;
  signerStatus: string;
  signedAt?: string | null;
  providerSigningUrl?: string | null;
};

type AgreementTimelineItem = {
  id: string;
  eventType: string;
  signerRole?: string | null;
  eventStatus?: string | null;
  createdAt?: string | null;
};

// ID 55 / E-318 — GET …/agreement-documents.
type AgreementDocumentsResponse = {
  documents: Array<{
    id: string;
    kind: string;
    fileName: string | null;
    verdict: string | null;
    status: string;
    overrideRequestId: string | null;
    uploadedBy: string | null;
    uploadedAt: string;
    selfConfirmedReason: string | null;
  }>;
  overrideRequests: Array<{
    id: string;
    status: string;
    addOnly: boolean;
    reasons: string[];
    read?: { signedOn?: string | null } | null;
    typedSignedOn: string | null;
    typedRef: string | null;
    requestReason: string;
    requestedBy: string | null;
    requestedAt: string;
    canDecide: boolean;
    canWithdraw: boolean;
  }>;
};

const AGREEMENT_DOC_KIND: Record<string, string> = {
  signed_agreement: "Signed agreement",
  audit_trail: "Audit trail",
};

type AgreementTrackingResponse = {
  applicationId: string;
  agreementId?: string | null;
  requestId?: string | null;
  agreementStatus?: string | null;
  reviewStatus?: string | null;
  signedAgreementUrl?: string | null;
  auditTrailUrl?: string | null;
  completionStatus?: string | null;
  stampStatus?: string | null;
  failureReason?: string | null;
  lastActionTimestamp?: string | null;
  canReInitiate?: boolean;
  signers: AgreementSignerRow[];
  timeline: AgreementTimelineItem[];
};

// Agreement statuses that will never change again on their own — polling stops
// here. Mirrors TERMINAL_AGREEMENT_STATUSES in the agreement-tracking route.
const TERMINAL_AGREEMENT_STATUSES = ["completed", "failed", "expired"];
const AGREEMENT_POLL_INTERVAL_MS = 10_000;

// Button action → API route folder. The slugs don't all follow `${action}-agreement`
// (the route is `re-initiate-agreement`, and there is no dedicated retry route:
// "Retry Download Signed Copy" is just a refresh, which re-downloads and caches
// the signed PDF + audit trail whenever Digio reports the document complete).
const AGREEMENT_ACTION_ROUTES = {
  initiate:   "initiate-agreement",
  refresh:    "refresh-agreement",
  reinitiate: "re-initiate-agreement",
  retry:      "refresh-agreement",
} as const;

// ✅ NEW — shape for the edit form
type CompanyEditForm = {
  companyName: string;
  companyAddress: string;
  gstNumber: string;
  panNumber: string;
  cinNumber: string;
  companyType: string;
  ownerName: string;
  ownerPhone: string;
  ownerEmail: string;
  ownerAadhaarNo: string;
  bankName: string;
  accountNumber: string;
  beneficiaryName: string;
  ifscCode: string;
  bankBranch: string;
  accountType: string;
  ownerAddressLine1: string;
  ownerCity: string;
  ownerDistrict: string;
  ownerState: string;
  ownerPinCode: string;
  salesManagerName: string;
  salesManagerEmail: string;
  salesManagerMobile: string;
  salespersonUserId: string;
};


const AGREEMENT_LANGUAGE_OPTIONS = [
  { value: "english", label: "English Agreement" },
  { value: "hindi",   label: "Hindi Agreement"   },
  { value: "bengali", label: "Bengali Agreement"  },
];

// ─── SectionCard ─────────────────────────────────────────────────────────────

function SectionCard({
  title,
  subtitle,
  icon,
  children,
  headerRight,   // ✅ NEW optional slot for Edit button
}: {
  title: string;
  subtitle?: string;
  icon: React.ReactNode;
  children: React.ReactNode;
  headerRight?: React.ReactNode;
}) {
  return (
    <motion.section
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.26 }}
      className="rounded-[28px] border border-slate-200 bg-white shadow-sm"
    >
      <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-5">
        <div className="flex items-start gap-4">
          <div className="rounded-2xl bg-slate-50 p-3 text-slate-700">{icon}</div>
          <div>
            <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
            {subtitle ? <p className="mt-1 text-sm text-slate-500">{subtitle}</p> : null}
          </div>
        </div>
        {headerRight && <div className="flex-shrink-0 pt-1">{headerRight}</div>}
      </div>
      <div className="p-6">{children}</div>
    </motion.section>
  );
}

// Document slots an admin can add/replace from the review panel. Values match
// the document_type strings stored across the web + WhatsApp onboarding flows.
const ADMIN_DOC_TYPES: { value: string; label: string }[] = [
  { value: "gst", label: "GST Certificate" },
  { value: "company_pan", label: "Company PAN" },
  { value: "bank_statement", label: "Bank Statement" },
  { value: "cancelled_cheque", label: "Cancelled Cheque" },
  { value: "udyam", label: "Udyam Registration" },
  { value: "itr", label: "ITR" },
  { value: "owner_photo", label: "Owner Photo" },
  { value: "owner_aadhaar", label: "Owner Aadhaar" },
  { value: "partner_photo", label: "Partner Photo" },
  { value: "partnership_deed", label: "Partnership Deed" },
  { value: "mou", label: "MOU" },
  { value: "aoa", label: "AOA" },
];

// ─── InfoField (read-only) ────────────────────────────────────────────────────

function InfoField({
  label,
  value,
  optional,
}: {
  label: string;
  value?: string | null;
  /** Truly-optional fields (landline, age, …) are not flagged when empty. */
  optional?: boolean;
}) {
  const isEmpty = !(value && String(value).trim());
  // Highlight empty/null values during review so the admin can spot gaps —
  // unless the field is explicitly optional.
  const flag = isEmpty && !optional;
  return (
    <div
      className={`rounded-2xl px-4 py-4 ${
        flag ? "border border-amber-300 bg-amber-50/70" : "bg-slate-50"
      }`}
    >
      <p
        className={`text-[11px] font-semibold uppercase tracking-[0.16em] ${
          flag ? "text-amber-700" : "text-slate-500"
        }`}
      >
        {label}
      </p>
      <p
        className={`mt-2 break-words text-sm font-medium ${
          flag ? "text-amber-700" : "text-slate-900"
        }`}
      >
        {isEmpty ? (
          <span className="inline-flex items-center gap-2">
            Not available
            {flag && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-700">
                Missing
              </span>
            )}
          </span>
        ) : (
          value
        )}
      </p>
    </div>
  );
}

// ✅ NEW — EditableField (edit mode)
function EditableField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="rounded-2xl border border-blue-200 bg-blue-50/40 px-4 py-3">
      <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500">
        {label}
      </p>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="mt-2 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
      />
    </div>
  );
}

function SubsectionHeading({ label }: { label: string }) {
  return (
    <div className="mb-3 mt-6 flex items-center gap-3">
      <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-500">
        {label}
      </p>
      <div className="h-px flex-1 bg-slate-200" />
    </div>
  );
}

function OwnershipPersonCard({
  heading,
  person,
}: {
  heading: string;
  person: {
    name?: string;
    phone?: string;
    landline?: string;
    email?: string;
    age?: string;
    addressLine1?: string;
    city?: string;
    district?: string;
    state?: string;
    pinCode?: string;
  };
}) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4">
      <h4 className="mb-3 text-sm font-semibold text-slate-700">{heading}</h4>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <InfoField label="Name" value={person?.name} />
        <InfoField label="Phone" value={person?.phone} />
        <InfoField label="Email" value={person?.email} />
        <InfoField label="Landline" value={person?.landline} optional />
        <InfoField label="Age" value={person?.age} optional />
        <div className="md:col-span-2">
          <InfoField label="Address Line 1" value={person?.addressLine1} />
        </div>
        <InfoField label="City" value={person?.city} />
        <InfoField label="District" value={person?.district} />
        <InfoField label="State" value={person?.state} />
        <InfoField label="Pin Code" value={person?.pinCode} />
      </div>
    </div>
  );
}

// ─── GST Places of Business address cards ─────────────────────────────────────

const GST_ROLE_OPTIONS: { value: AddressRoleUI; label: string }[] = [
  { value: "billing", label: "Billing" },
  { value: "dispatch", label: "Dispatch" },
  { value: "other", label: "Other" },
];

function roleTextClasses(role: AddressRoleUI) {
  switch (role) {
    case "billing": return "font-semibold text-emerald-700";
    case "dispatch": return "font-semibold text-blue-700";
    default: return "font-semibold text-slate-700";
  }
}

/** Human display line for an address in read mode. */
function addressDisplay(a: GstAddressUI): string {
  if (a.raw && a.raw.trim()) return a.raw;
  return [a.addressLine1, a.city, a.district, a.state, a.pincode]
    .map((s) => (s || "").trim())
    .filter(Boolean)
    .join(", ");
}

function GstAddressCard({
  address,
  editing,
  onFieldChange,
  onToggleRole,
  onRemove,
  removable,
  readOnly = false,
}: {
  address: GstAddressUI;
  editing: boolean;
  onFieldChange: (field: keyof GstAddressUI, value: string) => void;
  onToggleRole: (role: AddressRoleUI) => void;
  onRemove?: () => void;
  removable?: boolean;
  readOnly?: boolean;
}) {
  const roles = Array.isArray(address.roles) ? address.roles : [];
  return (
    <div className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-slate-700">{address.label}</h4>
        {editing && removable && onRemove ? (
          <button
            type="button"
            onClick={onRemove}
            className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-600 hover:bg-red-100"
          >
            Remove
          </button>
        ) : null}
      </div>

      {editing ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="md:col-span-2">
            <EditableField label="Address Line 1" value={address.addressLine1} onChange={(v) => onFieldChange("addressLine1", v)} />
          </div>
          <EditableField label="City"     value={address.city}     onChange={(v) => onFieldChange("city", v)} />
          <EditableField label="District" value={address.district} onChange={(v) => onFieldChange("district", v)} />
          <EditableField label="State"    value={address.state}    onChange={(v) => onFieldChange("state", v)} />
          <EditableField label="Pin Code" value={address.pincode}  onChange={(v) => onFieldChange("pincode", v)} />
        </div>
      ) : (
        <InfoField label="Address" value={addressDisplay(address)} />
      )}

      {/* Role checkboxes — interactive without edit mode, unless view-only. The admin
          can tick one or several (Billing / Dispatch / Other) per address. */}
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
        <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500">
          Role
        </span>
        {GST_ROLE_OPTIONS.map((opt) => {
          const active = roles.includes(opt.value);
          return (
            <label
              key={opt.value}
              className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-700"
            >
              <input
                type="checkbox"
                checked={active}
                disabled={readOnly}
                onChange={() => onToggleRole(opt.value)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-200"
              />
              <span className={active ? roleTextClasses(opt.value) : ""}>{opt.label}</span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

// ─── Badges (unchanged) ───────────────────────────────────────────────────────

function StatusBadge({ value }: { value?: string | null }) {
  const status = (value || "").toLowerCase();
  const classes =
    status === "completed" || status === "approved" || status === "succeed"
      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
      : status === "submitted" || status === "pending_admin_review" || status === "pending_sales_head"
      ? "border-amber-200 bg-amber-50 text-amber-700"
      : status === "under_review"
      ? "border-blue-200 bg-blue-50 text-blue-700"
      : status === "under_correction" || status === "correction_requested" || status === "action_needed"
      ? "border-orange-200 bg-orange-50 text-orange-700"
      : status === "rejected"
      ? "border-rose-200 bg-rose-50 text-rose-700"
      : "border-slate-200 bg-slate-50 text-slate-700";
  return (
    <span className={`inline-flex rounded-full border px-3 py-1 text-xs font-semibold capitalize ${classes}`}>
      {(value || "Unknown").replaceAll("_", " ")}
    </span>
  );
}

function AgreementBadge({
  value,
  // E-225 — a manually uploaded (paper) agreement reaches the same terminal
  // `completed` status as an e-signed one, which is correct: it IS done. But
  // "Completed" alone reads as "e-signed" to an admin scanning the page, so the
  // label says which assurance is actually on file. Status and mode are
  // separate columns for exactly this reason; the badge is where they meet.
  manual = false,
}: { value?: string | null; manual?: boolean }) {
  const status = (value || "").toLowerCase();
  const isSigned = status === "completed" || status === "signed";

  if (manual) {
    return (
      <span
        className={`inline-flex rounded-full border px-3 py-1 text-xs font-semibold ${
          isSigned
            ? "border-emerald-200 bg-emerald-50 text-emerald-700"
            : "border-amber-200 bg-amber-50 text-amber-700"
        }`}
      >
        {isSigned ? "Signed (manual upload)" : "Awaiting signed copy"}
      </span>
    );
  }

  const classes =
    status === "completed" || status === "signed"
      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
      : status === "pending"
      ? "border-amber-200 bg-amber-50 text-amber-700"
      : status === "failed" || status === "expired"
      ? "border-rose-200 bg-rose-50 text-rose-700"
      : status === "viewed" || status === "sign_pending" || status === "sent_for_signature" || status === "sent_to_external_party"
      ? "border-blue-200 bg-blue-50 text-blue-700"
      : status === "partially_signed"
      ? "border-indigo-200 bg-indigo-50 text-indigo-700"
      : status === "not available" || status === ""
      ? "border-slate-200 bg-slate-50 text-slate-700"
      : "border-indigo-200 bg-indigo-50 text-indigo-700";
  return (
    <span className={`inline-flex rounded-full border px-3 py-1 text-xs font-semibold capitalize ${classes}`}>
      {(value || "Not available").replaceAll("_", " ")}
    </span>
  );
}

function SignerStatusBadge({ value }: { value?: string | null }) {
  const status = (value || "").toLowerCase();
  const classes =
    status === "signed"   ? "border-emerald-200 bg-emerald-50 text-emerald-700"
    : status === "viewed" ? "border-indigo-200 bg-indigo-50 text-indigo-700"
    : status === "sent"   ? "border-blue-200 bg-blue-50 text-blue-700"
    : status === "failed" ? "border-rose-200 bg-rose-50 text-rose-700"
    : status === "expired"? "border-amber-200 bg-amber-50 text-amber-700"
    : "border-slate-200 bg-slate-50 text-slate-700";
  return (
    <span className={`inline-flex rounded-full border px-3 py-1 text-xs font-semibold capitalize ${classes}`}>
      {(value || "pending").replaceAll("_", " ")}
    </span>
  );
}

// ─── ActionCard (unchanged) ───────────────────────────────────────────────────

/**
 * Post-approval finance enablement — for a dealer approved WITHOUT financing
 * who now wants it (common on the WhatsApp flow, where finance is a single
 * yes/no tap that's easy to get wrong).
 *
 * Approve is a one-shot action, so the fix is a two-step side path that never
 * touches the dealer's credentials:
 *   1. Enable Finance   → unlocks Section 3 so the agreement can be initiated
 *   2. dealer signs      → (the normal Digio flow, unchanged)
 *   3. Activate Finance  → flips dealers.finance_enabled, financing goes live
 *
 * Only rendered for an already-approved dealer; everyone else reaches finance
 * through the ordinary approve path.
 */
function FinanceEnablementCard({
  financeEnabled, financeLive, isAgreementCompleted, hasInitiatedAgreement,
  busy, onEnable, onActivate,
}: {
  financeEnabled?: boolean;
  financeLive?: boolean;
  isAgreementCompleted: boolean;
  hasInitiatedAgreement: boolean;
  busy: boolean;
  onEnable: () => void;
  onActivate: () => void;
}) {
  const live = !!financeLive;
  const awaitingAgreement = !!financeEnabled && !live && !isAgreementCompleted;
  const readyToActivate = !!financeEnabled && !live && isAgreementCompleted;

  return (
    <motion.aside
      initial={{ opacity: 0, x: 12 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.28, delay: 0.05 }}
      className="mt-6 rounded-[28px] border border-slate-200 bg-white p-6 shadow-sm"
    >
      <div className="flex items-center gap-3">
        <div className={`rounded-2xl p-3 ${live ? "bg-emerald-50 text-emerald-700" : "bg-slate-50 text-slate-700"}`}>
          <Landmark className="h-5 w-5" />
        </div>
        <div>
          <h3 className="text-lg font-semibold text-slate-900">Finance Enablement</h3>
          <p className="mt-1 text-sm text-slate-500">
            {live
              ? "Financing is active for this dealer."
              : "Turn financing on for this already-approved dealer."}
          </p>
        </div>
      </div>

      {live && (
        <div className="mt-5 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 h-4 w-4 text-emerald-600" />
            <p className="text-sm text-emerald-800">
              Financing is <span className="font-semibold">live</span>. The dealer can
              select a finance payment method on new leads — including from WhatsApp.
            </p>
          </div>
        </div>
      )}

      {!financeEnabled && !live && (
        <>
          <div className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex items-start gap-3">
              <CircleAlert className="mt-0.5 h-4 w-4 text-slate-500" />
              <p className="text-sm text-slate-600">
                This dealer was approved <span className="font-semibold">without</span>{" "}
                financing, so no dealer agreement exists. Enabling finance unlocks
                Section&nbsp;3 so you can initiate the agreement. Financing only goes
                live once that agreement is signed — the dealer keeps their current
                login throughout.
              </p>
            </div>
          </div>
          <button
            onClick={onEnable}
            disabled={busy}
            className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-blue-600 px-4 py-3 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Landmark className="h-4 w-4" />
            {busy ? "Enabling…" : "Enable Finance"}
          </button>
        </>
      )}

      {awaitingAgreement && (
        <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <div className="flex items-start gap-3">
            <Clock3 className="mt-0.5 h-4 w-4 text-amber-600" />
            <p className="text-sm text-amber-800">
              Finance is enabled but <span className="font-semibold">not yet live</span>.{" "}
              {hasInitiatedAgreement
                ? "The dealer agreement is out for signature — once every party has signed, refresh its status in Section 3 and come back here to activate."
                : "Initiate the dealer agreement in Section 3 above, then return here once it's signed."}
            </p>
          </div>
        </div>
      )}

      {readyToActivate && (
        <>
          <div className="mt-5 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-4 w-4 text-emerald-600" />
              <p className="text-sm text-emerald-800">
                The dealer agreement is <span className="font-semibold">signed</span>.
                Activating sends the dealer their signed copy and turns on the finance
                payment options. No new password is issued.
              </p>
            </div>
          </div>
          <button
            onClick={onActivate}
            disabled={busy}
            className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <CheckCircle2 className="h-4 w-4" />
            {busy ? "Activating…" : "Activate Finance"}
          </button>
        </>
      )}
    </motion.aside>
  );
}

function ActionCard({
  remarks, setRemarks, submitting,
  onApprove, onCorrection, onReject, onBack,
  financeEnabled, agreementStatus,
  isManualAgreement, hasSignedAgreement,
  duplicate,
  onboardingStatus,
  branchAck, setBranchAck,
  hasSalesperson,
  onSetSalesperson,
  executiveMissing = false,
  leadMatchBlocked = false,
}: {
  remarks: string;
  setRemarks: (value: string) => void;
  submitting: boolean;
  onApprove: () => void;
  onCorrection: () => void;
  onReject: () => void;
  onBack: () => void;
  financeEnabled?: boolean;
  agreementStatus?: string | null;
  /** E-225 — scrap / new+scrap: agreement is an uploaded paper copy. */
  isManualAgreement?: boolean;
  hasSignedAgreement?: boolean;
  duplicate?: DuplicateCheckResult | null;
  onboardingStatus?: string;
  /** ID 66 — false blocks approval. */
  hasSalesperson: boolean;
  /** ID 56 — set the salesperson right from the blocker, no Edit round-trip. */
  onSetSalesperson?: (salespersonUserId: string) => Promise<boolean>;
  branchAck: boolean;
  setBranchAck: (value: boolean) => void;
  /** E-410 — a Trontek dealer whose sales executive is not known yet. */
  executiveMissing?: boolean;
  /** ID 214 — the lead is not confirmed yet. */
  leadMatchBlocked?: boolean;
}) {
  // E-225 — mirrors the server: the agreement gate is an E-SIGN gate. A
  // manual-mode dealer can be approved without one; the warning below makes
  // that a visible choice rather than a silent omission.
  const financeGateBlock =
    !!financeEnabled &&
    !isManualAgreement &&
    (agreementStatus || "").toLowerCase() !== "completed";
  const manualAgreementWarning = !!isManualAgreement && !hasSignedAgreement;
  const duplicateBlock =
    duplicate?.conflict === "duplicate" ||
    duplicate?.conflict === "pan-mismatch";
  // Mirror the server guard at /api/admin/dealer-verifications/[id]/approve.
  // Blocking the button locally turns an alert popup into clear inline state.
  const submissionGateBlock =
    !!onboardingStatus && onboardingStatus !== "submitted";
  // Branch approvals must be explicitly acknowledged — the server rejects
  // them with 409 otherwise.
  const branchAckBlock = duplicate?.conflict === "branch" && !branchAck;
  // ID 66 — every onboarding names its salesperson before approval.
  const salespersonBlock = !hasSalesperson;
  const approvalBlocked =
    financeGateBlock || duplicateBlock || submissionGateBlock || branchAckBlock || salespersonBlock || executiveMissing ||
    (leadMatchBlocked && !submissionGateBlock);
  const [quickSalesperson, setQuickSalesperson] = useState("");
  const [quickSalespersonSaving, setQuickSalespersonSaving] = useState(false);

  return (
    <motion.aside
      initial={{ opacity: 0, x: 12 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.28 }}
      className="sticky top-6 rounded-[28px] border border-slate-200 bg-white p-6 shadow-sm"
    >
      <div className="flex items-center gap-3">
        <div className="rounded-2xl bg-slate-50 p-3 text-slate-700">
          <ShieldCheck className="h-5 w-5" />
        </div>
        <div>
          <h3 className="text-lg font-semibold text-slate-900">Review Action</h3>
          <p className="mt-1 text-sm text-slate-500">
            Approve, request corrections, or reject the application.
          </p>
        </div>
      </div>

      <div className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 p-4">
        <div className="flex items-start gap-3">
          <CircleAlert className="mt-0.5 h-4 w-4 text-slate-500" />
          <p className="text-sm text-slate-600">
            Add clear review notes for corrections or rejection so the sales team can act quickly.
          </p>
        </div>
      </div>

      {submissionGateBlock && (
        <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <div className="flex items-start gap-3">
            <Clock3 className="mt-0.5 h-4 w-4 text-amber-600" />
            {/* An ALREADY-APPROVED dealer also fails the "must be submitted"
                gate, but telling the admin they "haven't submitted yet" is
                simply wrong and reads as a bug. Approve is a one-shot action —
                say so. */}
            {onboardingStatus === "approved" ? (
              <p className="text-sm text-amber-800">
                This dealer is already <span className="font-semibold">approved</span> and
                live — Approve only runs once. To change what they can do from here,
                use the actions below rather than re-approving (re-approval would
                reset their password and re-send their credentials).
              </p>
            ) : (
              <p className="text-sm text-amber-800">
                Approval is blocked — the dealer hasn&apos;t submitted onboarding yet
                (current status:&nbsp;
                <span className="font-semibold">
                  {(onboardingStatus || "").replaceAll("_", " ") || "draft"}
                </span>
                ). Ask the dealer to complete and submit the onboarding form before
                approving.
              </p>
            )}
          </div>
        </div>
      )}

      {leadMatchBlocked && !submissionGateBlock && (
        <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <div className="flex items-start gap-3">
            <Clock3 className="mt-0.5 h-4 w-4 text-amber-600" />
            <p className="text-sm text-amber-800">
              <span className="font-semibold">Approve &amp; Activate waits for the lead.</span>{" "}
              In the Lead section, check the lead, its owner and who gets the credit, then press Confirm.
            </p>
          </div>
        </div>
      )}

      {executiveMissing && !submissionGateBlock && (
        <p className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          Approval waits for the sales executive. It is set in the Trontek sales team section.
        </p>
      )}

      {salespersonBlock && !submissionGateBlock && (
        <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <div className="flex items-start gap-3">
            <Clock3 className="mt-0.5 h-4 w-4 text-amber-600" />
            <div className="flex-1">
              <p className="text-sm text-amber-800">
                <span className="font-semibold">Approve &amp; Activate is blocked until a salesperson is set</span>{" "}
                (the ISR, ASM or Sales Head who owns this dealer). Pick one here and save,
                then approve.
              </p>
              {onSetSalesperson && (
                <div className="mt-3 flex flex-col gap-2">
                  <SalespersonSelect
                    value={quickSalesperson}
                    onPick={(o) => setQuickSalesperson(o?.id ?? "")}
                    disabled={quickSalespersonSaving}
                    className="w-full rounded-xl border border-amber-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-amber-400"
                  />
                  <button
                    type="button"
                    disabled={!quickSalesperson || quickSalespersonSaving}
                    onClick={async () => {
                      setQuickSalespersonSaving(true);
                      try {
                        if (await onSetSalesperson(quickSalesperson)) setQuickSalesperson("");
                      } finally {
                        setQuickSalespersonSaving(false);
                      }
                    }}
                    className="inline-flex items-center justify-center rounded-xl bg-amber-600 px-3 py-2 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                  >
                    {quickSalespersonSaving ? "Saving…" : "Save salesperson"}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {financeGateBlock && (
        <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <div className="flex items-start gap-3">
            <Clock3 className="mt-0.5 h-4 w-4 text-amber-600" />
            <p className="text-sm text-amber-800">
              Approval is blocked until the finance agreement reaches completed status.
            </p>
          </div>
        </div>
      )}

      {/* E-225 — a WARNING, not a block. This dealer type signs on paper, so
          the system cannot tell "not signed yet" from "signed but not scanned
          in". The admin can approve anyway; making that decision visible is the
          point. */}
      {manualAgreementWarning && (
        <div className="mt-4 rounded-2xl border border-orange-200 bg-orange-50 p-4">
          <div className="flex items-start gap-3">
            <CircleAlert className="mt-0.5 h-4 w-4 text-orange-600" />
            <p className="text-sm text-orange-800">
              <span className="font-semibold">No signed agreement on file.</span>{" "}
              This dealer type signs a paper agreement, which has not been uploaded
              yet. You can still approve — upload it in Section&nbsp;3 when it is
              available.
            </p>
          </div>
        </div>
      )}

      {duplicate?.conflict === "branch" && duplicate.existing && (
        <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <div className="flex items-start gap-3">
            <GitBranch className="mt-0.5 h-4 w-4 text-amber-600" />
            <div className="text-sm text-amber-900">
              <p className="font-semibold">Branch dealer — will link to existing account</p>
              <p className="mt-1 text-amber-800">
                This GSTIN already belongs to{" "}
                <strong>{duplicate.existing.companyName || duplicate.existing.dealerCode}</strong>{" "}
                (<code className="text-xs">{duplicate.existing.dealerCode}</code>). Addresses differ —
                approving will link this dealer as an additional location under the existing legal
                entity. Shared fields (GSTIN, PAN, bank details) will be read-only for this dealer.
              </p>
              <label className="mt-3 flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={branchAck}
                  onChange={(e) => setBranchAck(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-amber-300 accent-amber-600"
                />
                <span className="text-sm font-medium text-amber-900">
                  I understand this dealer will NOT get its own account — it won&apos;t
                  appear separately in inventory/dealer dropdowns and will operate under{" "}
                  {duplicate.existing.companyName || duplicate.existing.dealerCode}.
                </span>
              </label>
            </div>
          </div>
        </div>
      )}

      {duplicate?.conflict === "duplicate" && duplicate.existing && (
        <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-4 w-4 text-rose-600" />
            <div className="text-sm text-rose-900">
              <p className="font-semibold">Approval blocked — duplicate dealer</p>
              <p className="mt-1 text-rose-800">
                Another dealer with the same GSTIN, PAN, and address already exists (
                <code className="text-xs">{duplicate.existing.dealerCode}</code>
                {duplicate.existing.companyName ? ` — ${duplicate.existing.companyName}` : ""}).
              </p>
            </div>
          </div>
        </div>
      )}

      {duplicate?.conflict === "pan-mismatch" && duplicate.existing && (
        <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-4 w-4 text-rose-600" />
            <div className="text-sm text-rose-900">
              <p className="font-semibold">Approval blocked — PAN mismatch</p>
              <p className="mt-1 text-rose-800">
                This GSTIN is registered under a different PAN (
                <code className="text-xs">{duplicate.existing.pan || "unknown"}</code>). The data
                appears inconsistent — verify the applicant's PAN before approving.
              </p>
            </div>
          </div>
        </div>
      )}

      <textarea
        value={remarks}
        onChange={(e) => setRemarks(e.target.value)}
        placeholder="Write correction notes or rejection reason..."
        className="mt-5 min-h-[160px] w-full rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-900 outline-none transition focus:border-blue-400"
      />

      <div className="mt-5 grid grid-cols-1 gap-3">
        <button onClick={onApprove} disabled={submitting || approvalBlocked}
          className="inline-flex items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50">
          <CheckCircle2 className="h-4 w-4" /> Approve & Activate
        </button>
        <button onClick={onCorrection} disabled={submitting}
          className="inline-flex items-center justify-center gap-2 rounded-2xl bg-amber-500 px-4 py-3 text-sm font-semibold text-white transition hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-50">
          <Clock3 className="h-4 w-4" /> Request Correction
        </button>
        <button onClick={onReject} disabled={submitting || !remarks.trim()}
          className="inline-flex items-center justify-center gap-2 rounded-2xl bg-rose-600 px-4 py-3 text-sm font-semibold text-white transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50">
          <XCircle className="h-4 w-4" /> Reject Application
        </button>
        <button onClick={onBack}
          className="inline-flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50">
          <ArrowLeft className="h-4 w-4" /> Back to Queue
        </button>
      </div>
    </motion.aside>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function DealerReviewPage() {
  const params = useParams();
  const router = useRouter();
  const dealerId = params?.dealerId as string;

  const [data, setData]         = useState<DealerReviewData | null>(null);
  const [remarks, setRemarks]   = useState("");
  const [loading, setLoading]   = useState(true);
  const [submitting, setSubmitting] = useState(false);
  // Post-approval finance enablement (Enable Finance / Activate Finance).
  const [financeBusy, setFinanceBusy] = useState(false);
  // Explicit admin acknowledgement for branch-classified approvals — the
  // approve endpoint returns 409 without it.
  const [branchAck, setBranchAck] = useState(false);
  // ID 214: approval waits until the lead is confirmed (LeadMatchPanel).
  const [leadMatchBlocked, setLeadMatchBlocked] = useState(false);
  // E-410 — the same screen serves /trontek/verification.
  const onTrontek = usePathname().startsWith("/trontek");
  const viewOnly = data?.viewOnly === true;
  const queueHref = onTrontek
    ? "/trontek/verification"
    : data?.trontek
      ? "/admin/dealer-verification?company=trontek"
      : "/admin/dealer-verification";

  // ✅ NEW — edit state
  const [isEditing, setIsEditing]   = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [editForm, setEditForm]     = useState<CompanyEditForm>({
    companyName: "", companyAddress: "", gstNumber: "", panNumber: "",
    cinNumber: "", companyType: "", ownerName: "", ownerPhone: "",
    ownerEmail: "", ownerAadhaarNo: "", bankName: "", accountNumber: "", beneficiaryName: "", ifscCode: "",
    bankBranch: "", accountType: "",
    ownerAddressLine1: "", ownerCity: "", ownerDistrict: "", ownerState: "", ownerPinCode: "",
    salesManagerName: "", salesManagerEmail: "", salesManagerMobile: "", salespersonUserId: "",
  });

  // GST Places of Business (principal + additional) with billing/dispatch/other
  // role tags. Edited in-place during edit mode; PATCHed alongside editForm.
  const [gstAddresses, setGstAddresses] = useState<GstAddressesUI | null>(null);
  const [gstSaving, setGstSaving] = useState(false);

  // ✅ NEW — agreement language state
  const [agreementLanguage, setAgreementLanguage] = useState("english");
  const [langSaving, setLangSaving]               = useState(false);
  const [langSaved, setLangSaved]                 = useState(false);

  const [agreementActionLoading, setAgreementActionLoading] = useState<
    "initiate" | "refresh" | "reinitiate" | "retry" | null
  >(null);
  // iTarang-side counter-signers, entered by the reviewing admin. For WhatsApp
  // dealers there is no Step-5 config, so these are the only source. Signer 1 is
  // mandatory; signer 2 is optional (validated only if any field is filled).
  const [itarangSigner, setItarangSigner] = useState({
    name: "",
    email: "",
    mobile: "",
  });
  const [itarangSigner2, setItarangSigner2] = useState({
    name: "",
    email: "",
    mobile: "",
  });
  // Signer 2 is hidden until the admin explicitly adds it via the + button.
  const [showSigner2, setShowSigner2] = useState(false);

  // Hard-coded iTarang Signer 1 default for WhatsApp dealers. WhatsApp dealers
  // have no Step-5 wizard to carry a signatory, and the same authorized
  // signatory counter-signs every WhatsApp agreement — so we pre-fill it once
  // the application loads. Only fills when the fields are still empty, so an
  // admin edit is never clobbered; the values remain editable before initiating.
  useEffect(() => {
    // E-410: not for a Trontek dealer, whose counter-signer is Trontek's.
    if ((data?.source || "").toLowerCase() !== "whatsapp" || data?.trontek) return;
    setItarangSigner((s) =>
      s.name || s.email || s.mobile
        ? s
        : {
            name: "Chirag garg",
            email: "chirag.itarang@gmail.com",
            mobile: "8796278200",
          },
    );
  }, [data?.source, data?.trontek]);
  const firm = data?.trontek ? "Trontek" : "iTarang";
  const [tracking, setTracking]             = useState<AgreementTrackingResponse | null>(null);
  const [trackingLoading, setTrackingLoading] = useState(false);
  const [auditTrailLoading, setAuditTrailLoading] = useState(false);
  // Manual agreement completion — upload the final signed agreement + audit
  // trail by hand when Digio signing was completed out-of-band.
  const [manualSignedFile, setManualSignedFile] = useState<File | null>(null);
  // ID 55: more than one audit trail, and a mismatch the admin must confirm.
  const [manualAuditFiles, setManualAuditFiles] = useState<File[]>([]);
  const [manualCheck, setManualCheck] = useState<{
    verdict: string;
    reasons: string[];
    read?: { signedOn?: string | null; documentId?: string | null; signers?: Array<{ name: string | null; signedAt: string | null }> };
  } | null>(null);
  const [manualMismatchReason, setManualMismatchReason] = useState("");
  // ID 55 / E-318 — every uploaded agreement file, and the uploads waiting for
  // a second approver.
  const [agreementDocs, setAgreementDocs] = useState<AgreementDocumentsResponse | null>(null);
  const [overrideNote, setOverrideNote] = useState("");
  const [overrideBusy, setOverrideBusy] = useState(false);
  // E-225 — provenance of a manually signed (paper) agreement.
  const [manualAgreementRef, setManualAgreementRef] = useState("");
  const [manualSignedOn, setManualSignedOn]         = useState("");
  const [manualUploading, setManualUploading]   = useState(false);
  const [duplicate, setDuplicate] = useState<DuplicateCheckResult | null>(null);
  const [correctionDialogOpen, setCorrectionDialogOpen] = useState(false);
  const [devApproveDialogOpen, setDevApproveDialogOpen] = useState(false);
  // Admin add/replace document
  const [docUploadType, setDocUploadType] = useState("gst");
  const [docUploadMode, setDocUploadMode] = useState<"add" | "replace">("add");
  const [docUploadFile, setDocUploadFile] = useState<File | null>(null);
  const [docUploading, setDocUploading] = useState(false);
  const [cancellingCorrection, setCancellingCorrection] = useState(false);

  // ─── loaders ───────────────────────────────────────────────────────────────

  // `silent` is used by the in-flight agreement poll: no loading flag (so the
  // tracking table doesn't flash "Loading…" every tick) and a failed tick keeps
  // the last good state instead of blanking the panel.
  const loadAgreementTracking = async (opts: { silent?: boolean } = {}) => {
    const { silent = false } = opts;
    try {
      if (!silent) setTrackingLoading(true);
      const res  = await fetch(`/api/admin/dealer-verifications/${dealerId}/agreement-tracking`, { cache: "no-store" });
      const json = await res.json();
      if (json.success) setTracking(json.data);
      else if (!silent) setTracking(null);
    } catch (error) {
      console.error("Failed to load agreement tracking", error);
      if (!silent) setTracking(null);
    } finally {
      if (!silent) setTrackingLoading(false);
    }
  };

  const loadAgreementDocuments = async () => {
    try {
      const res  = await fetch(`/api/admin/dealer-verifications/${dealerId}/agreement-documents`, { cache: "no-store" });
      const json = await res.json();
      if (json.success) setAgreementDocs(json.data);
    } catch (error) {
      console.error("Failed to load agreement documents", error);
    }
  };

  useEffect(() => {
    const loadDealer = async () => {
      try {
        const res  = await fetch(`/api/admin/dealer-verifications/${dealerId}`);
        const json = await res.json();

        if (json.success) {
          const d: DealerReviewData = json.data;
          setData(d);

          // ✅ seed edit form & language from DB
          setEditForm({
            companyName:    d.companyName    || "",
            companyAddress: d.companyAddress || "",
            gstNumber:      d.gstNumber      || "",
            panNumber:      d.panNumber      || "",
            cinNumber:      d.cinNumber      || "",
            companyType:    d.companyType    || "",
            ownerName:      d.ownerName      || "",
            ownerPhone:     d.ownerPhone     || "",
            ownerEmail:     d.ownerEmail     || "",
            ownerAadhaarNo: d.ownerAadhaarNo || "",
            bankName:       d.bankName       || "",
            accountNumber:  d.accountNumber  || "",
            beneficiaryName: d.beneficiaryName || "",
            ifscCode:       d.ifscCode       || "",
            bankBranch:     d.bankBranch     || "",
            accountType:    d.accountType    || "",
            ownerAddressLine1: d.ownerAddressLine1 || "",
            ownerCity:      d.ownerCity      || "",
            ownerDistrict:  d.ownerDistrict  || "",
            ownerState:     d.ownerState     || "",
            ownerPinCode:   d.ownerPinCode   || "",
            salesManagerName:   d.salesManagerName   || "",
            salesManagerEmail:  d.salesManagerEmail  || "",
            salesManagerMobile: d.salesManagerMobile || "",
            salespersonUserId:  d.salespersonUserId  || "",
          });
          setGstAddresses(d.gstAddresses ?? null);
          setAgreementLanguage(d.agreementLanguage || "english");
        } else {
          setData(null);
        }
      } catch (error) {
        console.error("Failed to load dealer review data", error);
        setData(null);
        setTracking(null);
      } finally {
        // Render the page as soon as the (fast) detail fetch resolves. The
        // agreement-tracking panel and duplicate-check load independently below
        // with their own loading states — they must NOT block the page, because
        // agreement-tracking can do a slow Digio sync.
        setLoading(false);
      }

      // Agreement tracking — own loading state (trackingLoading); fire-and-forget.
      loadAgreementTracking();
      loadAgreementDocuments();

      // Duplicate detection — non-blocking. If this errors we still show the
      // review page, just without the alert card.
      (async () => {
        try {
          const dupRes = await fetch(
            `/api/admin/dealer-verifications/${dealerId}/duplicate-check`
          );
          const dupJson = await dupRes.json();
          if (dupJson?.success) {
            setDuplicate({
              conflict: dupJson.conflict,
              existing: dupJson.existing,
              message: dupJson.message,
              isBranchDealer: dupJson.isBranchDealer,
            });
          }
        } catch (dupErr) {
          console.error("Failed to load duplicate-check", dupErr);
        }
      })();
    };

    if (dealerId) loadDealer();
  }, [dealerId]);

  // ─── edit handlers ─────────────────────────────────────────────────────────

  const handleEditField = (field: keyof CompanyEditForm) => (value: string) =>
    setEditForm((prev) => ({ ...prev, [field]: value }));

  // ─── GST address edit helpers ────────────────────────────────────────────────
  // Map an id-keyed mutation across principal + additional cards.
  const mutateGstAddress = (
    id: string,
    fn: (a: GstAddressUI) => GstAddressUI,
  ) =>
    setGstAddresses((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        principal: prev.principal.id === id ? fn(prev.principal) : prev.principal,
        additional: prev.additional.map((a) => (a.id === id ? fn(a) : a)),
      };
    });

  const handleGstFieldChange =
    (id: string) => (field: keyof GstAddressUI, value: string) =>
      mutateGstAddress(id, (a) => ({ ...a, [field]: value }));

  // Persist the gstAddresses object on its own (role checkboxes auto-save so the
  // admin can tag billing/dispatch/other directly, without entering edit mode).
  const persistGstAddresses = async (next: GstAddressesUI) => {
    try {
      setGstSaving(true);
      const res = await fetch(`/api/admin/dealer-verifications/${dealerId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gstAddresses: next }),
      });
      const json = await res.json();
      if (json.success) {
        setData((prev) => (prev ? { ...prev, gstAddresses: next } : prev));
      } else {
        toast.error(json.message || "Failed to save address roles");
      }
    } catch (err) {
      console.error("Save GST roles error:", err);
      toast.error("Failed to save address roles");
    } finally {
      setGstSaving(false);
    }
  };

  // Toggle a role checkbox → update state AND auto-save immediately.
  const handleGstToggleRole = (id: string) => (role: AddressRoleUI) => {
    if (!gstAddresses) return;
    const apply = (a: GstAddressUI): GstAddressUI => {
      if (a.id !== id) return a;
      const roles = Array.isArray(a.roles) ? a.roles : [];
      return {
        ...a,
        roles: roles.includes(role)
          ? roles.filter((r) => r !== role)
          : [...roles, role],
      };
    };
    const next: GstAddressesUI = {
      ...gstAddresses,
      principal: apply(gstAddresses.principal),
      additional: gstAddresses.additional.map(apply),
    };
    setGstAddresses(next);
    void persistGstAddresses(next);
  };

  const handleAddGstAddress = () =>
    setGstAddresses((prev) => {
      const base: GstAddressesUI =
        prev ?? {
          additionalCount: 0,
          principal: {
            id: "principal",
            label: "Principal Place of Business",
            addressLine1: "", city: "", district: "", state: "", pincode: "", raw: "",
            roles: [],
          },
          additional: [],
        };
      const nextIndex = base.additional.length + 1;
      return {
        ...base,
        additional: [
          ...base.additional,
          {
            id: `add-${Date.now()}-${nextIndex}`,
            label: `Additional Place ${nextIndex}`,
            addressLine1: "", city: "", district: "", state: "", pincode: "", raw: "",
            roles: [],
          },
        ],
      };
    });

  const handleRemoveGstAddress = (id: string) =>
    setGstAddresses((prev) =>
      prev
        ? { ...prev, additional: prev.additional.filter((a) => a.id !== id) }
        : prev,
    );

  // Cards as a flat, ordered list for rendering + role-count validation.
  const gstAddressCards: GstAddressUI[] = gstAddresses
    ? [gstAddresses.principal, ...gstAddresses.additional]
    : [];
  const billingCount = gstAddressCards.filter((a) => a.roles?.includes("billing")).length;
  const dispatchCount = gstAddressCards.filter((a) => a.roles?.includes("dispatch")).length;
  const gstRoleWarning =
    gstAddressCards.length > 0 && (billingCount !== 1 || dispatchCount !== 1);

  const handleCancelEdit = () => {
    if (!data) return;
    setEditForm({
      companyName:    data.companyName    || "",
      companyAddress: data.companyAddress || "",
      gstNumber:      data.gstNumber      || "",
      panNumber:      data.panNumber      || "",
      cinNumber:      data.cinNumber      || "",
      companyType:    data.companyType    || "",
      ownerName:      data.ownerName      || "",
      ownerPhone:     data.ownerPhone     || "",
      ownerEmail:     data.ownerEmail     || "",
      ownerAadhaarNo: data.ownerAadhaarNo || "",
      bankName:       data.bankName       || "",
      accountNumber:  data.accountNumber  || "",
      beneficiaryName: data.beneficiaryName || "",
      ifscCode:       data.ifscCode       || "",
      bankBranch:     data.bankBranch     || "",
      accountType:    data.accountType    || "",
      ownerAddressLine1: data.ownerAddressLine1 || "",
      ownerCity:      data.ownerCity      || "",
      ownerDistrict:  data.ownerDistrict  || "",
      ownerState:     data.ownerState     || "",
      ownerPinCode:   data.ownerPinCode   || "",
      salesManagerName:   data.salesManagerName   || "",
      salesManagerEmail:  data.salesManagerEmail  || "",
      salesManagerMobile: data.salesManagerMobile || "",
      salespersonUserId:  data.salespersonUserId  || "",
    });
    setGstAddresses(data.gstAddresses ?? null);
    setIsEditing(false);
  };

  const handleSaveEdit = async () => {
    setEditSaving(true);
    try {
      const res  = await fetch(`/api/admin/dealer-verifications/${dealerId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...editForm,
          // Sent only when picked — the server then fills name / email / mobile.
          salespersonUserId: editForm.salespersonUserId || undefined,
          ...(gstAddresses ? { gstAddresses } : {}),
        }),
      });
      const json = await res.json();
      if (!json.success) { toast.error(json.message || "Failed to save"); return; }

      // A newly picked salesperson's email and mobile come from the server.
      if (editForm.salespersonUserId && editForm.salespersonUserId !== (data?.salespersonUserId || "")) {
        const fresh = await fetch(`/api/admin/dealer-verifications/${dealerId}`)
          .then((r) => r.json())
          .catch(() => null);
        if (fresh?.success) {
          editForm.salesManagerName = fresh.data.salesManagerName || "";
          editForm.salesManagerEmail = fresh.data.salesManagerEmail || "";
          editForm.salesManagerMobile = fresh.data.salesManagerMobile || "";
        }
      }

      // optimistic local update so UI reflects new values immediately
      setData((prev) =>
        prev ? { ...prev, ...editForm, ...(gstAddresses ? { gstAddresses } : {}) } : prev,
      );
      setIsEditing(false);
    } catch (err) {
      console.error("Save error:", err);
      toast.error("Something went wrong while saving.");
    } finally {
      setEditSaving(false);
    }
  };

  // ─── agreement language handler ────────────────────────────────────────────

  const handleLanguageChange = async (value: string) => {
    setAgreementLanguage(value);
    setLangSaving(true);
    setLangSaved(false);
    try {
      const res  = await fetch(`/api/admin/dealer-verifications/${dealerId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agreementLanguage: value }),
      });
      const json = await res.json();
      if (json.success) {
        setLangSaved(true);
        setTimeout(() => setLangSaved(false), 3000);
      } else {
        toast.error(json.message || "Failed to save language");
      }
    } catch (err) {
      console.error("Language save error:", err);
    } finally {
      setLangSaving(false);
    }
  };

  // ─── derived values ────────────────────────────────────────────────────────

  const documentCountLabel = useMemo(() => {
    const count = data?.documents?.length || 0;
    return count > 0 ? `${count} uploaded` : "No documents uploaded";
  }, [data?.documents]);

  const agreementStatusForUi    = tracking?.agreementStatus || data?.agreement?.status || null;
  const normalizedAgreementStatus = (agreementStatusForUi || "").toLowerCase();

  const hasInitiatedAgreement = !!(
    tracking?.requestId || tracking?.agreementId ||
    ["sent_for_signature","sent_to_external_party","sign_pending","viewed","partially_signed","signed","completed"]
      .includes(normalizedAgreementStatus)
  );

  const isAgreementCompleted = normalizedAgreementStatus === "completed";

  // E-225 — scrap / new+scrap dealers sign on paper: no Digio, no signer table,
  // no audit trail. The whole agreement panel changes shape for them, so this
  // one flag drives every branch below rather than each check re-deriving it.
  const isManualAgreement = usesManualAgreement(data?.dealerType);

  const verificationChecklist = useMemo(() => ({
    companyReady:   !!(data?.companyName && data?.gstNumber && data?.panNumber && data?.companyType),
    documentsReady: (data?.documents?.length || 0) > 0,
    bankReady:      !!(data?.bankName && data?.accountNumber && data?.beneficiaryName && data?.ifscCode),
    // A manual-mode dealer is never blocked on their agreement (they can be
    // approved without one — the panel warns instead), so the checklist follows
    // the same rule the approve route does rather than showing a red item the
    // admin has no way to clear.
    agreementReady: data?.financeEnabled && !usesManualAgreement(data?.dealerType)
      ? (agreementStatusForUi || "").toLowerCase() === "completed"
      : true,
  }), [data, agreementStatusForUi]);

  const signedAgreementReady = ["signed","completed"].includes((agreementStatusForUi || "").toLowerCase());
  const isRejected           = (data?.onboardingStatus || "").toLowerCase() === "rejected";
  // The iTarang counter-signer is only captured/shown on this page for WhatsApp
  // dealers — web dealers carry their iTarang signatory from the Step-5 wizard
  // config (data.agreement.itarangSignatory1), so the admin neither enters nor
  // sees an iTarang Signers block for them.
  const isWhatsAppDealer     = (data?.source || "web").toLowerCase() === "whatsapp";

  // Primary signer = the dealer signer on the executed agreement. Once signing
  // completes, the reliable source is the synced signers table (tracking), which
  // Digio populates with the real name/email — the stored agreement snapshot is
  // often blank (WhatsApp dealers never fill a Step-5 signatory). Fall back to
  // the snapshot fields so nothing regresses for web dealers.
  const primarySigner = useMemo(() => {
    const dealerSigner = tracking?.signers?.find((s) => s.signerRole === "dealer");
    const trackedName =
      dealerSigner?.signerName && dealerSigner.signerName !== "Not available"
        ? dealerSigner.signerName
        : "";
    const name =
      trackedName ||
      data?.agreement?.signerName ||
      data?.agreement?.dealerSignerName ||
      "";
    const email =
      dealerSigner?.signerEmail ||
      data?.agreement?.signerEmail ||
      data?.agreement?.dealerSignerEmail ||
      "";
    return { name, email };
  }, [tracking?.signers, data?.agreement]);

  // Post-approval finance enablement (Enable Finance → sign → Activate Finance).
  // Both endpoints are guarded server-side; this only drives the UI state.
  const handleFinanceAction = async (action: "enable" | "activate") => {
    if (data?.onboardingStatus === "rejected") {
      toast.error("This application is rejected and locked.");
      return;
    }
    setFinanceBusy(true);
    try {
      const res = await fetch(
        `/api/admin/dealer-verifications/${dealerId}/${action}-finance`,
        { method: "POST" },
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.message || `Failed to ${action} finance`);
        return;
      }
      toast.success(json.message);
      await reloadDealer();
    } catch (error: any) {
      console.error(`${action} finance failed`, error);
      toast.error(error?.message || `Failed to ${action} finance`);
    } finally {
      setFinanceBusy(false);
    }
  };

  const reloadDealer = async () => {
    try {
      const [dr, tr] = await Promise.all([
        fetch(`/api/admin/dealer-verifications/${dealerId}`, { cache: "no-store" }),
        fetch(`/api/admin/dealer-verifications/${dealerId}/agreement-tracking`, { cache: "no-store" }),
      ]);
      const dj = await dr.json();
      const tj = await tr.json();
      if (dj.success) setData(dj.data);
      if (tj.success) setTracking(tj.data);
    } catch (error) {
      console.error("Failed to refresh", error);
    }
    await loadAgreementDocuments();
  };

  // ─── live agreement status ────────────────────────────────────────────────
  // Nothing pushes Digio signing events into this app (no dealer-agreement
  // webhook), so while an e-sign agreement is in flight we poll the (fast)
  // tracking endpoint. Each hit makes the server run the full refresh in the
  // background; the next tick picks up "completed" and the Download Signed
  // Agreement / Download Audit Trail buttons appear without anyone clicking
  // Refresh Status. Stops on any terminal status, and skips ticks while the tab
  // is hidden — but refetches the moment it is focused again, which is the
  // common case (sales_head signs as the iTarang signatory in another tab).
  const shouldPollAgreement =
    !isManualAgreement &&
    !isRejected &&
    hasInitiatedAgreement &&
    !TERMINAL_AGREEMENT_STATUSES.includes(normalizedAgreementStatus);

  useEffect(() => {
    if (!shouldPollAgreement) return;
    let cancelled = false;
    let inFlight = false;

    const tick = async () => {
      if (cancelled || inFlight) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        await loadAgreementTracking({ silent: true });
      } finally {
        inFlight = false;
      }
    };

    const intervalId = setInterval(tick, AGREEMENT_POLL_INTERVAL_MS);
    const onFocus = () => { void tick(); };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void tick();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      clearInterval(intervalId);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldPollAgreement, dealerId]);

  // When the poll observes the flip to "completed", pull the dealer detail once
  // too so data.agreement (status, signedAgreementUrl), the checklist and the
  // badges agree with the tracking panel.
  const prevAgreementStatusRef = useRef<string>(normalizedAgreementStatus);
  useEffect(() => {
    const prev = prevAgreementStatusRef.current;
    prevAgreementStatusRef.current = normalizedAgreementStatus;
    if (normalizedAgreementStatus === "completed" && prev !== "completed" && prev !== "") {
      void reloadDealer();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalizedAgreementStatus]);

  const handleCancelCorrection = async () => {
    if (cancellingCorrection) return;
    if (!window.confirm(
      "Cancel this correction request? The dealer's link will stop working and the application returns to review.",
    )) return;
    setCancellingCorrection(true);
    try {
      const res = await fetch(
        `/api/admin/dealer-verifications/${dealerId}/cancel-correction`,
        { method: "POST" },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        toast.error(json?.message || `Cancel failed (HTTP ${res.status})`);
        return;
      }
      toast.success(json.message || "Correction request cancelled");
      await reloadDealer();
    } catch (err) {
      console.error("Cancel correction failed", err);
      toast.error("Cancel failed");
    } finally {
      setCancellingCorrection(false);
    }
  };

  const handleDocUpload = async () => {
    if (!docUploadFile) { toast.error("Choose a file to upload."); return; }
    if (!docUploadType) { toast.error("Select a document type."); return; }
    setDocUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", docUploadFile);
      fd.append("documentType", docUploadType);
      fd.append("mode", docUploadMode);
      const res = await fetch(
        `/api/admin/dealer-verifications/${dealerId}/upload-document`,
        { method: "POST", body: fd },
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.message || "Upload failed");
        return;
      }
      toast.success(json.message || "Document uploaded");
      setDocUploadFile(null);
      await reloadDealer();
    } catch (err) {
      console.error("Admin doc upload failed", err);
      toast.error("Upload failed");
    } finally {
      setDocUploading(false);
    }
  };

  const handleAuditTrailDownload = async () => {
    if (!hasInitiatedAgreement) { toast.error("Agreement has not been initiated yet."); return; }
    if (!isAgreementCompleted)  { toast.error("Audit trail available only after agreement completion."); return; }

    setAuditTrailLoading(true);
    try {
      const res = await fetch(`/api/admin/dealer-verifications/${dealerId}/audit-trail`);
      const ct = res.headers.get("content-type") || "";

      if (!res.ok) {
        if (ct.includes("json")) {
          const err = await res.json().catch(() => null);
          toast.error(err?.message || `Audit trail download failed (HTTP ${res.status})`);
        } else {
          toast.error(`Audit trail download failed (HTTP ${res.status})`);
        }
        return;
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `audit-trail-${dealerId}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err: any) {
      toast.error(err?.message || "Failed to download audit trail");
    } finally {
      setAuditTrailLoading(false);
    }
  };

  // ID 55: the system reads the files and checks them against the dealer and
  // Digio. Anything that does not verify comes back 422 with the reasons; the
  // admin can then send the same files for a SECOND approval with a reason
  // (E-318) — they cannot complete the agreement on their own word. After
  // completion the same handler ADDS files (more audit trails) without touching
  // the status.
  const handleManualUpload = async (opts: { confirm?: boolean; addOnly?: boolean } = {}) => {
    if (!opts.addOnly && !manualSignedFile) {
      toast.error("Select the signed agreement PDF.");
      return;
    }
    // The audit trail is a Digio artefact. A paper agreement has none, so it is
    // only demanded when this upload is rescuing a stalled e-sign.
    if (!opts.addOnly && !isManualAgreement && manualAuditFiles.length === 0) {
      toast.error("Select the signed agreement PDF and at least one audit trail PDF.");
      return;
    }
    if (opts.addOnly && !manualSignedFile && manualAuditFiles.length === 0) {
      toast.error("Select at least one file to add.");
      return;
    }
    if (opts.confirm && manualMismatchReason.trim().length < OVERRIDE_REASON_MIN) {
      toast.error(`Give a reason (at least ${OVERRIDE_REASON_MIN} characters) to send these documents for approval.`);
      return;
    }
    setManualUploading(true);
    try {
      const fd = new FormData();
      if (manualSignedFile) fd.append("signedAgreement", manualSignedFile);
      for (const f of manualAuditFiles) fd.append("auditTrail", f);
      if (manualAgreementRef.trim()) fd.append("agreementRef", manualAgreementRef.trim());
      if (manualSignedOn) fd.append("agreementSignedOn", manualSignedOn);
      if (opts.confirm) {
        fd.append("requestApproval", "true");
        fd.append("mismatchReason", manualMismatchReason.trim());
      }

      const res = await fetch(
        `/api/admin/dealer-verifications/${dealerId}/upload-signed-agreement`,
        { method: "POST", body: fd },
      );
      let json: any = null;
      try { json = await res.json(); } catch { /* non-JSON body */ }
      if (res.status === 422 && json?.needsConfirmation) {
        setManualCheck({ verdict: json.verdict, reasons: json.reasons ?? [], read: json.read });
        toast.error(json.message || "The documents could not be verified for this dealer.");
        return;
      }
      if (!res.ok || !json?.success) {
        toast.error(json?.message || `Upload failed (HTTP ${res.status})`);
        return;
      }
      toast.success(json.message || (json.pendingApproval ? "Sent for a second approval." : "Agreement marked completed."));
      setManualSignedFile(null);
      setManualAuditFiles([]);
      setManualAgreementRef("");
      setManualSignedOn("");
      setManualCheck(null);
      setManualMismatchReason("");
      await reloadDealer();
    } catch (err: any) {
      toast.error(err?.message || "Something went wrong while uploading documents");
    } finally {
      setManualUploading(false);
    }
  };

  // E-318 — approve / reject (a second person) or withdraw (the uploader).
  const handleOverrideDecision = async (requestId: string, action: "approve" | "reject" | "withdraw") => {
    if (action === "reject" && overrideNote.trim().length < 5) {
      toast.error("Give a reason for rejecting (at least 5 characters).");
      return;
    }
    setOverrideBusy(true);
    try {
      const res = await fetch(
        `/api/admin/dealer-verifications/${dealerId}/agreement-override/${requestId}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, note: overrideNote.trim() || undefined }),
        },
      );
      let json: { success?: boolean; message?: string } | null = null;
      try { json = await res.json(); } catch { /* non-JSON body */ }
      if (!res.ok || !json?.success) {
        toast.error(json?.message || `Could not record the decision (HTTP ${res.status})`);
        if (res.status === 409) await reloadDealer();
        return;
      }
      toast.success(json.message || "Decision recorded.");
      setOverrideNote("");
      await reloadDealer();
    } catch (err) {
      toast.error((err instanceof Error && err.message) || "Something went wrong while recording the decision");
    } finally {
      setOverrideBusy(false);
    }
  };

  const agreementDocuments = agreementDocs?.documents ?? [];
  const pendingOverride = agreementDocs?.overrideRequests.find((r) => r.status === "pending") ?? null;
  const fmtDocTime = (v: string) =>
    new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

  const pendingOverridePanel = pendingOverride && (
    <div className="mt-6 rounded-2xl border border-amber-300 bg-amber-50 p-5">
      <p className="text-sm font-semibold text-amber-900">
        {pendingOverride.addOnly
          ? "Documents waiting for a second approval"
          : "Agreement upload waiting for a second approval"}
      </p>
      <p className="mt-1 text-xs text-amber-800">
        Sent by <strong>{pendingOverride.requestedBy ?? "—"}</strong> on {fmtDocTime(pendingOverride.requestedAt)}.
        The system could not verify these documents
        {pendingOverride.addOnly ? "" : ", so the agreement is not marked completed"} until someone else approves them.
      </p>
      <ul className="mt-2 list-disc pl-5 text-xs text-red-700">
        {pendingOverride.reasons.map((r) => <li key={r}>{r}</li>)}
      </ul>
      <p className="mt-2 text-xs text-slate-700">
        <span className="font-semibold">Uploader&apos;s reason:</span> {pendingOverride.requestReason}
      </p>
      {(pendingOverride.typedSignedOn || pendingOverride.typedRef || pendingOverride.read?.signedOn) && (
        <p className="mt-1 text-xs text-slate-600">
          {pendingOverride.read?.signedOn ? `Read from the documents: signed ${pendingOverride.read.signedOn}. ` : "No signing date was read. "}
          {pendingOverride.typedSignedOn ? `Entered by the uploader: signed ${pendingOverride.typedSignedOn}. ` : ""}
          {pendingOverride.typedRef ? `Entered reference: ${pendingOverride.typedRef}. ` : ""}
          {pendingOverride.typedSignedOn || pendingOverride.typedRef ? "Approving records the entered values." : ""}
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {agreementDocuments
          .filter((d) => d.overrideRequestId === pendingOverride.id)
          .map((d) => (
            <a
              key={d.id}
              href={`/api/admin/dealer-verifications/${dealerId}/agreement-documents/${d.id}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-amber-100"
            >
              <FileText className="h-3.5 w-3.5" />
              {d.fileName || AGREEMENT_DOC_KIND[d.kind] || d.kind}
            </a>
          ))}
      </div>
      {viewOnly ? null : pendingOverride.canDecide ? (
        <>
          <input
            type="text"
            value={overrideNote}
            onChange={(e) => setOverrideNote(e.target.value)}
            placeholder="Note (required to reject)"
            className="mt-3 h-9 w-full rounded-lg border border-amber-200 bg-white px-3 text-sm outline-none focus:border-amber-400"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => handleOverrideDecision(pendingOverride.id, "approve")}
              disabled={overrideBusy || isRejected}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {pendingOverride.addOnly ? "Approve and add documents" : "Approve and mark completed"}
            </button>
            <button
              type="button"
              onClick={() => handleOverrideDecision(pendingOverride.id, "reject")}
              disabled={overrideBusy || overrideNote.trim().length < 5}
              className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
            >
              Reject
            </button>
          </div>
        </>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p className="text-xs text-amber-800">
            You sent this — another Sales Head or the CEO has to approve it.
          </p>
          {pendingOverride.canWithdraw && (
            <button
              type="button"
              onClick={() => handleOverrideDecision(pendingOverride.id, "withdraw")}
              disabled={overrideBusy}
              className="inline-flex items-center gap-2 rounded-xl border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
            >
              Withdraw
            </button>
          )}
        </div>
      )}
    </div>
  );

  // ID 55 point 7 — every uploaded file is listed and downloadable, not only
  // the first signed agreement / audit trail the buttons above serve.
  const agreementDocumentsPanel = agreementDocuments.length > 0 && (
    <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-5">
      <p className="text-sm font-semibold text-slate-900">Uploaded agreement documents</p>
      <p className="mt-1 text-xs text-slate-500">
        Every file uploaded by hand for this agreement, with what the system made of it.
      </p>
      <div className="mt-3 divide-y divide-slate-100">
        {agreementDocuments.map((d) => (
          <div key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-800">
                {d.fileName || AGREEMENT_DOC_KIND[d.kind] || d.kind}
              </p>
              <p className="text-xs text-slate-500">
                {AGREEMENT_DOC_KIND[d.kind] || d.kind} · {d.uploadedBy ?? "—"} · {fmtDocTime(d.uploadedAt)}
                {d.selfConfirmedReason ? ` · saved by the uploader with reason: ${d.selfConfirmedReason}` : ""}
              </p>
            </div>
            <span
              className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                d.status === "pending_approval"
                  ? "border-amber-200 bg-amber-50 text-amber-700"
                  : d.status === "rejected"
                    ? "border-red-200 bg-red-50 text-red-700"
                    : d.verdict === "verified"
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                      : "border-slate-200 bg-slate-50 text-slate-600"
              }`}
            >
              {d.status === "pending_approval"
                ? "Waiting for approval"
                : d.status === "rejected"
                  ? "Not accepted"
                  : d.verdict === "verified"
                    ? "Verified"
                    : d.overrideRequestId
                      ? "Accepted on second approval"
                      : "Accepted — not verified"}
            </span>
            <a
              href={`/api/admin/dealer-verifications/${dealerId}/agreement-documents/${d.id}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" /> Download
            </a>
          </div>
        ))}
      </div>
    </div>
  );

  const manualCheckPanel = manualCheck && (
    <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4">
      <p className="text-sm font-semibold text-red-800">
        {manualCheck.verdict === "unreadable"
          ? "The system could not read these files"
          : "These documents could not be verified for this dealer"}
      </p>
      <ul className="mt-1.5 list-disc pl-5 text-xs text-red-700">
        {manualCheck.reasons.map((r) => <li key={r}>{r}</li>)}
      </ul>
      {manualCheck.read?.signers && manualCheck.read.signers.length > 0 && (
        <p className="mt-2 text-xs text-slate-600">
          Read: {manualCheck.read.signers.map((sg) => `${sg.name ?? "?"}${sg.signedAt ? ` (${sg.signedAt})` : ""}`).join(", ")}
          {manualCheck.read.documentId ? ` · document ${manualCheck.read.documentId}` : ""}
        </p>
      )}
      {pendingOverride ? (
        <p className="mt-3 text-xs text-red-700">
          Another upload for this dealer is already waiting for a second approval. It has to be decided or
          withdrawn before a new one can be sent.
        </p>
      ) : (
        <>
          <label className="mt-3 block text-[11px] font-semibold uppercase tracking-[0.14em] text-red-700">
            Send for a second approval — reason
          </label>
          <p className="mt-1 text-xs text-slate-600">
            You cannot save these on your own. Another Sales Head or the CEO will see the files, what did not
            verify and your reason, and decide. The agreement status does not change until they approve.
          </p>
          <input
            type="text"
            value={manualMismatchReason}
            onChange={(e) => setManualMismatchReason(e.target.value)}
            placeholder="e.g. scan is of the signed copy; GSTIN changed after onboarding"
            className="mt-1 h-9 w-full rounded-lg border border-red-200 bg-white px-3 text-sm outline-none focus:border-red-400"
          />
          <button
            type="button"
            onClick={() => handleManualUpload({ confirm: true, addOnly: isAgreementCompleted })}
            disabled={manualUploading || manualMismatchReason.trim().length < OVERRIDE_REASON_MIN}
            className="mt-2 inline-flex items-center gap-2 rounded-xl bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
          >
            Send for approval
          </button>
          {manualMismatchReason.trim().length < OVERRIDE_REASON_MIN && (
            <span className="ml-2 text-[11px] text-slate-500">
              At least {OVERRIDE_REASON_MIN} characters.
            </span>
          )}
        </>
      )}
    </div>
  );

  const handleAgreementAction = async (action: "initiate" | "refresh" | "reinitiate" | "retry") => {
    if (data?.onboardingStatus === "rejected") { toast.error("This application is rejected and locked."); return; }

    // Resolve the iTarang signer: admin-entered form wins, else any saved config.
    const itarang1 = (itarangSigner.name || itarangSigner.email || itarangSigner.mobile)
      ? {
          name: itarangSigner.name.trim(),
          email: itarangSigner.email.trim(),
          mobile: itarangSigner.mobile.replace(/[^\d]/g, ""),
          signingMethod: "aadhaar_esign",
        }
      : data?.agreement?.itarangSignatory1 || null;

    // iTarang signer 2 is optional: only included (and validated) if the admin
    // started filling it in. Empty → null so we don't fabricate a 3rd signer.
    const itarang2Started = showSigner2 && !!(itarangSigner2.name || itarangSigner2.email || itarangSigner2.mobile);
    const itarang2 = itarang2Started
      ? {
          name: itarangSigner2.name.trim(),
          email: itarangSigner2.email.trim(),
          mobile: itarangSigner2.mobile.replace(/[^\d]/g, ""),
          signingMethod: "aadhaar_esign",
        }
      : data?.agreement?.itarangSignatory2 || null;

    if (action === "initiate" || action === "reinitiate") {
      const isEmail = (v?: string | null) => !!v && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
      const isPhone = (v?: string | null) => !!v && v.replace(/[^\d]/g, "").length >= 10;

      if (!itarang1?.name || !isEmail(itarang1?.email) || !isPhone(itarang1?.mobile)) {
        toast.error(`Enter the ${firm} Signer 1 name, a valid email, and a 10-digit phone before initiating.`);
        return;
      }
      if (itarang2Started && (!itarang2?.name || !isEmail(itarang2?.email) || !isPhone(itarang2?.mobile))) {
        toast.error(`${firm} Signer 2 is optional, but if added it needs a valid name, email, and 10-digit phone.`);
        return;
      }
    }

    setAgreementActionLoading(action);
    try {
      const payload = action === "initiate" || action === "reinitiate"
        ? { agreementConfig: {
            agreementName: data?.agreement?.agreementName || "Dealer Finance Enablement Agreement",
            agreementVersion: "v1.0",
            dateOfSigning: data?.agreement?.dateOfSigning || "",
            mouDate: data?.agreement?.mouDate || "",
            financierName: data?.agreement?.financierName || "",
            dealerSignerName: data?.agreement?.dealerSignerName || "",
            dealerSignerDesignation: data?.agreement?.dealerSignerDesignation || "",
            dealerSignerEmail: data?.agreement?.dealerSignerEmail || "",
            dealerSignerPhone: data?.agreement?.dealerSignerPhone || "",
            dealerSigningMethod: data?.agreement?.dealerSigningMethod || "",
            financierSignatory: data?.agreement?.financierSignatory || null,
            itarangSignatory1:  itarang1,
            itarangSignatory2:  itarang2,
            signingOrder: ["dealer","financier","itarang_1","itarang_2"],
            isOemFinancing: !!data?.agreement?.isOemFinancing,
            vehicleType: data?.agreement?.vehicleType || "",
            manufacturer: data?.agreement?.manufacturer || "",
            brand: data?.agreement?.brand || "",
            statePresence: data?.agreement?.statePresence || "",
          }}
        : {};

      const res  = await fetch(`/api/admin/dealer-verifications/${dealerId}/${AGREEMENT_ACTION_ROUTES[action]}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "initiate" || action === "reinitiate" ? payload : {}),
      });
      let json: any = null;
      try { json = await res.json(); } catch { json = null; }
      if (!res.ok || !json?.success) { toast.error(json?.message || "Agreement action failed"); return; }
      await reloadDealer();
    } catch (error) {
      console.error(`Failed to ${action} agreement`, error);
      toast.error("Something went wrong while processing agreement action");
    } finally {
      setAgreementActionLoading(null);
    }
  };

  // ID 56 — set the salesperson straight from the Review Action blocker. The
  // PATCH fills name / email / mobile from the picked user (ID 66).
  const handleQuickSetSalesperson = async (salespersonUserId: string): Promise<boolean> => {
    try {
      const res = await fetch(`/api/admin/dealer-verifications/${dealerId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ salespersonUserId }),
      });
      let json: any = null;
      try { json = await res.json(); } catch { /* non-JSON body */ }
      if (!res.ok || !json?.success) {
        toast.error(json?.message || `Could not save the salesperson (HTTP ${res.status})`);
        return false;
      }
      toast.success("Salesperson saved — you can approve now.");
      await reloadDealer();
      return true;
    } catch (err: any) {
      toast.error(err?.message || "Something went wrong while saving the salesperson");
      return false;
    }
  };

  const handleApprove = async () => {
    setSubmitting(true);
    try {
      const res = await fetch(`/api/admin/dealer-verifications/${dealerId}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acknowledgeBranch: branchAck }),
      });
      let json: any = null;
      try { json = await res.json(); } catch { /* non-JSON body */ }
      if (!res.ok || !json?.success) {
        // ID 56 — the "upload the audit trail yourself" hint is long; keep it
        // on screen long enough to read and act on.
        toast.error(json?.message || `Approve failed (HTTP ${res.status})`,
          json?.details?.canUploadAuditTrail ? { duration: 20_000 } : undefined);
        return;
      }
      router.push(queueHref);
    } catch (err: any) {
      toast.error(err?.message || "Something went wrong while approving");
    } finally { setSubmitting(false); }
  };

  // TEST-ONLY: skip the Digio agreement + signing flow and approve the dealer
  // directly. Hits the same /approve endpoint with devBypassAgreement so the
  // dealer still gets real credentials + welcome email/WhatsApp, just without
  // the signing round-trip. Not part of the normal production path.
  const handleDevApprove = () => {
    if (data?.onboardingStatus === "rejected") { toast.error("This application is rejected and locked."); return; }
    setDevApproveDialogOpen(true);
  };

  const confirmDevApprove = async () => {
    setDevApproveDialogOpen(false);
    setSubmitting(true);
    try {
      const res = await fetch(`/api/admin/dealer-verifications/${dealerId}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acknowledgeBranch: true, devBypassAgreement: true }),
      });
      let json: any = null;
      try { json = await res.json(); } catch { /* non-JSON body */ }
      if (!res.ok || !json?.success) {
        toast.error(json?.message || `Direct approve failed (HTTP ${res.status})`);
        return;
      }
      toast.success(json?.emailSent ? "Dealer approved — welcome credentials sent." : "Dealer approved.");
      router.push(queueHref);
    } catch (err: any) {
      toast.error(err?.message || "Something went wrong while approving");
    } finally { setSubmitting(false); }
  };

  const handleCorrection = () => {
    setCorrectionDialogOpen(true);
  };

  const handleReject = async () => {
    setSubmitting(true);
    try {
      const res = await fetch(`/api/admin/dealer-verifications/${dealerId}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ remarks }),
      });
      let json: any = null;
      try { json = await res.json(); } catch { /* non-JSON body */ }
      if (!res.ok || !json?.success) {
        toast.error(json?.message || `Reject failed (HTTP ${res.status})`);
        return;
      }
      router.push(queueHref);
    } catch (err: any) {
      toast.error(err?.message || "Something went wrong while rejecting");
    } finally { setSubmitting(false); }
  };

  // ─── loading / error states ────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="rounded-[28px] border border-slate-200 bg-white p-6 text-sm text-slate-500 shadow-sm">
        Loading dealer review...
      </div>
    );
  }

  if (!data) {
    return (
      <div className="rounded-[28px] border border-rose-200 bg-rose-50 p-6 text-sm text-rose-600 shadow-sm">
        Dealer review data not found.
      </div>
    );
  }

  // ✅ NEW — Edit / Save / Cancel button cluster for the section header
  const companyCardHeaderRight = viewOnly ? null : (
    <div className="flex items-center gap-2">
      {isEditing ? (
        <>
          <button
            onClick={handleCancelEdit}
            disabled={editSaving}
            className="inline-flex items-center gap-1.5 rounded-2xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
          >
            <X className="h-3.5 w-3.5" /> Cancel
          </button>
          <button
            onClick={handleSaveEdit}
            disabled={editSaving}
            className="inline-flex items-center gap-1.5 rounded-2xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {editSaving ? "Saving…" : "Save Changes"}
          </button>
        </>
      ) : (
        <button
          onClick={() => setIsEditing(true)}
          className="inline-flex items-center gap-1.5 rounded-2xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
        >
          <Pencil className="h-3.5 w-3.5" /> Edit
        </button>
      )}
    </div>
  );

  // ─── render ────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-8">

      {/* ── page header (unchanged) ── */}
      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28 }}
        className="rounded-[28px] border border-slate-200 bg-white p-6 shadow-sm"
      >
        <div className="flex flex-col gap-5 xl:flex-row xl:items-center xl:justify-between">
          <div>
            <p className="text-sm font-medium uppercase tracking-[0.18em] text-slate-400">Dealer Review</p>
            <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-900">
              {[data.ownerName, data.companyName].map((v) => (v || "").trim()).filter(Boolean).join(" / ") || "Dealer Application"}
            </h1>
            <p className="mt-2 max-w-2xl text-sm text-slate-500">
              Validate company data, uploaded documents, and agreement workflow before final activation.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {(data.source || "web").toLowerCase() === "whatsapp" && (
              <span
                title={`Collected via the WhatsApp onboarding bot${data.waPhone ? ` (+${data.waPhone})` : ""}. Fields were auto-extracted; review the verification warnings below.`}
                className="inline-flex items-center gap-1.5 rounded-2xl border border-green-200 bg-green-50 px-3 py-2 text-xs font-semibold text-green-700"
              >
                <MessageCircle className="h-3.5 w-3.5" />
                WhatsApp{data.waPhone ? ` · +${data.waPhone}` : ""}
              </span>
            )}
            <StatusBadge value={data.onboardingStatus} />
            <StatusBadge value={data.reviewStatus} />
            {data.approvedByTag ? (
              <span
                className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold ${
                  data.approvedByTag === "CEO approved"
                    ? "border-violet-200 bg-violet-50 text-violet-700"
                    : "border-sky-200 bg-sky-50 text-sky-700"
                }`}
              >
                {data.approvedByTag}
              </span>
            ) : null}
            {data.financeEnabled ? <AgreementBadge value={agreementStatusForUi} /> : null}
            {!data.trontek && <a
              href={`/admin/dealer-verification/${dealerId}/nbfcs`}
              className="inline-flex items-center gap-1.5 rounded-2xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:border-slate-400 hover:bg-slate-50"
              title="NBFCs explicitly blocked for this dealer. By default, all geo-matched NBFCs auto-enroll into Section G."
            >
              <Landmark className="h-3.5 w-3.5" />
              Excluded NBFCs
            </a>}
            {data.trontek && (
              <span className="rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700">
                Trontek{viewOnly ? " · View only" : ""}
              </span>
            )}
            {/* TEST-ONLY: skip agreement + signing, approve dealer directly. */}
            {!viewOnly && <button
              type="button"
              onClick={handleDevApprove}
              disabled={submitting || isRejected}
              title={`${onTrontek ? "Skips" : "Testing only — skips"} the agreement & signing flow and approves the dealer directly, sending login credentials + welcome message.`}
              className="group inline-flex items-center gap-1.5 rounded-2xl border border-violet-200/80 bg-gradient-to-b from-white to-violet-50/60 px-3 py-2 text-xs font-semibold text-violet-700 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition hover:border-violet-300 hover:from-violet-50 hover:to-violet-50 hover:shadow-[0_2px_8px_rgba(139,92,246,0.12)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Zap className="h-3.5 w-3.5 text-violet-500 transition group-hover:text-violet-600" />
              {submitting ? "Approving…" : "Direct Approve"}
              {!onTrontek && <span className="rounded-full bg-violet-100/80 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-[0.08em] text-violet-500">
                Test
              </span>}
            </button>}
          </div>
        </div>

        {data.onboardingStatus === "correction_requested" && (
          <div className="mt-6 rounded-2xl border border-orange-200 bg-orange-50 p-4 text-sm text-orange-800">
            <div className="flex items-start gap-3">
              <CircleAlert className="mt-0.5 h-4 w-4" />
              <div>
                <p className="font-semibold">Correction Requested</p>
                <p className="mt-1">Admin has requested corrections for this application. Update the required details and save the form for re-validation.</p>
                {data?.correctionRemarks && <p className="mt-2 text-xs"><strong>Remarks:</strong> {data.correctionRemarks}</p>}
                {!viewOnly && <button
                  type="button"
                  onClick={handleCancelCorrection}
                  disabled={cancellingCorrection}
                  className="mt-3 inline-flex items-center gap-2 rounded-full border border-orange-300 bg-white px-3 py-1.5 text-xs font-semibold text-orange-700 transition hover:bg-orange-100 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {cancellingCorrection ? "Cancelling…" : "Cancel correction request"}
                </button>}
              </div>
            </div>
          </div>
        )}

        {data.onboardingStatus === "rejected" && (
          <div className="mt-6 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
            <div className="flex items-start gap-3">
              <XCircle className="mt-0.5 h-4 w-4" />
              <div>
                <p className="font-semibold">Application Rejected</p>
                <p className="mt-1">This onboarding application has been rejected and is now locked.</p>
                {data?.rejectionRemarks && <p className="mt-2 text-xs"><strong>Reason:</strong> {data.rejectionRemarks}</p>}
              </div>
            </div>
          </div>
        )}

        {Array.isArray(data.verificationWarnings) && data.verificationWarnings.length > 0 && (
          <div className="mt-6 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-4 w-4" />
              <div>
                <p className="font-semibold">
                  {data.verificationWarnings.length} verification warning
                  {data.verificationWarnings.length !== 1 ? "s" : ""} from automated checks
                </p>
                <p className="mt-1 text-xs text-rose-600">
                  The WhatsApp bot ran document checks (Decentro) during collection. These did not pass cleanly — verify manually before approving.
                </p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-xs">
                  {data.verificationWarnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        )}

        <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-2xl bg-slate-50 p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">Submitted At</p>
            <p className="mt-2 text-sm font-medium text-slate-900">
              {data.submittedAt ? new Date(data.submittedAt).toLocaleString() : "Not available"}
            </p>
          </div>
          {/* E-202 — what the dealer sells. Kept beside Company Type (the legal
              structure) so the two are never confused during review. */}
          <div className="rounded-2xl bg-slate-50 p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">Dealer Type</p>
            <p className="mt-2 text-sm font-medium text-slate-900">
              <DealerTypeBadge value={data.dealerType} />
            </p>
          </div>
          <div className="rounded-2xl bg-slate-50 p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">Company Type</p>
            <p className="mt-2 text-sm font-medium capitalize text-slate-900">
              {(data.companyType || "Not available").replaceAll("_", " ")}
            </p>
          </div>
          <div className="rounded-2xl bg-slate-50 p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">Document Status</p>
            <p className="mt-2 text-sm font-medium text-slate-900">{documentCountLabel}</p>
          </div>
        </div>

        <div className="mt-6 rounded-2xl border border-slate-200 bg-slate-50 p-4">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">Verification Progress</p>
          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {[
              { label: "Company Details",    ready: verificationChecklist.companyReady },
              { label: "Documents Uploaded", ready: verificationChecklist.documentsReady },
              { label: "Bank Details",       ready: verificationChecklist.bankReady },
              { label: data.financeEnabled ? "Agreement" : "No Finance Agreement", ready: verificationChecklist.agreementReady },
            ].map(({ label, ready }) => (
              <div key={label} className="flex items-center gap-2 rounded-xl bg-white px-4 py-3 text-sm font-medium text-slate-700">
                {ready ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <Clock3 className="h-4 w-4 text-amber-500" />}
                {label}
              </div>
            ))}
          </div>
        </div>
      </motion.div>

      {/* ── main grid ── */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-6">

          {/* ✅ SECTION 1 — Company Details (now editable) */}
          <SectionCard
            title="Section 1 — Company Details"
            subtitle="Review legal entity details, registered identifiers, and payout information."
            icon={<Building2 className="h-5 w-5" />}
            headerRight={companyCardHeaderRight}
          >
            {/* editing hint banner */}
            {isEditing && (
              <div className="mb-4 flex items-center gap-2 rounded-2xl border border-blue-200 bg-blue-50 px-4 py-3">
                <Pencil className="h-4 w-4 text-blue-500" />
                <p className="text-sm font-medium text-blue-700">
                  Editing mode — click Save Changes to persist to the database.
                </p>
              </div>
            )}

            <SubsectionHeading label="Company & Registered Details" />
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {isEditing ? (
                <>
                  <EditableField label="Company Name"           value={editForm.companyName}    onChange={handleEditField("companyName")} />
                  <EditableField label="Company Address"        value={editForm.companyAddress} onChange={handleEditField("companyAddress")} />
                  <EditableField label="GST Number"             value={editForm.gstNumber}      onChange={handleEditField("gstNumber")} />
                  <EditableField label="PAN Number"             value={editForm.panNumber}      onChange={handleEditField("panNumber")} />
                  {/* A sole proprietorship is not an incorporated company and has no CIN. */}
                  {editForm.companyType !== "sole_proprietorship" && (
                    <EditableField label="CIN Number"           value={editForm.cinNumber}      onChange={handleEditField("cinNumber")} />
                  )}
                  <EditableField label="Company Type"           value={editForm.companyType}    onChange={handleEditField("companyType")} />
                  <EditableField label="Primary Contact Name"   value={editForm.ownerName}      onChange={handleEditField("ownerName")} />
                  <EditableField label="Primary Contact Phone"  value={editForm.ownerPhone}     onChange={handleEditField("ownerPhone")} />
                  <EditableField label="Primary Contact Email"  value={editForm.ownerEmail}     onChange={handleEditField("ownerEmail")} />
                  <EditableField label="Owner Aadhaar (type all 12 digits to replace)" value={editForm.ownerAadhaarNo} onChange={handleEditField("ownerAadhaarNo")} />
                </>
              ) : (
                <>
                  <InfoField label="Company Name"          value={data.companyName} />
                  <InfoField label="Company Address"       value={data.companyAddress} />
                  <InfoField label="GST Number"            value={data.gstNumber} />
                  <InfoField label="PAN Number"            value={data.panNumber} />
                  {/* A sole proprietorship is not an incorporated company and has no CIN. */}
                  {data.companyType !== "sole_proprietorship" && (
                    <InfoField label="CIN Number"          value={data.cinNumber} />
                  )}
                  <InfoField label="Company Type"          value={data.companyType?.replaceAll("_", " ")} />
                  {/* Read-only: the dealer sets this at onboarding Step 1 and it
                      drives the agreement template, so it is not admin-editable. */}
                  <InfoField label="Dealer Type"           value={dealerTypeLabel(data.dealerType)} />
                  <InfoField label="Primary Contact Name"  value={data.ownerName} />
                  <InfoField label="Primary Contact Phone" value={data.ownerPhone} />
                  <InfoField label="Primary Contact Email" value={data.ownerEmail} />
                  <InfoField label="Owner Aadhaar"         value={data.ownerAadhaarNo ? `XXXX XXXX ${data.ownerAadhaarNo.slice(-4)}` : "Not on file"} />
                </>
              )}
            </div>

            {/* GST Places of Business — principal + additional addresses the
                admin tags as billing / dispatch / other. */}
            {gstAddressCards.length > 0 && (
              <>
                <SubsectionHeading label="GST Places of Business" />
                {!viewOnly && <p className="mb-3 flex items-center gap-2 text-xs text-slate-500">
                  Tick the role(s) for each address — Billing, Dispatch and/or
                  Other. You can tick one or several; changes save automatically.
                  {gstSaving && (
                    <span className="inline-flex items-center gap-1 text-blue-600">
                      <Loader2 className="h-3 w-3 animate-spin" /> Saving…
                    </span>
                  )}
                </p>}
                {gstRoleWarning && !viewOnly && (
                  <div className="mb-3 flex items-center gap-2 rounded-2xl border border-amber-300 bg-amber-50/70 px-4 py-3">
                    <AlertTriangle className="h-4 w-4 text-amber-600" />
                    <p className="text-sm font-medium text-amber-700">
                      Assign exactly one Billing address and one Dispatch address
                      ({billingCount} billing, {dispatchCount} dispatch selected).
                    </p>
                  </div>
                )}
                <div className="grid grid-cols-1 gap-4">
                  {gstAddresses && (
                    <GstAddressCard
                      address={gstAddresses.principal}
                      editing={isEditing}
                      onFieldChange={handleGstFieldChange(gstAddresses.principal.id)}
                      onToggleRole={handleGstToggleRole(gstAddresses.principal.id)}
                      readOnly={viewOnly}
                    />
                  )}
                  {gstAddresses?.additional.map((addr) => (
                    <GstAddressCard
                      key={addr.id}
                      address={addr}
                      editing={isEditing}
                      onFieldChange={handleGstFieldChange(addr.id)}
                      onToggleRole={handleGstToggleRole(addr.id)}
                      readOnly={viewOnly}
                      removable
                      onRemove={() => handleRemoveGstAddress(addr.id)}
                    />
                  ))}
                </div>
                {isEditing && (
                  <button
                    type="button"
                    onClick={handleAddGstAddress}
                    className="mt-3 inline-flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                  >
                    + Add address
                  </button>
                )}
              </>
            )}

            {/* Owner residential address — only applies to sole proprietorship */}
            {(data.companyType === "sole_proprietorship" ||
              isEditing ||
              data.ownerAddressLine1 ||
              data.ownerCity ||
              data.ownerPinCode) && (
              <>
                <SubsectionHeading label="Owner Residential Address" />
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {isEditing ? (
                    <>
                      <EditableField label="Address Line 1" value={editForm.ownerAddressLine1} onChange={handleEditField("ownerAddressLine1")} />
                      <EditableField label="City"           value={editForm.ownerCity}         onChange={handleEditField("ownerCity")} />
                      <EditableField label="District"       value={editForm.ownerDistrict}     onChange={handleEditField("ownerDistrict")} />
                      <EditableField label="State"          value={editForm.ownerState}        onChange={handleEditField("ownerState")} />
                      <EditableField label="Pin Code"       value={editForm.ownerPinCode}      onChange={handleEditField("ownerPinCode")} />
                    </>
                  ) : (
                    <>
                      <InfoField label="Address Line 1" value={data.ownerAddressLine1} />
                      <InfoField label="City"           value={data.ownerCity} />
                      <InfoField label="District"       value={data.ownerDistrict} />
                      <InfoField label="State"          value={data.ownerState} />
                      <InfoField label="Pin Code"       value={data.ownerPinCode} />
                    </>
                  )}
                </div>
              </>
            )}

            <SubsectionHeading label="Bank Details" />
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {isEditing ? (
                <>
                  <EditableField label="Bank Name"        value={editForm.bankName}        onChange={handleEditField("bankName")} />
                  <EditableField label="Account Number"   value={editForm.accountNumber}   onChange={handleEditField("accountNumber")} />
                  <EditableField label="Beneficiary Name" value={editForm.beneficiaryName} onChange={handleEditField("beneficiaryName")} />
                  <EditableField label="IFSC Code"        value={editForm.ifscCode}        onChange={handleEditField("ifscCode")} />
                  <EditableField label="Bank Branch"      value={editForm.bankBranch}      onChange={handleEditField("bankBranch")} />
                  <EditableField label="Account Type"     value={editForm.accountType}     onChange={handleEditField("accountType")} />
                </>
              ) : (
                <>
                  <InfoField label="Bank Name"        value={data.bankName} />
                  <InfoField label="Account Number"   value={data.accountNumber} />
                  <InfoField label="Beneficiary Name" value={data.beneficiaryName} />
                  <InfoField label="IFSC Code"        value={data.ifscCode} />
                  <InfoField label="Bank Branch"      value={data.bankBranch} />
                  <InfoField
                    label="Account Type"
                    value={
                      data.accountType
                        ? data.accountType.charAt(0).toUpperCase() + data.accountType.slice(1)
                        : ""
                    }
                  />
                </>
              )}
            </div>

            {/* E-410 — a Trontek dealer has TrontekPanel instead. */}
            {!data.trontek && <>
            <SubsectionHeading label="Salesperson" />
            {!data.salespersonUserId && (
              <p className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                No salesperson is set on this onboarding. Click Edit and pick one — approval is blocked until then.
              </p>
            )}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {isEditing ? (
                <div>
                  <label className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-slate-500">
                    Salesperson
                  </label>
                  <SalespersonSelect
                    value={editForm.salespersonUserId}
                    typedName={editForm.salespersonUserId ? undefined : editForm.salesManagerName}
                    onPick={(o) =>
                      setEditForm((prev) => ({
                        ...prev,
                        salespersonUserId: o?.id ?? "",
                        ...(o ? { salesManagerName: o.name } : {}),
                      }))
                    }
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-slate-400"
                  />
                </div>
              ) : (
                <>
                  <InfoField label="Name"   value={data.salesManagerName} />
                  <InfoField label="Email"  value={data.salesManagerEmail} />
                  <InfoField label="Mobile" value={data.salesManagerMobile} />
                </>
              )}
            </div>
            </>}

            {/* Read-only partner / director roster — admins can request
                corrections on these via the existing correction flow. */}
            {(data.partners?.length || 0) > 0 && (
              <>
                <SubsectionHeading label={`Partners (${data.partners?.length})`} />
                <div className="space-y-3">
                  {data.partners!.map((p, i) => (
                    <OwnershipPersonCard key={p.id || `partner-${i}`} heading={`Partner ${i + 1}`} person={p} />
                  ))}
                </div>
              </>
            )}

            {(data.directors?.length || 0) > 0 && (
              <>
                <SubsectionHeading label={`Directors (${data.directors?.length})`} />
                <div className="space-y-3">
                  {data.directors!.map((d, i) => (
                    <OwnershipPersonCard key={d.id || `director-${i}`} heading={`Director ${i + 1}`} person={d} />
                  ))}
                </div>
              </>
            )}
          </SectionCard>

          {/* ── Section 2 — Document Verification (unchanged) ── */}
          <SectionCard
            title="Section 2 — Document Verification"
            subtitle="Validate uploaded onboarding and compliance records."
            icon={<FileCheck2 className="h-5 w-5" />}
          >
            {data.missingDocuments && data.missingDocuments.length > 0 && (
              <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-4">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-amber-600" />
                  <p className="text-sm font-semibold text-amber-800">
                    {data.missingDocuments.length} document
                    {data.missingDocuments.length > 1 ? "s" : ""} missing
                  </p>
                </div>
                <p className="mt-1 text-xs text-amber-700">
                  {(data.ownerName || data.companyName || "This dealer")}
                  {data.waPhone ? ` (WhatsApp +${data.waPhone})` : ""} hasn&apos;t provided:
                </p>
                <ul className="mt-2 space-y-1">
                  {data.missingDocuments.map((m) => (
                    <li key={m.type} className="text-sm font-medium text-amber-900">
                      • {m.label}
                      {data.skippedDocuments?.some((s) => s.type === m.type) && (
                        <span className="ml-1 font-normal text-amber-700">(skipped by dealer)</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {/* ID 238: Skip never blocks approval; the team follows up. */}
            {data.skippedDocuments && data.skippedDocuments.length > 0 && (
              <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
                <span className="font-semibold">Skipped by dealer:</span>{" "}
                {data.skippedDocuments.map((s) => s.label).join(", ")}
                <span className="ml-1 text-xs text-amber-700">— does not block approval; follow up with the dealer.</span>
              </p>
            )}
            {data.documents && data.documents.length > 0 ? (
              <div className="space-y-3">
                {data.documents.map((doc, index) => (
                  <motion.div
                    key={doc.id || `${doc.name}-${index}`}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.22, delay: index * 0.04 }}
                    className="flex flex-col gap-3 rounded-2xl border border-slate-200 p-4 md:flex-row md:items-center md:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900">{doc.name}</p>
                      {doc.documentType && <p className="mt-1 text-xs text-slate-400">Type: {doc.documentType.replaceAll("_", " ")}</p>}
                      {doc.rejectionReason && <p className="mt-1 text-xs text-rose-500">Reason: {doc.rejectionReason}</p>}
                    </div>
                    {doc.url ? (
                      <a href={doc.url} onClick={(e) => onFreshFileClick(e, doc.url)} target="_blank" rel="noopener noreferrer"
                        className="inline-flex items-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50">
                        <ExternalLink className="h-4 w-4" /> View Document
                      </a>
                    ) : (
                      <span className="text-sm text-slate-400">No link available</span>
                    )}
                  </motion.div>
                ))}
              </div>
            ) : (
              <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-6 text-sm text-slate-500">
                No uploaded documents available yet.
              </div>
            )}

            {/* Admin add / replace document */}
            {!isRejected && !viewOnly && (
              <div className="mt-6 rounded-2xl border border-blue-200 bg-blue-50/50 p-5">
                <div className="flex items-start gap-3">
                  <UploadCloud className="mt-0.5 h-5 w-5 text-blue-600" />
                  <div className="flex-1">
                    <p className="text-sm font-semibold text-blue-900">Add or replace a document</p>
                    <p className="mt-1 text-xs text-blue-800">
                      Upload a missing document, or replace an existing one (the previous copy is
                      kept as superseded history).
                    </p>
                    <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <div>
                        <label className="text-[11px] font-semibold uppercase tracking-[0.14em] text-blue-700">Document type</label>
                        <select
                          value={docUploadType}
                          onChange={(e) => setDocUploadType(e.target.value)}
                          className="mt-2 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                        >
                          {ADMIN_DOC_TYPES.map((d) => (
                            <option key={d.value} value={d.value}>{d.label}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="text-[11px] font-semibold uppercase tracking-[0.14em] text-blue-700">Mode</label>
                        <select
                          value={docUploadMode}
                          onChange={(e) => setDocUploadMode(e.target.value as "add" | "replace")}
                          className="mt-2 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                        >
                          <option value="add">Add</option>
                          <option value="replace">Replace</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-[11px] font-semibold uppercase tracking-[0.14em] text-blue-700">File (PDF / image)</label>
                        <input
                          type="file"
                          accept="application/pdf,image/png,image/jpeg,image/webp,.pdf,.png,.jpg,.jpeg,.webp"
                          onChange={(e) => setDocUploadFile(e.target.files?.[0] || null)}
                          className="mt-2 block w-full text-xs text-slate-700 file:mr-3 file:rounded-xl file:border-0 file:bg-blue-100 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-blue-800 hover:file:bg-blue-200"
                        />
                      </div>
                      <div className="flex items-end">
                        <button
                          onClick={handleDocUpload}
                          disabled={docUploading || !docUploadFile}
                          className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:opacity-50"
                        >
                          <UploadCloud className="h-4 w-4" />
                          {docUploading ? "Uploading…" : docUploadMode === "replace" ? "Replace" : "Add"}
                        </button>
                      </div>
                    </div>
                    {docUploadFile && (
                      <p className="mt-2 truncate text-xs text-emerald-700">✓ {docUploadFile.name}</p>
                    )}
                  </div>
                </div>
              </div>
            )}
          </SectionCard>

          {/* ── Section 3 — Agreement Verification ──
              Finance-enabled dealers see it because their agreement IS the
              finance agreement. Manual-mode dealers (scrap / new+scrap, E-225)
              see it regardless: their finance flag is normally off, and gating
              on it would leave the admin no way to record the paper agreement
              they actually signed. */}
          {(data.financeEnabled === true || isManualAgreement) && (
            <SectionCard
              title="Section 3 — Agreement Verification"
              subtitle={
                isManualAgreement
                  ? "This dealer type signs on paper — upload the signed agreement here."
                  : "Review agreement execution state for finance-enabled dealer onboarding."
              }
              icon={<Landmark className="h-5 w-5" />}
            >
              {isManualAgreement && (
                <div className="mb-5 flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3">
                  <DealerTypeBadge value={data.dealerType} />
                  <p className="text-xs text-slate-600">
                    e-Sign is not available for this dealer type — there is no
                    digital agreement template for scrap trading. iTarang and the
                    dealer sign a paper agreement, and it is recorded here.
                  </p>
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {isManualAgreement ? (
                  <InfoField label="Agreement Reference" value={data.agreement?.agreementRef || undefined} />
                ) : (
                  <InfoField label="Agreement ID" value={tracking?.agreementId || data.agreement?.agreementId || undefined} />
                )}
                <div className="rounded-2xl bg-slate-50 px-4 py-4">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500">Agreement Status</p>
                  <div className="mt-2">
                    <AgreementBadge value={agreementStatusForUi || undefined} manual={isManualAgreement} />
                  </div>
                </div>
                {isManualAgreement ? (
                  <InfoField label="Signed On" value={data.agreement?.agreementSignedOn || undefined} />
                ) : (
                  <>
                    <InfoField label="Primary Signer Name"  value={primarySigner.name  || undefined} />
                    <InfoField label="Primary Signer Email" value={primarySigner.email || undefined} />
                  </>
                )}
              </div>

              {/* Language selects the language the agreement PDF is GENERATED
                  in. Nothing is generated in manual mode — the paper already
                  exists — so the control would be inert. */}
              {!isManualAgreement && (
              <div className="mt-6 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <div className="mb-1 flex items-center gap-2">
                  <Languages className="h-4 w-4 text-slate-500" />
                  <p className="text-sm font-semibold text-slate-800">Agreement Language</p>
                  {langSaving && (
                    <span className="text-xs text-slate-400">Saving…</span>
                  )}
                  {langSaved && !langSaving && (
                    <span className="inline-flex rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">
                      ✓ Saved
                    </span>
                  )}
                </div>
                {!viewOnly && <p className="mb-3 text-xs text-slate-500">
                  Select the language for the dealer agreement document.
                </p>}
                <select
                  value={agreementLanguage}
                  disabled={viewOnly}
                  onChange={(e) => handleLanguageChange(e.target.value)}
                  className="h-11 w-full max-w-xs rounded-2xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 cursor-pointer"
                >
                  {AGREEMENT_LANGUAGE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
              )}

              <div className="mt-5 flex flex-wrap gap-3">
                {(signedAgreementReady || tracking?.signedAgreementUrl) && (
                  <button onClick={() => window.open(`/api/admin/dealer-verifications/${dealerId}/download-signed-agreement`, "_blank")}
                    className="inline-flex items-center gap-2 rounded-2xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-700">
                    <Download className="h-4 w-4" /> Download Signed Agreement
                  </button>
                )}
                {/* An audit trail is a Digio artefact — a paper agreement has none. */}
                {!isManualAgreement && (
                  <button onClick={handleAuditTrailDownload}
                    disabled={auditTrailLoading || isRejected || !isAgreementCompleted}
                    className="inline-flex items-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                    <FileText className="h-4 w-4" />
                    {auditTrailLoading ? "Downloading Audit Trail…" : "Download Audit Trail"}
                  </button>
                )}
              </div>

              {pendingOverridePanel}

              {/* Manual agreement completion — for agreements whose completion
                  can't be synced from Digio: an expired signer link, signing
                  finished out-of-band on the Digio dashboard, or a document
                  created in a different Digio environment that 404s here. Shown
                  for any initiated-but-not-completed agreement. Upload the final
                  PDFs to mark it completed and unblock approval. */}
              {(isManualAgreement || hasInitiatedAgreement) && !isAgreementCompleted && !isRejected && !viewOnly && (
                <div className="mt-6 rounded-2xl border border-amber-200 bg-amber-50/60 p-5">
                  <div className="flex items-start gap-3">
                    <UploadCloud className="mt-0.5 h-5 w-5 text-amber-600" />
                    <div className="flex-1">
                      <p className="text-sm font-semibold text-amber-900">
                        {isManualAgreement
                          ? "Upload the signed agreement"
                          : "Agreement completed outside iTarang?"}
                      </p>
                      <p className="mt-1 text-xs text-amber-800">
                        {isManualAgreement ? (
                          <>
                            Upload the <strong>signed agreement</strong> PDF once both parties have
                            signed the paper copy. This stores the document and marks the agreement{" "}
                            <strong>completed</strong>. The reference number and signing date are
                            optional — the system reads them from the paper, and anything you enter
                            here has to agree with it.
                          </>
                        ) : (
                          <>
                            If all parties signed on the Digio dashboard (e.g. a signer&apos;s link
                            expired here), upload the final <strong>signed agreement</strong> and
                            <strong> audit trail</strong> PDFs. This stores both documents and marks
                            the agreement <strong>completed</strong> so the dealer can be approved.
                          </>
                        )}
                      </p>

                      <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                        <div>
                          <label className="text-[11px] font-semibold uppercase tracking-[0.14em] text-amber-700">
                            Signed Agreement (PDF)
                          </label>
                          <input
                            type="file"
                            accept="application/pdf,.pdf"
                            onChange={(e) => { setManualSignedFile(e.target.files?.[0] || null); setManualCheck(null); }}
                            className="mt-2 block w-full text-xs text-slate-700 file:mr-3 file:rounded-xl file:border-0 file:bg-amber-100 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-amber-800 hover:file:bg-amber-200"
                          />
                          {manualSignedFile && (
                            <p className="mt-1 truncate text-xs text-emerald-700">✓ {manualSignedFile.name}</p>
                          )}
                        </div>

                        {/* Digio produces the audit trail; a paper agreement has
                            none, so manual mode swaps it for the paper's own
                            provenance. */}
                        {isManualAgreement ? (
                          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                            <div>
                              <label className="text-[11px] font-semibold uppercase tracking-[0.14em] text-amber-700">
                                Reference No.
                              </label>
                              <input
                                type="text"
                                value={manualAgreementRef}
                                onChange={(e) => setManualAgreementRef(e.target.value)}
                                placeholder="e.g. ITR/SCRAP/2026/014"
                                className="mt-2 h-10 w-full rounded-xl border border-amber-200 bg-white px-3 text-sm text-slate-900 outline-none transition focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
                              />
                            </div>
                            <div>
                              <label className="text-[11px] font-semibold uppercase tracking-[0.14em] text-amber-700">
                                Signed On
                              </label>
                              <input
                                type="date"
                                value={manualSignedOn}
                                onChange={(e) => setManualSignedOn(e.target.value)}
                                className="mt-2 h-10 w-full rounded-xl border border-amber-200 bg-white px-3 text-sm text-slate-900 outline-none transition focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
                              />
                            </div>
                          </div>
                        ) : (
                          <div>
                            <label className="text-[11px] font-semibold uppercase tracking-[0.14em] text-amber-700">
                              Audit Trail (PDF)
                            </label>
                            <input
                              type="file"
                              accept="application/pdf,.pdf"
                              multiple
                              onChange={(e) => { setManualAuditFiles(Array.from(e.target.files ?? [])); setManualCheck(null); }}
                              className="mt-2 block w-full text-xs text-slate-700 file:mr-3 file:rounded-xl file:border-0 file:bg-amber-100 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-amber-800 hover:file:bg-amber-200"
                            />
                            <p className="mt-1 text-[11px] text-amber-700">You can select more than one trail.</p>
                            {manualAuditFiles.map((f) => (
                              <p key={f.name} className="mt-1 truncate text-xs text-emerald-700">✓ {f.name}</p>
                            ))}
                          </div>
                        )}
                      </div>

                      <p className="mt-3 text-xs text-amber-800">
                        The system reads every file — signers, signing dates, document ID, dealer name and
                        GSTIN — checks each against this dealer and Digio, and fills in the signed date.
                        If a file cannot be verified, it needs a second person&apos;s approval.
                      </p>
                      {manualCheckPanel}
                      <button
                        onClick={() => handleManualUpload()}
                        disabled={
                          manualUploading ||
                          !manualSignedFile ||
                          (!isManualAgreement && manualAuditFiles.length === 0)
                        }
                        className="mt-4 inline-flex items-center gap-2 rounded-2xl bg-amber-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <UploadCloud className="h-4 w-4" />
                        {manualUploading
                          ? "Reading & saving…"
                          : isManualAgreement
                            ? "Save Agreement"
                            : "Save & Mark Completed"}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* ID 55 — after completion, more audit trails (or a clearer
                  signed copy) can be added. They are read and checked the same
                  way; the status and dates never change again. */}
              {isAgreementCompleted && !isRejected && !viewOnly && (
                <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-5">
                  <p className="text-sm font-semibold text-slate-900">Add agreement documents</p>
                  <p className="mt-1 text-xs text-slate-500">
                    Upload another audit trail or a signed copy. Each file is kept alongside the ones already on record.
                  </p>
                  <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div>
                      <label className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-600">
                        Audit Trail(s) (PDF)
                      </label>
                      <input
                        type="file"
                        accept="application/pdf,.pdf"
                        multiple
                        onChange={(e) => { setManualAuditFiles(Array.from(e.target.files ?? [])); setManualCheck(null); }}
                        className="mt-2 block w-full text-xs text-slate-700 file:mr-3 file:rounded-xl file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-slate-700"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-600">
                        Signed Agreement (optional)
                      </label>
                      <input
                        type="file"
                        accept="application/pdf,.pdf"
                        onChange={(e) => { setManualSignedFile(e.target.files?.[0] || null); setManualCheck(null); }}
                        className="mt-2 block w-full text-xs text-slate-700 file:mr-3 file:rounded-xl file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-slate-700"
                      />
                    </div>
                  </div>
                  {manualCheckPanel}
                  <button
                    type="button"
                    onClick={() => handleManualUpload({ addOnly: true })}
                    disabled={manualUploading || (!manualSignedFile && manualAuditFiles.length === 0)}
                    className="mt-3 inline-flex items-center gap-2 rounded-xl bg-slate-800 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-900 disabled:opacity-50"
                  >
                    <UploadCloud className="h-4 w-4" />
                    {manualUploading ? "Reading & saving…" : "Add documents"}
                  </button>
                </div>
              )}

              {agreementDocumentsPanel}

              {/* iTarang Signer 1 — entered by the reviewing admin. Required to
                  initiate; the dealer signer is auto-filled from the owner
                  contact on the backend. WhatsApp-only: web dealers carry their
                  iTarang signatory from the Step-5 wizard config. */}
              {isWhatsAppDealer && !hasInitiatedAgreement && !isRejected && !viewOnly && (
                <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-5">
                  <div className="mb-1 flex items-center gap-2">
                    <FileSignature className="h-4 w-4 text-slate-500" />
                    <p className="text-sm font-semibold text-slate-800">{firm} Signer 1</p>
                    <span className="text-xs text-rose-500">*required</span>
                  </div>
                  <p className="mb-3 text-xs text-slate-500">
                    The {firm} authorized signatory who counter-signs this agreement.
                    They&apos;ll be notified by <strong>email</strong>.
                    {(data.source || "web").toLowerCase() === "whatsapp"
                      ? " The dealer receives their sign link on WhatsApp."
                      : ""}
                  </p>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    <input
                      value={itarangSigner.name}
                      onChange={(e) => setItarangSigner((s) => ({ ...s, name: e.target.value }))}
                      placeholder="Full name"
                      className="h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                    />
                    <input
                      type="email"
                      value={itarangSigner.email}
                      onChange={(e) => setItarangSigner((s) => ({ ...s, email: e.target.value }))}
                      placeholder="Email"
                      className="h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                    />
                    <input
                      value={itarangSigner.mobile}
                      onChange={(e) => setItarangSigner((s) => ({ ...s, mobile: e.target.value }))}
                      placeholder="Phone (10 digits)"
                      inputMode="numeric"
                      className="h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                    />
                  </div>

                  {/* iTarang Signer 2 — optional. Hidden until the admin clicks
                      "Add iTarang Signer 2". */}
                  {!showSigner2 ? (
                    <button
                      type="button"
                      onClick={() => setShowSigner2(true)}
                      className="mt-5 inline-flex items-center gap-2 rounded-2xl border border-dashed border-slate-300 px-4 py-2 text-sm font-semibold text-slate-600 transition hover:border-blue-400 hover:text-blue-600"
                    >
                      <Plus className="h-4 w-4" /> Add {firm} Signer 2
                    </button>
                  ) : (
                    <div className="mt-5 border-t border-slate-100 pt-4">
                      <div className="mb-1 flex items-center gap-2">
                        <FileSignature className="h-4 w-4 text-slate-400" />
                        <p className="text-sm font-semibold text-slate-700">{firm} Signer 2</p>
                        <span className="text-xs text-slate-400">optional</span>
                        <button
                          type="button"
                          onClick={() => { setShowSigner2(false); setItarangSigner2({ name: "", email: "", mobile: "" }); }}
                          className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-slate-400 transition hover:text-rose-500"
                        >
                          <X className="h-3.5 w-3.5" /> Remove
                        </button>
                      </div>
                      <p className="mb-3 text-xs text-slate-500">
                        Second {firm} authorized signatory. Also notified by <strong>email</strong>.
                      </p>
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                        <input
                          value={itarangSigner2.name}
                          onChange={(e) => setItarangSigner2((s) => ({ ...s, name: e.target.value }))}
                          placeholder="Full name"
                          className="h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                        />
                        <input
                          type="email"
                          value={itarangSigner2.email}
                          onChange={(e) => setItarangSigner2((s) => ({ ...s, email: e.target.value }))}
                          placeholder="Email"
                          className="h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                        />
                        <input
                          value={itarangSigner2.mobile}
                          onChange={(e) => setItarangSigner2((s) => ({ ...s, mobile: e.target.value }))}
                          placeholder="Phone (10 digits)"
                          inputMode="numeric"
                          className="h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* After initiation: show iTarang signers read-only (sourced from the
                  persisted signer rows, so the values can't be edited).
                  WhatsApp-only — web dealers don't surface an iTarang Signers
                  block on this page. */}
              {isWhatsAppDealer && hasInitiatedAgreement && (tracking?.signers?.some((s) => (s.signerRole || "").startsWith("itarang"))) && (
                <div className="mt-6 rounded-2xl border border-slate-200 bg-slate-50 p-5">
                  <div className="mb-3 flex items-center gap-2">
                    <FileSignature className="h-4 w-4 text-slate-500" />
                    <p className="text-sm font-semibold text-slate-800">{firm} Signers</p>
                    <span className="text-xs text-slate-400">locked after initiation</span>
                  </div>
                  <div className="space-y-3">
                    {tracking!.signers!
                      .filter((s) => (s.signerRole || "").startsWith("itarang"))
                      .map((s) => (
                        <div key={s.id} className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 md:grid-cols-3">
                          <div>
                            <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">
                              {s.signerRole?.replaceAll("_", " ")}
                            </p>
                            <p className="text-sm font-medium text-slate-900">{s.signerName || "—"}</p>
                          </div>
                          <div>
                            <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Email</p>
                            <p className="text-sm text-slate-700">{s.signerEmail || "—"}</p>
                          </div>
                          <div>
                            <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Phone</p>
                            <p className="text-sm text-slate-700">{s.signerMobile || "—"}</p>
                          </div>
                        </div>
                      ))}
                  </div>
                </div>
              )}

              {/* Every control here drives Digio. In manual mode there is no
                  Digio document to initiate, refresh or re-initiate — the
                  server refuses all three (E-225) — so showing them would only
                  offer the admin buttons that 400. */}
              {!isManualAgreement && !viewOnly && (
              <div className="mt-5 flex flex-wrap gap-3">
                {!hasInitiatedAgreement && (
                  <button onClick={() => handleAgreementAction("initiate")}
                    disabled={agreementActionLoading !== null || isRejected}
                    className="inline-flex items-center gap-2 rounded-2xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
                    <FileSignature className="h-4 w-4" />
                    {agreementActionLoading === "initiate" ? "Initiating…" : "Initiate Agreement"}
                  </button>
                )}
                {hasInitiatedAgreement && (
                  <button onClick={() => handleAgreementAction("refresh")}
                    disabled={agreementActionLoading !== null || isRejected}
                    className="inline-flex items-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                    <RefreshCw className="h-4 w-4" />
                    {agreementActionLoading === "refresh" ? "Refreshing…" : "Refresh Status"}
                  </button>
                )}
                {tracking?.canReInitiate && (
                  <button onClick={() => handleAgreementAction("reinitiate")}
                    disabled={agreementActionLoading !== null || isRejected}
                    className="inline-flex items-center gap-2 rounded-2xl bg-amber-500 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-600 disabled:opacity-50">
                    <RefreshCw className="h-4 w-4" />
                    {agreementActionLoading === "reinitiate" ? "Re-initiating…" : "Re-initiate Agreement"}
                  </button>
                )}
                {/* Fully signed on Digio but no cached signed copy yet (the
                    download/caching step failed after completion). Previously
                    keyed on status === "signed", which the refresh normaliser
                    never emits, so the button was unreachable. */}
                {signedAgreementReady && !tracking?.signedAgreementUrl && !data.agreement?.signedAgreementUrl && (
                  <button onClick={() => handleAgreementAction("retry")}
                    disabled={agreementActionLoading !== null || isRejected}
                    className="inline-flex items-center gap-2 rounded-2xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                    <Download className="h-4 w-4" />
                    {agreementActionLoading === "retry" ? "Retrying…" : "Retry Download Signed Copy"}
                  </button>
                )}
              </div>
              )}

              {/* Tracking table — signer-by-signer Digio progress. A paper
                  agreement has no signer rows to track. */}
              {!isManualAgreement && (
              <div className="mt-8 rounded-[24px] border border-slate-200 bg-white shadow-sm">
                <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-5">
                  <div>
                    <h3 className="text-lg font-semibold text-slate-900">Agreement Tracking Table</h3>
                    <p className="mt-1 text-sm text-slate-500">Signer-wise agreement progress and available actions.</p>
                  </div>
                  {tracking?.failureReason && (
                    <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700">
                      {tracking.failureReason}
                    </div>
                  )}
                </div>
                <div className="overflow-x-auto">
                  <table className="min-w-full">
                    <thead className="bg-slate-50">
                      <tr className="text-left text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">
                        <th className="px-6 py-4">Agreement ID</th>
                        <th className="px-6 py-4">Signer Name</th>
                        <th className="px-6 py-4">Signer Email</th>
                        <th className="px-6 py-4">Signer Status</th>
                        <th className="px-6 py-4">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {trackingLoading ? (
                        <tr><td colSpan={5} className="px-6 py-8 text-sm text-slate-500">Loading agreement tracking…</td></tr>
                      ) : tracking?.signers?.length ? (
                        tracking.signers.map((signer) => (
                          <tr key={signer.id} className="border-t border-slate-200 text-sm text-slate-700">
                            <td className="px-6 py-4 font-medium text-slate-900">{tracking.agreementId || "Not available"}</td>
                            <td className="px-6 py-4">
                              <div className="font-medium text-slate-900">{signer.signerName || "Not available"}</div>
                              <div className="mt-1 text-xs uppercase tracking-[0.12em] text-slate-400">{signer.signerRole?.replaceAll("_", " ")}</div>
                            </td>
                            <td className="px-6 py-4">
                              <div>{signer.signerEmail || "Not available"}</div>
                              {signer.signerMobile && <div className="mt-1 text-xs text-slate-500">{signer.signerMobile}</div>}
                            </td>
                            <td className="px-6 py-4"><SignerStatusBadge value={signer.signerStatus} /></td>
                            <td className="px-6 py-4">
                              {(() => {
                                const hasSigned = (signer.signerStatus || "").toLowerCase() === "signed";
                                if (viewOnly) return <span className="text-slate-400">View only</span>;
                                if (tracking?.canReInitiate) {
                                  return (
                                    <button onClick={() => handleAgreementAction("reinitiate")}
                                      disabled={agreementActionLoading !== null || isRejected}
                                      className="inline-flex items-center gap-2 rounded-2xl bg-amber-500 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-600 disabled:opacity-50">
                                      <RefreshCw className="h-4 w-4" />
                                      {agreementActionLoading === "reinitiate" ? "Re-initiating…" : "Re-initiate Agreement"}
                                    </button>
                                  );
                                }
                                if (!hasSigned && signer.providerSigningUrl) {
                                  return (
                                    <a href={signer.providerSigningUrl} target="_blank" rel="noopener noreferrer"
                                      className="inline-flex items-center gap-2 text-sm font-semibold text-blue-600 hover:text-blue-700">
                                      <ExternalLink className="h-4 w-4" /> Open Link
                                    </a>
                                  );
                                }
                                return <span className="text-slate-400">No action</span>;
                              })()}
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr><td colSpan={5} className="px-6 py-8 text-sm text-slate-500">No agreement tracking rows available yet.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
              )}

              {/* Timeline — kept in manual mode: the manual_completion event is
                  the audit record of who uploaded the paper agreement and when. */}
              <div className="mt-6 rounded-[24px] border border-slate-200 bg-slate-50 p-5">
                <div className="flex items-center gap-3">
                  <div className="rounded-2xl bg-white p-3 text-slate-700 shadow-sm"><Clock3 className="h-5 w-5" /></div>
                  <div>
                    <h3 className="text-lg font-semibold text-slate-900">Agreement Activity Timeline</h3>
                    <p className="mt-1 text-sm text-slate-500">
                      {isManualAgreement
                        ? "Record of the manually signed agreement being uploaded."
                        : "Latest Digio agreement events and signer progress history."}
                    </p>
                  </div>
                </div>
                <div className="mt-5 space-y-3">
                  {tracking?.timeline?.length ? (
                    tracking.timeline.map((event) => (
                      <div key={event.id} className="rounded-2xl border border-slate-200 bg-white px-4 py-4">
                        <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                          <div>
                            <p className="text-sm font-semibold text-slate-900">{(event.eventType || "event").replaceAll("_", " ")}</p>
                            <p className="mt-1 text-xs uppercase tracking-[0.12em] text-slate-400">
                              {event.signerRole ? event.signerRole.replaceAll("_", " ") : "system"}
                            </p>
                          </div>
                          <div className="flex flex-col items-start gap-2 md:items-end">
                            <AgreementBadge value={event.eventStatus || undefined} />
                            <p className="text-xs text-slate-500">
                              {event.createdAt ? new Date(event.createdAt).toLocaleString() : "Not available"}
                            </p>
                          </div>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-4 text-sm text-slate-500">
                      No timeline events available yet.
                    </div>
                  )}
                </div>
              </div>
            </SectionCard>
          )}

          {data.correctionRound &&
          (data.correctionRound.status === "submitted" ||
            data.correctionRound.status === "pending") ? (
            <CorrectionResponsePanel
              dealerId={data.id}
              round={data.correctionRound}
              readOnly={viewOnly}
              onApplied={reloadDealer}
            />
          ) : null}

          {/* ID 214 — the lead this onboarding is on; approval waits for Confirm. */}
          {data.trontek && <TrontekPanel dealerId={data.id} info={data.trontek} onChanged={reloadDealer} />}
          {data.onboardingStatus !== "approved" && !data.trontek && (
            <LeadMatchPanel dealerId={data.id} readOnly={isRejected} onBlockedChange={setLeadMatchBlocked} />
          )}
        </div>

        {viewOnly ? (
          <aside className="sticky top-6 self-start rounded-[28px] border border-slate-200 bg-white p-6 shadow-sm">
            <h3 className="text-lg font-semibold text-slate-900">View only</h3>
            <p className="mt-2 text-sm text-slate-600">
              This is a Trontek dealer. Trontek verifies and approves it, so nothing can be changed here.
            </p>
            <button
              type="button"
              onClick={() => router.push(queueHref)}
              className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              <ArrowLeft className="h-4 w-4" /> Back to Queue
            </button>
          </aside>
        ) : <ActionCard
          remarks={remarks}
          setRemarks={setRemarks}
          submitting={submitting || isRejected}
          onApprove={handleApprove}
          onCorrection={handleCorrection}
          onReject={handleReject}
          onBack={() => router.push(queueHref)}
          financeEnabled={data.financeEnabled}
          agreementStatus={agreementStatusForUi}
          isManualAgreement={isManualAgreement}
          hasSignedAgreement={isAgreementCompleted || !!data.agreement?.signedAgreementUrl}
          duplicate={duplicate}
          onboardingStatus={data.onboardingStatus}
          branchAck={branchAck}
          setBranchAck={setBranchAck}
          hasSalesperson={!!data.trontek || !!data.salespersonUserId}
          executiveMissing={!!data.trontek && !data.trontek.executiveId}
          onSetSalesperson={handleQuickSetSalesperson}
          leadMatchBlocked={data.onboardingStatus !== "approved" && leadMatchBlocked}
        />}

        {/* Finance enablement for a dealer already approved WITHOUT it. Not
            shown pre-approval — until then finance is decided by the normal
            approve path. */}
        {data.onboardingStatus === "approved" && !isRejected && !viewOnly && (
          <FinanceEnablementCard
            financeEnabled={data.financeEnabled}
            financeLive={data.financeLive}
            isAgreementCompleted={isAgreementCompleted}
            hasInitiatedAgreement={hasInitiatedAgreement}
            busy={financeBusy}
            onEnable={() => handleFinanceAction("enable")}
            onActivate={() => handleFinanceAction("activate")}
          />
        )}
      </div>

      <RequestCorrectionDialog
        open={correctionDialogOpen}
        onClose={() => setCorrectionDialogOpen(false)}
        dealerId={data.id}
        companyName={data.companyName}
        onRequested={reloadDealer}
      />

      {/* Direct-approve confirmation — this path skips the Digio e-sign entirely,
          so it must never fire from a single stray click. */}
      {devApproveDialogOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4 py-8 backdrop-blur-sm"
          onClick={() => setDevApproveDialogOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md overflow-hidden rounded-3xl border border-[#E3E8EF] bg-white shadow-2xl"
          >
            <div className="flex items-start justify-between gap-4 border-b border-[#E3E8EF] px-6 py-5">
              <div>
                <div className="inline-flex items-center gap-2 rounded-full border border-violet-200 bg-violet-50 px-3 py-1 text-xs font-semibold text-violet-700">
                  <Zap className="h-3.5 w-3.5" />
                  Direct Approve
                </div>
                <h3 className="mt-3 text-lg font-semibold text-slate-900">
                  Approve without e-sign?
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDevApproveDialogOpen(false)}
                className="rounded-full p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
                aria-label="Close"
              >
                <XCircle className="h-5 w-5" />
              </button>
            </div>

            <div className="px-6 py-5">
              <p className="text-sm leading-relaxed text-slate-600">
                {onTrontek
                  ? "The dealer will be approved without signing the agreement, and gets their login straight away. Your name is saved as the approver."
                  : "This application will direct approve without the agreement E-sign, so take permission from Admin then only approve the application."}
              </p>
            </div>

            <div className="flex items-center justify-end gap-3 border-t border-[#E3E8EF] bg-slate-50/60 px-6 py-4">
              <button
                type="button"
                onClick={() => setDevApproveDialogOpen(false)}
                className="inline-flex items-center rounded-2xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmDevApprove}
                disabled={submitting}
                className="inline-flex items-center gap-1.5 rounded-2xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Zap className="h-4 w-4" />
                {submitting ? "Approving…" : "Approve"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}