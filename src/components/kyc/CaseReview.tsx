"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import Image from "next/image";
import Link from "next/link";
import { FileText } from "lucide-react";
import AadhaarCard from "./cards/AadhaarCard";
import PANCard from "./cards/PANCard";
import { panLinkState } from "./cards/panLink";
import BankCard from "./cards/BankCard";
import CIBILCard from "./cards/CIBILCard";
import RCCard from "./cards/RCCard";
import ConsentPdfViewerModal from "./ConsentPdfViewerModal";
import { freshFileUrl } from "@/lib/storage/freshFileLink";
import SupportingDocsPanel, {
  type SupportingDoc,
} from "./step3/SupportingDocsPanel";
import CoBorrowerPanel, {
  type CoBorrowerData,
  type CoBorrowerGated,
} from "./step3/CoBorrowerPanel";
import RequestCoBorrowerModal from "./step3/RequestCoBorrowerModal";
import ResendRequestButton from "./step3/ResendRequestButton";
import RequestMoreDocsModal from "./step3/RequestMoreDocsModal";
import NbfcKycVerificationCard from "./NbfcKycVerificationCard";
import OfferNegotiationsPanel from "./OfferNegotiationsPanel";
import OtherFinanceTracking from "@/components/other-finance/OtherFinanceTracking";
import { OPTIONAL_EXTRA_DOCS } from "@/lib/kyc/optional-extra-docs";

interface CrossMatchResult {
  overallPass: boolean;
  fields: Array<{
    field: string;
    leadValue: string | null;
    aadhaarValue: string | null;
    similarity: number;
    threshold: number;
    pass: boolean;
  }>;
  nameSimilarity?: number;
}

interface CaseReviewProps {
  leadId: string;
  /** ID 183: Admin / Sales Head only — the CEO is refused by send-consent, so the button is hidden for him. */
  canRegenerateConsent?: boolean;
  /** Where "Back to Queue" goes. */
  queueHref?: string;
  /** False where the viewer has no access to lender requests, so an empty tab would mislead. */
  showLenderTab?: boolean;
  /** E-410: iTarang staff on a Trontek customer. Every action is hidden; the APIs refuse them too. */
  readOnly?: boolean;
}

interface LeadInfo {
  id: string;
  name: string;
  phone: string;
  shopName: string;
  location: string;
  currentStatus: string;
  /** Origin channel — 'whatsapp' for leads from the WhatsApp dealer console. */
  sourceChannel: string | null;
}

interface PersonalDetails {
  aadhaarNo: string | null;
  panNo: string | null;
  dob: string | null;
  email: string | null;
  fatherHusbandName: string | null;
  localAddress: string | null;
  vehicleRc: string | null;
  financeType: string | null;
  financier: string | null;
  assetType: string | null;
}

interface Document {
  id: string;
  docType: string;
  docFor: string;
  fileUrl: string;
  fileName: string;
  verificationStatus: string;
  ocrData: Record<string, unknown> | null;
  uploadedAt: string;
}

interface VerificationCard {
  id: string;
  type: string;
  status: string;
  provider: string;
  matchScore: string | null;
  failedReason: string | null;
  retryCount: number;
  adminAction: string | null;
  adminActionNotes: string | null;
  // E-246 — 'admin' | 'system'. 'system' means the SLA sweep accepted this card
  // without the verification provider ever being called.
  adminActionSource: string | null;
  submittedAt: string | null;
  completedAt: string | null;
  apiRequest: Record<string, unknown> | null;
  apiResponse: Record<string, unknown> | null;
}

interface Consent {
  id: string;
  consentFor: string;
  consentType: string;
  consentStatus: string;
  esignTransactionId: string | null;
  generatedPdfUrl: string | null;
  signedConsentUrl: string | null;
  signedAt: string | null;
  verifiedAt: string | null;
  // E-247 — when the sweep will auto-verify this consent; null = never.
  autoVerifyDueAt: string | null;
  verificationSource: string | null;
  adminViewedBy: string | null;
  adminViewedAt: string | null;
  signerAadhaarMasked: string | null;
  signerNameMatchScore: number | null;
  esignErrorMessage: string | null;
  deliveryChannel: string | null;
  /** 20 Nov — result of the automatic signature check on a manual upload. */
  signatureCheckNote?: string | null;
}

interface Metadata {
  caseType: string | null;
  couponCode: string | null;
  couponStatus: string | null;
  documentsCount: number | null;
  consentVerified: boolean | null;
  dealerEditsLocked: boolean | null;
  submissionTimestamp: string | null;
  verificationStartedAt: string | null;
  firstApiExecutionAt: string | null;
  firstApiType: string | null;
  finalDecision: string | null;
  finalDecisionAt: string | null;
}

interface QueueEntry {
  id: string;
  status: string;
  priority: string;
  assignedTo: string | null;
  submittedAt: string | null;
  reviewedAt: string | null;
  slaAge: string | null;
  // E-246 auto-approval clock. slaDueAt null = this case never auto-approves.
  slaDueAt?: string | null;
  autoApprovedAt?: string | null;
  autoApprovalResult?: string | null;
  // E-248 — per-card deadlines snapshotted at submit, keyed by verification
  // type. Absent on a pre-E-248 case, where every card uses slaDueAt.
  cardSlaDueAt?: Record<string, string> | null;
  slaNextDueAt?: string | null;
}

/**
 * E-246 — how long is left before the SLA sweep clears this case itself.
 * Returns null when there is nothing to count down to: no deadline stamped, or
 * the sweep has already had its (single) attempt.
 */
function formatAutoApproveCountdown(
  dueAtIso: string,
  /** Pass the caller's tick so the text and any bar beside it agree exactly. */
  now: number = Date.now(),
): string | null {
  const remainingMs = new Date(dueAtIso).getTime() - now;
  if (!Number.isFinite(remainingMs)) return null;
  if (remainingMs <= 0) return "any moment now";

  const totalMinutes = Math.floor(remainingMs / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  // Under an hour, show seconds too — the windows short enough to sit and watch
  // (and the ones used for testing) are measured in minutes, and "1m" frozen on
  // screen for sixty seconds reads as broken.
  const seconds = Math.floor((remainingMs % 60_000) / 1000);
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

/**
 * Consent states the sweep is allowed to act on. Mirrors CONSENT_AWAITING_ADMIN
 * in `src/lib/kyc/auto-approval.ts` — the two must agree, or this screen
 * promises a countdown the server will never honour.
 */
const CONSENT_AWAITING_ADMIN = new Set([
  "esign_completed",
  "admin_review_pending",
  "manual_uploaded",
]);

function formatClockTime(iso: string | null): string | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return new Date(t).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * E-247 — the KYC automation timeline on a consent card.
 *
 * A bare "auto-verifies in 1m 30s" line answered only one of the questions an
 * admin looking at this card actually has. This answers all four: whether the
 * automation is running on THIS consent, how much of its window is gone, when
 * it started and ends, and — the case that used to render nothing at all —
 * why no clock is running when there isn't one.
 *
 * WHERE THE START OF THE BAR COMES FROM. `auto_verify_due_at` is an end, not a
 * span, so the window length has to come from the settings echo in the payload
 * (`kycAutomation.slaMinutes`, stamped as `signed + slaMinutes`). Falling back
 * to `signedAt` is deliberate but second choice: an admin who changes the SLA
 * while a consent is already on the clock would otherwise see a bar computed
 * against the NEW window and a deadline stamped from the old one, i.e. a bar
 * that does not reach the end when the countdown does. `signedAt` is what the
 * deadline was actually measured from, so it keeps the two consistent.
 *
 * The countdown re-renders every second off the parent's tick — this component
 * holds no timer of its own and never refetches.
 */
function ConsentAutomationTimeline({
  consent,
  automation,
  now,
}: {
  consent: Consent;
  automation: KycAutomation | null | undefined;
  /** Supplied by the parent's one-second tick — see `countdownNow`. */
  now: number;
}) {
  const status = consent.consentStatus;
  const isVerified = status === "verified";
  const isRejected = status === "rejected" || status === "admin_rejected";
  const actionable = CONSENT_AWAITING_ADMIN.has(status);

  // An admin who has already decided owns this record; the automation is out of
  // the picture and a timeline would just be noise next to their own verdict.
  if (isRejected) return null;
  if (isVerified && consent.verificationSource !== "system") return null;
  // Not signed yet, or in a terminal e-sign failure — there is no window to
  // draw, and a stale deadline on a record that later failed must not be shown
  // as if it were still counting down.
  if (!actionable && !isVerified) return null;

  const dueMs = consent.autoVerifyDueAt
    ? new Date(consent.autoVerifyDueAt).getTime()
    : NaN;
  const hasDeadline = Number.isFinite(dueMs);
  const signedMs = consent.signedAt ? new Date(consent.signedAt).getTime() : NaN;

  // ---- The states with no clock running. These used to render nothing at all,
  // which reads as "the automation forgot about this one".
  if (!hasDeadline && !isVerified) {
    const armed = Boolean(automation?.enabled && automation.autoVerifyConsent);
    // The stamp is fired from the consent save path and deliberately not
    // awaited (it must never fail a save), so a page opened in the same instant
    // the customer signed can legitimately arrive a beat before the deadline
    // lands. Saying "this consent will never auto-verify" then would be a
    // confident lie about a race, so a just-signed consent gets an explicitly
    // provisional state instead — the parent refetches and it resolves itself.
    if (armed && Number.isFinite(signedMs) && now - signedMs < 60_000) {
      return (
        <div className="mt-2 rounded-lg border border-violet-200 bg-violet-50/70 px-2.5 py-1.5">
          <p className="text-[9px] leading-snug text-violet-700">
            Starting the automation clock…
          </p>
        </div>
      );
    }
    const reason = !automation || !automation.enabled
      ? "KYC automation is off — this consent needs an admin decision."
      : !automation.autoVerifyConsent
        ? "KYC automation is on, but consent auto-verification is switched off — this one needs an admin decision."
        : "Not on the automation clock — no auto-verify deadline was stamped for this consent (it was signed before the feature was switched on), so it needs an admin decision.";
    return (
      <div className="mt-2 rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1.5">
        <p className="text-[9px] leading-snug text-gray-500">{reason}</p>
      </div>
    );
  }

  const windowMs = automation ? automation.slaMinutes * 60_000 : NaN;
  const startMs = Number.isFinite(signedMs)
    ? signedMs
    : Number.isFinite(windowMs)
      ? dueMs - windowMs
      : NaN;

  const spanMs = Number.isFinite(startMs) ? dueMs - startMs : NaN;
  const pct =
    isVerified || !Number.isFinite(spanMs) || spanMs <= 0
      ? 100
      : Math.min(100, Math.max(0, ((now - startMs) / spanMs) * 100));

  const left = hasDeadline
    ? formatAutoApproveCountdown(consent.autoVerifyDueAt!, now)
    : null;
  const overdue = hasDeadline && dueMs <= now;

  // ---- Done: the sweep verified it. Keep the timeline rather than dropping to
  // a line of text, so the completed run reads as the same object that was
  // counting down a moment ago.
  const tone = isVerified
    ? {
        wrap: "border-emerald-200 bg-emerald-50/70",
        label: "text-emerald-700",
        track: "bg-emerald-100",
        fill: "bg-emerald-500",
        foot: "text-emerald-700/80",
      }
    : {
        wrap: "border-violet-200 bg-violet-50/70",
        label: "text-violet-700",
        track: "bg-violet-100",
        fill: overdue ? "bg-violet-500 animate-pulse" : "bg-violet-500",
        foot: "text-violet-700/80",
      };

  const chip = isVerified
    ? "Auto-verified"
    : overdue
      ? "any moment now"
      : `${left} left`;

  const note = isVerified
    ? "Nobody objected inside the window, so the system verified it. The verification provider was not called."
    : overdue
      ? "The window has closed. The sweep runs every 60 seconds — this card will update itself."
      : "No action needed for this to complete. Approving it now finishes it early; rejecting it stops the automation.";

  const startLabel = formatClockTime(consent.signedAt);
  const endLabel = formatClockTime(
    isVerified ? consent.verifiedAt ?? consent.autoVerifyDueAt : consent.autoVerifyDueAt,
  );

  return (
    <div className={`mt-2 rounded-lg border px-2.5 py-2 ${tone.wrap}`}>
      <div className="flex items-center justify-between gap-2">
        <span className={`inline-flex items-center gap-1 text-[9px] font-bold uppercase tracking-wide ${tone.label}`}>
          <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
          </svg>
          KYC automation
        </span>
        <span className={`text-[10px] font-semibold tabular-nums ${tone.label}`}>{chip}</span>
      </div>

      {/* The bar itself. `transition-all` is intentionally NOT used: the parent
          re-renders this every second, and a 1s CSS transition on top of a 1s
          data tick makes the fill lag a full step behind the number beside it. */}
      <div className={`mt-1.5 h-1.5 w-full rounded-full overflow-hidden ${tone.track}`}>
        <div className={`h-full rounded-full ${tone.fill}`} style={{ width: `${pct}%` }} />
      </div>

      <div className={`mt-1 flex items-center justify-between gap-2 text-[9px] ${tone.foot}`}>
        <span>{startLabel ? `Signed ${startLabel}` : "Signed"}</span>
        {automation && !isVerified && (
          <span className="opacity-70">{automation.slaWindowLabel} window</span>
        )}
        <span>
          {isVerified
            ? endLabel
              ? `Verified ${endLabel}`
              : "Verified"
            : endLabel
              ? `Auto-verify ${endLabel}`
              : "Auto-verify"}
        </span>
      </div>

      <p className={`mt-1 text-[9px] leading-snug ${tone.foot}`}>{note}</p>
    </div>
  );
}

interface DigilockerEntry {
  id: string;
  status: string;
  sessionId: string | null;
  linkSentAt: string | null;
  customerAuthorizedAt: string | null;
  aadhaarExtractedData: Record<string, string | null> | null;
  crossMatchResult: Record<string, unknown> | null;
  expiresAt: string | null;
}

interface CaseData {
  lead: LeadInfo;
  personalDetails: PersonalDetails | null;
  documents: Document[];
  verificationCards: VerificationCard[];
  consent: Consent[];
  metadata: Metadata | null;
  queueEntry: QueueEntry | null;
  reviews: unknown[];
  digilocker: DigilockerEntry[];
  supportingDocs: SupportingDoc[];
  coBorrower: CoBorrowerData | CoBorrowerGated | null;
  // E-392 — customer documents skipped with a reason.
  skippedDocs?: Array<{
    docType: string;
    label: string;
    reason: string;
    skippedByName: string | null;
    channel: string;
    skippedAt: string;
  }>;
  // E-247 — a read-only echo of /admin/settings, used to draw the consent
  // timeline and to explain a countdown that is not running.
  kycAutomation?: KycAutomation | null;
}

interface KycAutomation {
  enabled: boolean;
  slaMinutes: number;
  slaWindowLabel: string;
  autoVerifyConsent: boolean;
  autoApproveCards: boolean;
  /** The same switches for the co-borrower, on its own window. */
  coBorrower?: Pick<
    KycAutomation,
    "slaMinutes" | "slaWindowLabel" | "autoVerifyConsent" | "autoApproveCards"
  >;
}

/** The automation as it applies to one consent's applicant. */
function automationForConsent(
  automation: KycAutomation | null | undefined,
  consentFor: string | null | undefined,
): KycAutomation | null | undefined {
  return automation?.coBorrower && consentFor === "co_borrower"
    ? { ...automation, ...automation.coBorrower }
    : automation;
}

function formatRelativeTime(isoString: string | null): string | null {
  if (!isoString) return null;
  const then = new Date(isoString).getTime();
  if (Number.isNaN(then)) return null;
  const diffMs = Date.now() - then;
  if (diffMs < 0) return "just now";
  const sec = Math.floor(diffMs / 1000);
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  return new Date(isoString).toLocaleDateString();
}

function prettyConsentType(type: string | null): string {
  if (!type) return "";
  return type.charAt(0).toUpperCase() + type.slice(1).replace(/_/g, " ");
}

function prettyConsentFor(value: string): string {
  if (value === "primary") return "Primary Borrower";
  if (value === "co_borrower") return "Co-borrower";
  return value.replace(/_/g, " ");
}

// KYC docs can be uploaded as images or PDFs. PDFs can't render in <Image>,
// so detect them by URL and show a file icon + open them in the iframe modal.
const isPdfUrl = (u?: string | null) => !!u && /\.pdf($|\?)/i.test(u);

const DOC_TYPE_LABELS: Record<string, string> = {
  aadhaar_front: "Aadhaar Front",
  aadhaar_back: "Aadhaar Back",
  pan_card: "PAN Card",
  passport_photo: "Photo",
  address_proof: "Address Proof",
  rc_copy: "RC Copy",
  bank_statement: "Bank Statement",
  cheque_1: "Cheque 1",
  cheque_2: "Cheque 2",
  cheque_3: "Cheque 3",
  cheque_4: "Cheque 4",
  // 10 Dec 2026 — optional extras (voter ID, electricity bill, vehicle photos).
  ...Object.fromEntries(OPTIONAL_EXTRA_DOCS.map((d) => [d.key, d.label])),
};

export default function CaseReview({ leadId, canRegenerateConsent = true, queueHref = "/admin/kyc-review", showLenderTab = true, readOnly = false }: CaseReviewProps) {
  const [data, setData] = useState<CaseData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeTab, setActiveTab] = useState<"verifications" | "documents" | "nbfc" | "tracking">("verifications");
  // Tracking tab: Other/Self Finance leads only, for the roles that API allows.
  const [isOtherFinanceLead, setIsOtherFinanceLead] = useState(false);
  useEffect(() => {
    if (!showLenderTab) return;
    let alive = true;
    fetch(`/api/admin/other-finance/by-lead/${encodeURIComponent(leadId)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (alive) setIsOtherFinanceLead(!!j?.data?.other_finance); })
      .catch(() => {});
    return () => { alive = false; };
  }, [leadId, showLenderTab]);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [pdfViewer, setPdfViewer] = useState<{ url: string; title: string } | null>(null);
  const [decision, setDecision] = useState<"approved" | "rejected" | "">("");
  const [decisionNotes, setDecisionNotes] = useState("");
  // Lets the admin re-submit a verdict on a case that already carries one
  // (e.g. re-approve after a card was re-accepted). The server has no
  // "already decided" guard, so this only re-exposes the form.
  const [reopenDecision, setReopenDecision] = useState(false);
  const [rejectionReason, setRejectionReason] = useState("");
  const [decisionLoading, setDecisionLoading] = useState(false);
  const [decisionResult, setDecisionResult] = useState<{ success: boolean; message: string } | null>(null);
  const [viewingConsent, setViewingConsent] = useState<Consent | null>(null);
  const [consentActionLoading, setConsentActionLoading] = useState<string | null>(null);
  const [consentActionError, setConsentActionError] = useState<string | null>(null);
  const [pendingRejectId, setPendingRejectId] = useState<string | null>(null);
  const [fetchingPdfId, setFetchingPdfId] = useState<string | null>(null);
  const [consentPdfOverrides, setConsentPdfOverrides] = useState<Record<string, string>>({});
  // Track consents we've already auto-attempted to fetch so we don't loop on
  // 'customer hasn't signed yet' errors. The admin can still click "Pull
  // signed PDF" manually to retry.
  const [autoFetchAttempted, setAutoFetchAttempted] = useState<Set<string>>(new Set());
  const [consentExpanded, setConsentExpanded] = useState(false);

  // E-247 — drive the auto-approval countdowns (case header + each consent row).
  // A one-second re-render of already-fetched state; deliberately NOT a refetch,
  // so watching a deadline tick down costs nothing on the server.
  //
  // The tick carries the CLOCK, not just a counter: the consent timeline needs
  // "now" to size its progress bar, and reading it with `Date.now()` inside the
  // render would be an impure call whose value nothing can re-render on. Passed
  // as state, the bar and the number beside it are computed from the same
  // instant. `useState(Date.now)` is the lazy initialiser — the reference, not
  // a call.
  const [countdownNow, setCountdownNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setCountdownNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const [showCoBorrowerModal, setShowCoBorrowerModal] = useState(false);
  const [showGlobalDocsModal, setShowGlobalDocsModal] = useState(false);
  // Transient toast for admin actions that succeed but have no obvious UI
  // change (e.g., a request was sent to the dealer who is on a different
  // device). Auto-clears after 6s.
  const [requestToast, setRequestToast] = useState<{
    kind: "success" | "error";
    title: string;
    detail?: string;
  } | null>(null);

  useEffect(() => {
    if (!requestToast) return;
    const t = setTimeout(() => setRequestToast(null), 6000);
    return () => clearTimeout(t);
  }, [requestToast]);

  const handleConsentVerify = useCallback(
    async (c: Consent, action: "approve" | "reject") => {
      setConsentActionError(null);
      setConsentActionLoading(`${c.id}:${action}`);
      try {
        const res = await fetch(
          `/api/admin/kyc/${leadId}/consent/${c.id}/verify`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action }),
          },
        );
        const json = await res.json();
        if (!json.success) {
          setConsentActionError(json.error?.message || "Action failed");
          return;
        }
        setPendingRejectId(null);
        setData((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            consent: prev.consent.map((item) =>
              item.id === c.id
                ? {
                    ...item,
                    consentStatus: json.consent.consentStatus,
                    verifiedAt: json.consent.verifiedAt,
                  }
                : item,
            ),
          };
        });
      } catch {
        setConsentActionError("Network error");
      } finally {
        setConsentActionLoading(null);
      }
    },
    [leadId],
  );

  // Regenerate (re-send) a consent after rejection or an Aadhaar mismatch. Reuses
  // the shared send-consent route, which refreshes the existing record in place.
  const handleRegenerateConsent = useCallback(
    async (c: Consent) => {
      setConsentActionError(null);
      setConsentActionLoading(`${c.id}:regenerate`);
      try {
        const channel = (c.deliveryChannel || "sms").toLowerCase() === "whatsapp"
          ? "whatsapp"
          : "sms";
        const res = await fetch(`/api/kyc/${leadId}/send-consent`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            channel,
            consent_for: c.consentFor === "co_borrower" ? "borrower" : "customer",
          }),
        });
        const json = await res.json();
        if (!json.success) {
          setConsentActionError(
            json.error?.message || "Failed to regenerate consent",
          );
          return;
        }
        setData((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            consent: prev.consent.map((item) =>
              item.id === c.id
                ? {
                    ...item,
                    consentStatus: "link_sent",
                    esignErrorMessage: null,
                    signerAadhaarMasked: null,
                    signerNameMatchScore: null,
                    signedConsentUrl: null,
                    verifiedAt: null,
                  }
                : item,
            ),
          };
        });
      } catch {
        setConsentActionError("Network error");
      } finally {
        setConsentActionLoading(null);
      }
    },
    [leadId],
  );

  const handleFetchPdf = useCallback(async (c: Consent, opts?: { silent?: boolean }) => {
    const silent = opts?.silent === true;
    setFetchingPdfId(c.id);
    try {
      const res = await fetch(`/api/admin/kyc/${leadId}/consent/${c.id}/fetch-pdf`, { method: "POST" });
      const json = await res.json();
      if (json.success && json.pdfUrl) {
        setConsentPdfOverrides(prev => ({ ...prev, [c.id]: json.pdfUrl }));
        // Open PDF viewer only on user-initiated clicks; auto-fetches just
        // cache the URL quietly so the "View PDF" button appears.
        if (!silent) setViewingConsent({ ...c, signedConsentUrl: json.pdfUrl });
      } else if (!silent) {
        setConsentActionError(json.error?.message || "Failed to fetch PDF from DigiO");
      }
    } catch {
      if (!silent) setConsentActionError("Failed to fetch PDF");
    } finally {
      setFetchingPdfId(null);
      setAutoFetchAttempted(prev => {
        const next = new Set(prev);
        next.add(c.id);
        return next;
      });
    }
  }, [leadId]);

  const handleConsentClick = useCallback(async (c: Consent) => {
    // Admin must only ever view the signed PDF — never the unsigned draft at
    // generated_pdf_url (that's the pre-sign template, not what the customer
    // actually signed). If a DigiO eSign transaction exists and we don't have
    // the signed URL on file yet, pull it straight from DigiO. This covers
    // the common case where the DigiO webhook never reached the server
    // (local dev without a public callback URL, dropped packet, etc.).
    const signedUrl = consentPdfOverrides[c.id] ?? c.signedConsentUrl;

    if (!signedUrl) {
      if (c.esignTransactionId && !readOnly) {
        handleFetchPdf(c);
      } else {
        setConsentActionError("Consent hasn't been sent for signature yet — no signed PDF to review.");
      }
      return;
    }

    setViewingConsent({ ...c, signedConsentUrl: signedUrl });
    if (c.adminViewedAt || readOnly) return;
    try {
      const res = await fetch(`/api/admin/kyc/${leadId}/consent/${c.id}/view`, {
        method: "POST",
      });
      const json = await res.json();
      if (json.success) {
        setData((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            consent: prev.consent.map((item) =>
              item.id === c.id
                ? {
                    ...item,
                    adminViewedBy: json.consent.adminViewedBy,
                    adminViewedAt: json.consent.adminViewedAt,
                  }
                : item,
            ),
          };
        });
      }
    } catch (err) {
      console.error("[Consent View] Failed to mark viewed:", err);
    }
  }, [leadId]);

  const fetchData = useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/kyc/${leadId}/case-review`);
      const contentType = res.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) {
        setError(`API returned ${res.status} — try restarting the dev server (delete .next and run npm run dev)`);
        return;
      }
      const json = await res.json();
      if (json.success) {
        setData(json.data);
      } else {
        setError(json.error?.message || "Failed to load case");
      }
    } catch {
      setError("Network error loading case data");
    } finally {
      setLoading(false);
    }
  }, [leadId]);

  useEffect(() => { fetchData(); }, [fetchData]);

  // E-247 — refetch when an automation window closes.
  //
  // The countdown is a pure re-render of already-fetched state, so it reaches
  // zero and then sits there: the sweep does its work server-side and this
  // screen kept claiming "Admin Review Pending" until somebody pressed Refresh.
  // Schedule one refetch just after the earliest deadline, then a few short
  // follow-ups while a past-due record is still unresolved — the tick that acts
  // on it can be up to 60s behind the deadline.
  //
  // BOUNDED ON PURPOSE. A past-due record that never resolves is a real state,
  // not a bug: the sweep refuses to touch a case an admin has already engaged
  // with and records it `blocked`. Polling that forever would turn every such
  // screen into a permanent 20s poller for nobody's benefit, so it stops after
  // MAX_SWEEP_POLLS and the Refresh button takes over.
  const sweepPollRef = useRef<{ key: string; polls: number }>({ key: "", polls: 0 });
  useEffect(() => {
    if (!data) return;
    const MAX_SWEEP_POLLS = 6;

    const deadlines: string[] = [];
    // A consent signed seconds ago whose deadline has not appeared yet: the
    // stamp is fired from the save path and not awaited, so it can land just
    // after this payload was built. One short refetch resolves it; the card
    // shows "Starting the automation clock…" until it does.
    let awaitingStamp = false;
    for (const c of data.consent ?? []) {
      if (!CONSENT_AWAITING_ADMIN.has(c.consentStatus)) continue;
      if (c.autoVerifyDueAt) {
        deadlines.push(c.autoVerifyDueAt);
      } else if (
        data.kycAutomation?.enabled &&
        automationForConsent(data.kycAutomation, c.consentFor)?.autoVerifyConsent &&
        c.signedAt &&
        Date.now() - new Date(c.signedAt).getTime() < 60_000
      ) {
        awaitingStamp = true;
      }
    }
    if (awaitingStamp) {
      const t = setTimeout(() => { void fetchData(); }, 5_000);
      return () => clearTimeout(t);
    }
    const q = data.queueEntry;
    if (q?.slaDueAt && !q.autoApprovedAt && q.status === "pending_itarang_verification") {
      deadlines.push(q.slaDueAt);
      if (q.slaNextDueAt) deadlines.push(q.slaNextDueAt);
    }
    if (deadlines.length === 0) return;

    const now = Date.now();
    const times = deadlines
      .map((d) => new Date(d).getTime())
      .filter((t) => Number.isFinite(t));

    const future = times.filter((t) => t > now);
    if (future.length > 0) {
      // +4s: the ticker compares against Postgres now(), and a refetch that
      // lands a hair early just shows the same pending row again.
      const wait = Math.min(...future) - now + 4_000;
      const t = setTimeout(() => { void fetchData(); }, wait);
      return () => clearTimeout(t);
    }

    const key = times.slice().sort().join("|");
    if (sweepPollRef.current.key !== key) sweepPollRef.current = { key, polls: 0 };
    if (sweepPollRef.current.polls >= MAX_SWEEP_POLLS) return;
    const t = setTimeout(() => {
      sweepPollRef.current.polls += 1;
      void fetchData();
    }, 20_000);
    return () => clearTimeout(t);
  }, [data, fetchData]);

  // The PAN is being read from DigiLocker: look again shortly (stops after 2 minutes).
  const panPollRef = useRef(0);
  const coBorrowerCards = data?.coBorrower && !data.coBorrower.gated ? data.coBorrower.verificationCards : [];
  const panReading = [...(data?.verificationCards ?? []), ...coBorrowerCards].some((v) => v.type === "pan" && v.status === "in_progress");
  useEffect(() => {
    if (!panReading) {
      panPollRef.current = 0;
      return;
    }
    if (panPollRef.current >= 24) return;
    const t = setTimeout(() => {
      panPollRef.current += 1;
      void fetchData();
    }, 5_000);
    return () => clearTimeout(t);
  }, [data, panReading, fetchData]);

  // Auto-fetch signed PDF from DigiO whenever we have a pending eSign
  // transaction but no signed URL cached yet. Covers the webhook-didn't-fire
  // case so admins don't need to click "Fetch" manually. Skips terminal
  // non-signable states to avoid pointless DigiO calls.
  // We track attempted consents so a 'customer hasn't signed yet' response
  // doesn't re-fire the fetch on every re-render. The admin can still
  // manually retry via the "Pull signed PDF" button.
  useEffect(() => {
    if (!data?.consent) return;
    const SKIP_AUTO_FETCH = new Set([
      "rejected",
      "esign_failed",
      "esign_blocked",
      "expired",
      "manual_uploaded",
      "verified",
    ]);
    for (const c of data.consent) {
      const signedUrl = consentPdfOverrides[c.id] ?? c.signedConsentUrl;
      if (
        !readOnly &&
        !signedUrl &&
        c.consentFor === "primary" &&
        c.esignTransactionId &&
        !SKIP_AUTO_FETCH.has(c.consentStatus) &&
        !fetchingPdfId &&
        !autoFetchAttempted.has(c.id)
      ) {
        handleFetchPdf(c, { silent: true });
        break;
      }
    }
  }, [data?.consent, consentPdfOverrides, fetchingPdfId, handleFetchPdf, autoFetchAttempted, readOnly]);

  const getVerification = (type: string) =>
    data?.verificationCards.find((v) => v.type === type) || null;

  const latestDigilocker = data?.digilocker?.[0] || null;
  const panRow = getVerification("pan");
  const panLink = panLinkState(latestDigilocker, getVerification("aadhaar")?.apiRequest?.with_pan, panRow, new Date());

  // Extract OCR data from uploaded documents to auto-fill card inputs
  // Handles both flat and nested Decentro OCR response formats (e.g. data.kycResult.*)
  const getOcrField = (docType: string, ...fields: string[]): string | undefined => {
    const doc = data?.documents.find((d) => d.docType === docType);
    if (!doc?.ocrData) return undefined;
    const ocr = doc.ocrData as Record<string, unknown>;
    // Search in top-level, then nested kycResult/extractedData/result
    const searchTargets: Record<string, unknown>[] = [ocr];
    for (const nested of ["kycResult", "extractedData", "result", "ocrResult"]) {
      if (ocr[nested] && typeof ocr[nested] === "object") {
        searchTargets.push(ocr[nested] as Record<string, unknown>);
      }
    }
    for (const target of searchTargets) {
      for (const f of fields) {
        const val = target[f];
        if (typeof val === "string" && val.trim()) return val.trim();
      }
    }
    return undefined;
  };

  const ocrPan = getOcrField("pan_card", "pan_number", "panNumber", "id_number", "idNumber", "pan", "panNo");
  const ocrDob = getOcrField("pan_card", "dob", "dateOfBirth", "date_of_birth")
    || getOcrField("aadhaar_front", "dob", "dateOfBirth", "date_of_birth");
  // Bank OCR - Decentro doesn't support bank statement/cheque OCR natively,
  // so these will mostly come from manual entry or personalDetails
  const ocrAccountNumber = getOcrField("bank_statement", "account_number", "accountNumber")
    || getOcrField("cheque_1", "account_number", "accountNumber")
    || getOcrField("cheque_2", "account_number", "accountNumber")
    || getOcrField("cheque_3", "account_number", "accountNumber")
    || getOcrField("cheque_4", "account_number", "accountNumber");
  const ocrIfsc = getOcrField("bank_statement", "ifsc", "ifsc_code", "ifscCode")
    || getOcrField("cheque_1", "ifsc", "ifsc_code", "ifscCode")
    || getOcrField("cheque_2", "ifsc", "ifsc_code", "ifscCode")
    || getOcrField("cheque_3", "ifsc", "ifsc_code", "ifscCode")
    || getOcrField("cheque_4", "ifsc", "ifsc_code", "ifscCode");
  const ocrBankName = getOcrField("bank_statement", "bank_name", "bankName")
    || getOcrField("cheque_1", "bank_name", "bankName")
    || getOcrField("cheque_2", "bank_name", "bankName");
  const ocrBranch = getOcrField("bank_statement", "branch", "branchName")
    || getOcrField("cheque_1", "branch", "branchName")
    || getOcrField("cheque_2", "branch", "branchName");
  const ocrRcNumber = getOcrField("rc_copy", "rc_number", "rcNumber", "registration_number", "registrationNumber");

  const handleFinalDecision = async () => {
    if (!decision) return;
    setDecisionLoading(true);
    setDecisionResult(null);
    try {
      const res = await fetch(`/api/admin/kyc/${leadId}/final-decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision,
          notes: decisionNotes,
          rejection_reason: decision === "rejected" ? rejectionReason : undefined,
        }),
      });
      const json = await res.json();
      if (json.success) {
        setDecisionResult({
          success: true,
          message: json.data?.message ?? "Saved.",
        });
        setReopenDecision(false);
        fetchData();
      } else {
        // Backend (final-decision route) now returns a per-blocker list as
        // `error.blockers: string[]` plus a multi-line `error.message` with
        // bullet markers. Render the message verbatim — whitespace-pre-line
        // on the toast container preserves the bullets.
        const message =
          json.error?.message || "Failed to submit decision";
        setDecisionResult({ success: false, message });
        // Approving may have sent the co-borrower request instead.
        fetchData();
      }
    } catch {
      setDecisionResult({ success: false, message: "Network error" });
    } finally {
      setDecisionLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="rounded-2xl border border-gray-200 bg-white p-6">
          <div className="flex items-center gap-4">
            <div className="h-12 w-12 rounded-full bg-gray-100" />
            <div className="flex-1 space-y-2">
              <div className="h-3 w-24 rounded bg-gray-100" />
              <div className="h-5 w-64 rounded bg-gray-200" />
              <div className="h-3 w-40 rounded bg-gray-100" />
            </div>
            <div className="flex gap-2">
              <div className="h-7 w-20 rounded-full bg-gray-100" />
              <div className="h-7 w-24 rounded-full bg-gray-100" />
              <div className="h-7 w-20 rounded-full bg-gray-100" />
            </div>
          </div>
          <div className="mt-6 h-2 w-full rounded-full bg-gray-100" />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 space-y-4">
            <div className="rounded-2xl border border-gray-200 bg-white p-6 h-56" />
            <div className="rounded-2xl border border-gray-200 bg-white p-6 h-72" />
          </div>
          <div className="space-y-4">
            <div className="rounded-2xl border border-gray-200 bg-white p-6 h-40" />
            <div className="rounded-2xl border border-gray-200 bg-white p-6 h-40" />
          </div>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="max-w-2xl mx-auto py-20 text-center">
        <div className="bg-gradient-to-br from-red-50 to-rose-50 border border-red-200 rounded-2xl p-8 shadow-sm">
          <div className="w-12 h-12 rounded-full bg-red-100 mx-auto mb-3 flex items-center justify-center">
            <svg className="w-6 h-6 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
          </div>
          <p className="text-red-700 font-semibold">{error || "Case not found"}</p>
          <button onClick={() => { setError(""); setLoading(true); fetchData(); }}
            className="mt-4 px-4 py-2 text-sm font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 transition-colors">Retry</button>
        </div>
      </div>
    );
  }

  const { lead, personalDetails: pd, documents, metadata, queueEntry, consent: rawConsent } = data;

  // E-247 — the SLA row every verification card carries. Present for any case
  // that has reached the admin queue, whether or not a countdown is running:
  // a card with no row at all is indistinguishable from a broken feature, and
  // "how long has this been waiting" is worth saying on its own.
  //
  // `dueAt` is the CASE deadline, not a per-card one — when it passes the sweep
  // accepts every card still without an admin verdict, so all five share this
  // object and each decides for itself whether it is still eligible
  // (`settled`). It is null unless the automation would actually act: switched
  // on, cards included, a deadline stamped, the sweep not already run, and the
  // case still sitting in the queue. Null ⇒ the row shows elapsed SLA instead
  // of a countdown, which is the honest reading of an unstamped case.
  const cardAutomationOn = Boolean(
    data.kycAutomation?.enabled && data.kycAutomation.autoApproveCards,
  );
  // E-248 — each card counts down to ITS OWN deadline. The map is the snapshot
  // taken at submit, so it keeps the windows the case was admitted under even
  // if an admin edits them afterwards; a case stamped before E-248 has no map
  // and every card falls back to the case deadline, which is exactly how it
  // behaved then.
  const cardAutoAcceptFor = (type: string) => {
    if (!queueEntry) return null;
    const armed =
      cardAutomationOn &&
      !queueEntry.autoApprovedAt &&
      queueEntry.status === "pending_itarang_verification";
    const dueAt = queueEntry.cardSlaDueAt?.[type] ?? queueEntry.slaDueAt ?? null;
    return {
      dueAt: armed ? dueAt : null,
      startAt: queueEntry.submittedAt ?? null,
      now: countdownNow,
      automationEnabled: cardAutomationOn,
    };
  };
  // The co-borrower's cards: only the deadlines stamped when it was submitted.
  const coBorrowerCardsOn = Boolean(
    data.kycAutomation?.enabled && data.kycAutomation.coBorrower?.autoApproveCards,
  );
  const coBorrowerSubmittedAt =
    data.coBorrower && !data.coBorrower.gated ? data.coBorrower.verificationSubmittedAt : null;
  const coBorrowerAutoAcceptFor = (type: string) => {
    if (!queueEntry) return null;
    const armed =
      coBorrowerCardsOn &&
      !queueEntry.autoApprovedAt &&
      queueEntry.status === "pending_itarang_verification";
    return {
      dueAt: armed ? queueEntry.cardSlaDueAt?.[`co_${type}`] ?? null : null,
      startAt: coBorrowerSubmittedAt,
      now: countdownNow,
      automationEnabled: coBorrowerCardsOn,
    };
  };
  // Dedupe consent rows to at most one per applicant. The send-consent route
  // used to INSERT on every call, leaving duplicate consent_records — admins
  // were seeing two "Primary Consent" cards. The backend is now idempotent,
  // but pre-fix data still has duplicates, so we also defend at the render
  // layer: keep the most recent row per consent_for. Co-borrower row is
  // hidden entirely if the lead has no co-borrower record.
  const consent = (() => {
    const buckets = new Map<string, Consent>();
    for (const c of rawConsent) {
      const key = c.consentFor || "primary";
      const prev = buckets.get(key);
      if (!prev) {
        buckets.set(key, c);
        continue;
      }
      // Keep the row that's furthest along — verified > esign_completed >
      // link_sent > anything else. Falls back to most recently signed/viewed.
      const rank = (s: string) =>
        s === "verified" || s === "digitally_signed" ? 4
        : s === "esign_completed" || s === "admin_review_pending" ? 3
        : s === "link_sent" || s === "viewed" ? 2 : 1;
      if (rank(c.consentStatus) >= rank(prev.consentStatus)) {
        buckets.set(key, c);
      }
    }
    const out: Consent[] = [];
    if (buckets.has("primary")) out.push(buckets.get("primary")!);
    if (data.coBorrower && buckets.has("co_borrower")) out.push(buckets.get("co_borrower")!);
    return out;
  })();
  // Documents + verification cards are normally gated behind a consumed coupon
  // (the web "Submit for Verification" step). The WhatsApp dealer console has no
  // coupon step, so for WhatsApp leads we unlock them once the admin has VERIFIED
  // the consent instead (the consent card is always visible above this gate).
  const isWhatsappLead = lead.sourceChannel === "whatsapp";
  const consentVerifiedByAdmin = consent.some(
    (c) => c.consentStatus === "verified" || c.consentStatus === "digitally_signed",
  );
  const docsUnlocked =
    metadata?.couponStatus === "used" ||
    (isWhatsappLead && consentVerifiedByAdmin);
  const isFinalDecided = metadata?.finalDecision === "approved" || metadata?.finalDecision === "rejected";
  const initials = (lead.name || "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase() || "")
    .join("") || "?";

  // Verification completion snapshot
  const verifTypes = ["aadhaar", "pan", "bank", "cibil", "rc"] as const;
  const verifStats = verifTypes.map((t) => {
    const v = data.verificationCards.find((c) => c.type === t);
    return { type: t, status: v?.status || "pending" };
  });
  const verifCompleted = verifStats.filter((v) => v.status === "success" || v.status === "completed").length;
  const verifProgress = Math.round((verifCompleted / verifTypes.length) * 100);

  // Compute optimistic approve readiness from card state, mirroring
  // the server-side gate at /api/admin/kyc/[leadId]/final-decision. When this
  // returns a non-empty list we disable the Approve button and show the
  // reasons in a tooltip. Reject is intentionally always allowed — admins
  // need to be able to close junk leads at any time without first rejecting
  // every individual card.
  const approveBlockers: string[] = [];
  const rejectBlockers: string[] = [];
  const cbCards: Array<{ type: string; adminAction: string | null }> =
    data.coBorrower && "verificationCards" in data.coBorrower
      ? (data.coBorrower.verificationCards as Array<{ type: string; adminAction: string | null }>)
      : [];
  // E-392 — a skipped RC copy waives the RC verification card.
  const rcSkipped = (data.skippedDocs ?? []).some((d) => d.docType === "rc_copy");
  for (const t of verifTypes) {
    if (t === "rc" && rcSkipped) continue;
    const primaryCard = data.verificationCards.find((c) => c.type === t);
    const coBorrowerCard = cbCards.find((c) => c.type === t);

    const primaryAccepted = primaryCard?.adminAction === "accepted";
    const coBorrowerAccepted = coBorrowerCard?.adminAction === "accepted";

    if (!primaryCard && !coBorrowerCard) {
      approveBlockers.push(`${t.toUpperCase()} verification not run yet`);
      continue;
    }
    if (!primaryAccepted && !coBorrowerAccepted) {
      approveBlockers.push(`Click Accept on the ${t.toUpperCase()} card`);
    }
  }
  if (Array.isArray(data.supportingDocs)) {
    for (const d of data.supportingDocs) {
      // Optional supporting docs (isRequired=false) never block approval —
      // an admin can reject an optional doc and still approve the lead.
      if (d.isRequired === false) continue;
      if ((d as { uploadStatus?: string }).uploadStatus !== "verified") {
        approveBlockers.push(`Supporting doc "${(d as { docLabel?: string }).docLabel ?? "(unnamed)"}" must be verified`);
      }
    }
  }

  return (
    <div className="space-y-6 pb-6">
      {/* Header */}
      <div className="relative overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
        {/* Left accent bar */}
        <div className="absolute inset-y-0 left-0 w-1 bg-gradient-to-b from-teal-500 to-emerald-500" />

        <div className="relative p-5 md:p-6">
          <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
            <div className="flex items-start gap-4 min-w-0">
              <div className="flex-shrink-0 w-12 h-12 rounded-xl bg-teal-50 ring-1 ring-teal-100 flex items-center justify-center text-teal-700 font-bold text-base">
                {initials}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 mb-0.5">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-teal-50 text-[10px] font-semibold text-teal-700 ring-1 ring-teal-100 uppercase tracking-wide">
                    <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.857-9.809a.75.75 0 00-1.214-.882l-3.483 4.79-1.88-1.88a.75.75 0 10-1.06 1.061l2.5 2.5a.75.75 0 001.137-.089l4-5.5z" clipRule="evenodd" /></svg>
                    KYC Case Review
                  </span>
                  <span className="text-[11px] text-gray-400 font-mono">#{lead.id}</span>
                </div>
                <h1 className="text-xl md:text-2xl font-bold text-gray-900 truncate">{lead.name || "Unnamed Lead"}</h1>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-gray-500">
                  {lead.phone && (
                    <span className="inline-flex items-center gap-1">
                      <svg className="w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" /></svg>
                      {lead.phone}
                    </span>
                  )}
                  {lead.location && (
                    <span className="inline-flex items-center gap-1">
                      <svg className="w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a2 2 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                      {lead.location}
                    </span>
                  )}
                  {lead.shopName && (
                    <span className="inline-flex items-center gap-1">
                      <svg className="w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.293 2.293c-.63.63-.184 1.707.707 1.707H17m0 0a2 2 0 100 4 2 2 0 000-4zm-8 2a2 2 0 11-4 0 2 2 0 014 0z" /></svg>
                      {lead.shopName}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 lg:flex-shrink-0">
              <button
                type="button"
                onClick={() => fetchData()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium bg-gray-50 text-gray-600 ring-1 ring-inset ring-gray-200 hover:bg-gray-100 transition-colors"
                title="Reload case data from server"
              >
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                Refresh
              </button>
              {queueEntry && (
                <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold ring-1 ring-inset ${
                  queueEntry.priority === "high" ? "bg-red-50 text-red-700 ring-red-600/20" :
                  queueEntry.priority === "medium" ? "bg-amber-50 text-amber-700 ring-amber-600/20" :
                  "bg-emerald-50 text-emerald-700 ring-emerald-600/20"
                }`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${
                    queueEntry.priority === "high" ? "bg-red-500" :
                    queueEntry.priority === "medium" ? "bg-amber-500" :
                    "bg-emerald-500"
                  }`} />
                  {queueEntry.priority.charAt(0).toUpperCase() + queueEntry.priority.slice(1)} Priority
                </span>
              )}
              {queueEntry?.slaAge && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium bg-gray-50 text-gray-600 ring-1 ring-inset ring-gray-200">
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                  SLA {queueEntry.slaAge}
                </span>
              )}
              {/* E-246 — the auto-approval clock. Only one of these can show:
                  either the sweep has already run (autoApprovedAt) or it is
                  still counting down (slaDueAt). Absent entirely on cases that
                  will never auto-approve. */}
              {queueEntry?.autoApprovedAt ? (
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium ring-1 ring-inset ${
                    queueEntry.autoApprovalResult === "approved"
                      ? "bg-violet-50 text-violet-700 ring-violet-600/20"
                      : "bg-amber-50 text-amber-800 ring-amber-600/20"
                  }`}
                  title={
                    queueEntry.autoApprovalResult === "approved"
                      ? "The SLA window elapsed with no admin action, so the system accepted the pending cards and approved this case. The verification providers were NOT called."
                      : queueEntry.autoApprovalResult === "co_borrower_requested"
                      ? "This customer needs a co-borrower, so the system sent the request to the dealer. The file is approved after the co-borrower is submitted."
                      : "The SLA window elapsed but this case could not be auto-approved — an existing rejection blocks the approve gate. It needs you."
                  }
                >
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                  {queueEntry.autoApprovalResult === "approved"
                    ? "Auto-approved by system"
                    : queueEntry.autoApprovalResult === "co_borrower_requested"
                    ? "Co-borrower requested by system"
                    : "Auto-approval blocked"}
                </span>
              ) : queueEntry?.slaDueAt ? (
                (() => {
                  const left = formatAutoApproveCountdown(queueEntry.slaDueAt);
                  return left ? (
                    <span
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium bg-violet-50 text-violet-700 ring-1 ring-inset ring-violet-600/20"
                      title="If nobody reviews this case before the window closes, the system will accept the pending cards and approve it — without calling the verification providers. Rejecting any card stops that."
                    >
                      <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                      Auto-approves in {left}
                    </span>
                  ) : null;
                })()
              ) : null}
              {metadata?.finalDecision && (
                <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold ring-1 ring-inset ${
                  metadata.finalDecision === "approved"
                    ? "bg-emerald-50 text-emerald-700 ring-emerald-600/20"
                    : "bg-red-50 text-red-700 ring-red-600/20"
                }`}>
                  <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                    {metadata.finalDecision === "approved"
                      ? <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                      : <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                    }
                  </svg>
                  {metadata.finalDecision.toUpperCase()}
                </span>
              )}
            </div>
          </div>

          {/* Verification Progress */}
          <div className="mt-5 pt-4 border-t border-gray-100">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">Verification Progress</span>
              <span className="text-[11px] font-semibold text-gray-700">
                <span className="text-teal-600">{verifCompleted}</span>
                <span className="text-gray-400"> / {verifTypes.length} complete</span>
              </span>
            </div>
            <div className="flex items-center gap-3">
              <div className="flex-1 h-1.5 rounded-full bg-gray-100 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-teal-500 to-emerald-500 transition-all duration-700 ease-out"
                  style={{ width: `${verifProgress}%` }}
                />
              </div>
              <div className="flex items-center gap-1">
                {verifStats.map((v) => {
                  const done = v.status === "success" || v.status === "completed";
                  const failed = v.status === "failed";
                  return (
                    <span
                      key={v.type}
                      title={`${v.type}: ${v.status}`}
                      className={`w-6 h-6 rounded-md flex items-center justify-center text-[9px] font-bold uppercase ring-1 ring-inset ${
                        done ? "bg-emerald-50 text-emerald-700 ring-emerald-600/20" :
                        failed ? "bg-red-50 text-red-700 ring-red-600/20" :
                        "bg-gray-50 text-gray-400 ring-gray-200"
                      }`}
                    >
                      {v.type[0]}
                    </span>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Lead Info + Metadata Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
        {/* Lead Info */}
        <div className="lg:col-span-2 bg-white border border-gray-100 rounded-2xl p-6 shadow-sm hover:shadow-md transition-shadow">
          <div className="flex items-center gap-2 mb-5">
            <div className="w-8 h-8 rounded-lg bg-teal-50 flex items-center justify-center ring-1 ring-teal-100">
              <svg className="w-4 h-4 text-teal-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>
            </div>
            <p className="text-sm font-bold text-gray-900">Lead Information</p>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-x-4 gap-y-5 text-sm">
            {[
              { label: "Full Name", value: lead.name || "—", icon: "user" },
              { label: "Phone", value: lead.phone || "—", icon: "phone" },
              lead.shopName && { label: "Shop", value: lead.shopName, icon: "shop" },
              lead.location && { label: "Location", value: lead.location, icon: "pin" },
              pd?.dob && { label: "DOB", value: pd.dob, icon: "calendar" },
              pd?.fatherHusbandName && { label: "Father / Husband", value: pd.fatherHusbandName, icon: "user" },
              pd?.aadhaarNo && { label: "Aadhaar", value: `XXXX-XXXX-${pd.aadhaarNo.slice(-4)}`, icon: "id", mono: true },
              pd?.panNo && { label: "PAN", value: pd.panNo, icon: "id", mono: true },
              pd?.vehicleRc && { label: "Vehicle RC", value: pd.vehicleRc, icon: "car", mono: true },
              pd?.financeType && { label: "Finance Type", value: pd.financeType, icon: "money" },
              pd?.assetType && { label: "Asset Type", value: pd.assetType, icon: "box" },
            ].filter(Boolean).map((f, i) => {
              const field = f as { label: string; value: string; icon: string; mono?: boolean };
              const iconPath: Record<string, React.ReactNode> = {
                user: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />,
                phone: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />,
                shop: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.293 2.293c-.63.63-.184 1.707.707 1.707H17" />,
                pin: <><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a2 2 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" /></>,
                calendar: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />,
                id: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V8a2 2 0 00-2-2h-5m-4 0V5a2 2 0 114 0v1m-4 0h4" />,
                car: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 17a2 2 0 11-4 0 2 2 0 014 0zM19 17a2 2 0 11-4 0 2 2 0 014 0z M13 16V6a1 1 0 00-1-1H4a1 1 0 00-1 1v10a1 1 0 001 1h1m8-1a1 1 0 01-1 1H9m4-1V8a1 1 0 011-1h2.586a1 1 0 01.707.293l3.414 3.414a1 1 0 01.293.707V16a1 1 0 01-1 1h-1m-6-1a1 1 0 001 1h1M5 17a2 2 0 104 0m-4 0a2 2 0 114 0m6 0a2 2 0 104 0m-4 0a2 2 0 114 0" />,
                money: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />,
                box: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />,
              };
              return (
                <div key={i} className="group">
                  <p className="flex items-center gap-1.5 text-[10px] font-semibold text-gray-400 uppercase tracking-wider mb-1">
                    <svg className="w-3 h-3 text-gray-400 group-hover:text-teal-500 transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      {iconPath[field.icon]}
                    </svg>
                    {field.label}
                  </p>
                  <p className={`font-semibold text-gray-900 break-words ${field.mono ? "font-mono text-[13px]" : ""}`}>
                    {field.value}
                  </p>
                </div>
              );
            })}
            {pd?.localAddress && (
              <div className="col-span-2 md:col-span-3 pt-2 mt-1 border-t border-gray-100">
                <p className="flex items-center gap-1.5 text-[10px] font-semibold text-gray-400 uppercase tracking-wider mb-1">
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" /></svg>
                  Address
                </p>
                <p className="font-medium text-gray-800 leading-relaxed">{pd.localAddress}</p>
              </div>
            )}
          </div>
        </div>

        {/* Side Panel: Coupon + Consent + Queue */}
        <div className="space-y-5">
          {/* Coupon */}
          {metadata && (
            <div className="bg-white border border-gray-100 rounded-2xl p-5 shadow-sm hover:shadow-md transition-shadow">
              <div className="flex items-center gap-2 mb-4">
                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-purple-50 to-purple-100 flex items-center justify-center ring-1 ring-purple-100">
                  <svg className="w-4 h-4 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z" /></svg>
                </div>
                <p className="text-sm font-bold text-gray-900">Coupon & Case</p>
              </div>
              <div className="space-y-3 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-500 font-medium">Coupon Code</span>
                  <span className="font-mono font-semibold text-gray-900 bg-gray-50 px-2 py-0.5 rounded border border-gray-200 text-[12px]">{metadata.couponCode || "—"}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-500 font-medium">Status</span>
                  <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold ring-1 ring-inset ${
                    metadata.couponStatus === "used" ? "bg-emerald-50 text-emerald-700 ring-emerald-600/20" :
                    metadata.couponStatus === "reserved" ? "bg-amber-50 text-amber-700 ring-amber-600/20" :
                    "bg-gray-50 text-gray-600 ring-gray-500/20"
                  }`}>
                    {metadata.couponStatus || "—"}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-500 font-medium">Case Type</span>
                  <span className="font-semibold text-gray-900 capitalize text-[13px]">{metadata.caseType || "—"}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-500 font-medium">Documents</span>
                  <span className="inline-flex items-center gap-1 font-semibold text-gray-900">
                    <svg className="w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                    {metadata.documentsCount || 0}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-gray-100">
                  <span className="text-xs text-gray-500 font-medium">Dealer Edits</span>
                  <span className={`inline-flex items-center gap-1 text-[11px] font-semibold ${metadata.dealerEditsLocked ? "text-red-600" : "text-emerald-600"}`}>
                    {metadata.dealerEditsLocked ? (
                      <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M5 9V7a5 5 0 0110 0v2a2 2 0 012 2v5a2 2 0 01-2 2H5a2 2 0 01-2-2v-5a2 2 0 012-2zm8-2v2H7V7a3 3 0 016 0z" clipRule="evenodd" /></svg>
                    ) : (
                      <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20"><path d="M10 2a5 5 0 00-5 5v2a2 2 0 00-2 2v5a2 2 0 002 2h10a2 2 0 002-2v-5a2 2 0 00-2-2H7V7a3 3 0 015.905-.75 1 1 0 001.937-.5A5.002 5.002 0 0010 2z" /></svg>
                    )}
                    {metadata.dealerEditsLocked ? "Locked" : "Unlocked"}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Consent — Collapsible */}
          {consent.length > 0 && (() => {
            const verifiedCount = consent.filter((c) => c.consentStatus === "verified" || c.consentStatus === "digitally_signed").length;
            const pendingCount = consent.length - verifiedCount;
            return (
              <div className="bg-white border border-gray-100 rounded-2xl shadow-sm overflow-hidden">
                {/* Clickable Header */}
                <button
                  type="button"
                  onClick={() => setConsentExpanded(!consentExpanded)}
                  className="w-full flex items-center justify-between p-4 hover:bg-gray-50/50 transition-colors"
                >
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-blue-50 to-blue-100 flex items-center justify-center ring-1 ring-blue-100">
                      <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg>
                    </div>
                    <div className="text-left">
                      <p className="text-sm font-bold text-gray-900">Consent</p>
                      <div className="flex items-center gap-2 mt-0.5">
                        {verifiedCount > 0 && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-green-700">
                            <span className="w-1.5 h-1.5 rounded-full bg-green-500" />
                            {verifiedCount} verified
                          </span>
                        )}
                        {pendingCount > 0 && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                            {pendingCount} pending
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-semibold text-gray-400 bg-gray-50 px-2 py-0.5 rounded-full">{consent.length}</span>
                    <svg className={`w-4 h-4 text-gray-400 transition-transform duration-200 ${consentExpanded ? "rotate-180" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                    </svg>
                  </div>
                </button>

                {/* Expandable Content */}
                <div className={`transition-all duration-200 ease-in-out overflow-hidden ${consentExpanded ? "max-h-[2000px] opacity-100" : "max-h-0 opacity-0"}`}>
                  <div className="px-4 pb-4 space-y-2 border-t border-gray-100">
                    {consent.map((c) => {
                      // Only consider the signed PDF here — never the unsigned
                      // generated_pdf_url. Admin must approve against the
                      // customer's actual signed document.
                      const pdfUrl = consentPdfOverrides[c.id] ?? c.signedConsentUrl;
                      const isPrimary = c.consentFor === "primary";
                      // View / Approve / Reject available for both primary and
                      // co-borrower so admin can verify the co-borrower's signed
                      // consent from this same card. Verify endpoint operates
                      // by consentId and is already scope-agnostic.
                      const isViewable = !!pdfUrl;
                      const isVerified = c.consentStatus === "verified" || c.consentStatus === "digitally_signed";
                      // Accept both the canonical "admin_rejected" and the legacy "rejected".
                      const isRejected = c.consentStatus === "rejected" || c.consentStatus === "admin_rejected";
                      // Aadhaar-mismatch / eSign failure outcomes.
                      const isMismatch = c.consentStatus === "esign_failed" || c.consentStatus === "esign_blocked";
                      const isViewed = !!c.adminViewedAt && !isVerified && !isRejected;
                      const isEsignCompleted = c.consentStatus === "esign_completed" || c.consentStatus === "admin_review_pending";
                      // Signed PDF is pullable any time an eSign transaction
                      // exists — covers the case where the webhook didn't fire
                      // but DigiO already has the signed document.
                      const canFetchSigned = !readOnly && !pdfUrl && !!c.esignTransactionId;
                      const canDecide = !readOnly && !isVerified && !isRejected && (isViewable || isEsignCompleted);
                      // Re-issue a fresh consent after rejection or an Aadhaar mismatch/failure.
                      const canRegenerate = !readOnly && canRegenerateConsent && (isRejected || isMismatch);
                      const isRegeneratingThis = consentActionLoading === `${c.id}:regenerate`;
                      const isConfirmingReject = pendingRejectId === c.id;
                      const isApprovingThis = consentActionLoading === `${c.id}:approve`;
                      const isRejectingThis = consentActionLoading === `${c.id}:reject`;

                      const statusCfg = isVerified
                        ? { dot: "bg-green-500", badge: "bg-green-50 text-green-700 ring-green-600/20", label: "Verified" }
                        : isRejected
                          ? { dot: "bg-red-500", badge: "bg-red-50 text-red-700 ring-red-600/20", label: "Rejected" }
                          : isViewed
                            ? { dot: "bg-blue-500", badge: "bg-blue-50 text-blue-700 ring-blue-600/20", label: "Under Review" }
                            : { dot: "bg-amber-500", badge: "bg-amber-50 text-amber-800 ring-amber-600/20", label: c.consentStatus.replace(/_/g, " ") };

                      const cardBorder = isVerified
                        ? "border-green-200 bg-green-50/30"
                        : isRejected
                          ? "border-red-200 bg-red-50/30"
                          : "border-gray-100 bg-white";

                      const signedRelative = formatRelativeTime(c.signedAt);
                      const verifiedRelative = formatRelativeTime(c.verifiedAt);
                      const viewedRelative = formatRelativeTime(c.adminViewedAt);

                      const metaParts: string[] = [];
                      if (c.consentType) metaParts.push(prettyConsentType(c.consentType));
                      if (signedRelative) metaParts.push(`Signed ${signedRelative}`);
                      if (!isVerified && !isRejected && viewedRelative) metaParts.push(`Viewed ${viewedRelative}`);

                      return (
                        <div key={c.id} className={`border rounded-xl p-3 transition-colors ${cardBorder}`}>
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="flex-shrink-0 w-7 h-7 rounded-md bg-gray-50 border border-gray-200 flex items-center justify-center">
                              <svg className="w-3.5 h-3.5 text-gray-500" viewBox="0 0 20 20" fill="currentColor">
                                <path fillRule="evenodd" d="M4 4a2 2 0 012-2h5.586A2 2 0 0113 2.586L15.414 5A2 2 0 0116 6.414V16a2 2 0 01-2 2H6a2 2 0 01-2-2V4z" clipRule="evenodd" />
                              </svg>
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <p className="font-medium text-[13px] text-gray-900 truncate">
                                  {prettyConsentFor(c.consentFor)}
                                </p>
                                <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold ring-1 ring-inset capitalize ${statusCfg.badge}`}>
                                  <span className={`w-1 h-1 rounded-full ${statusCfg.dot}`} />
                                  {statusCfg.label}
                                </span>
                              </div>
                              {metaParts.length > 0 && (
                                <p className="text-[10px] text-gray-500 truncate">{metaParts.join(" · ")}</p>
                              )}
                              {/* A system verification is described by the
                                  timeline below, which shows the window it sat
                                  out as well as the outcome — saying it twice
                                  in two different shapes just crowds the card. */}
                              {isVerified && verifiedRelative && c.verificationSource !== "system" && (
                                <p className="text-[10px] text-green-700">
                                  Approved by admin {verifiedRelative}
                                </p>
                              )}
                              {/* E-247 — the automation timeline. Replaces the
                                  bare countdown line: it also covers the states
                                  where no clock is running, which is what made
                                  the automation look absent from this card. */}
                              <ConsentAutomationTimeline
                                consent={c}
                                automation={automationForConsent(data?.kycAutomation, c.consentFor)}
                                now={countdownNow}
                              />
                              {isRejected && verifiedRelative && (
                                <p className="text-[10px] text-red-700">Rejected by admin {verifiedRelative}</p>
                              )}
                              {c.signerAadhaarMasked && (
                                <p className="text-[10px] text-gray-600">
                                  Signed with Aadhaar ending{" "}
                                  <span className="font-semibold">{c.signerAadhaarMasked}</span>
                                  {typeof c.signerNameMatchScore === "number" && (
                                    <span className="text-gray-400"> · name match {c.signerNameMatchScore}%</span>
                                  )}
                                </p>
                              )}
                              {c.signatureCheckNote && (
                                <p className={`text-[10px] mt-0.5 ${c.signatureCheckNote.includes("signature found") ? "text-emerald-700" : "text-amber-700"}`}>
                                  {c.signatureCheckNote}
                                </p>
                              )}
                              {isMismatch && c.esignErrorMessage && (
                                <p className="text-[10px] text-red-700 mt-0.5">{c.esignErrorMessage}</p>
                              )}
                              {canFetchSigned && (
                                <button type="button"
                                  disabled={fetchingPdfId === c.id}
                                  onClick={(e) => { e.stopPropagation(); handleFetchPdf(c); }}
                                  className="text-[10px] text-teal-600 hover:text-teal-800 italic underline cursor-pointer disabled:opacity-50">
                                  {fetchingPdfId === c.id ? "Fetching signed PDF..." : "Pull signed PDF from DigiO"}
                                </button>
                              )}
                              {!pdfUrl && !c.esignTransactionId && (
                                <p className="text-[10px] text-gray-400 italic">Consent not yet sent for signature</p>
                              )}
                            </div>
                          </div>

                          {(isViewable || canDecide || isEsignCompleted || canRegenerate) && (
                            <div className="mt-2 pt-2 border-t border-gray-100 flex items-center gap-1.5 flex-wrap">
                              {canRegenerate && (
                                <button type="button" disabled={consentActionLoading !== null}
                                  onClick={() => handleRegenerateConsent(c)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md text-white bg-teal-600 hover:bg-teal-700 disabled:opacity-50 transition-colors">
                                  {isRegeneratingThis ? "Regenerating..." : "Regenerate Consent"}
                                </button>
                              )}
                              {isViewable && (
                                <button type="button" onClick={() => handleConsentClick(c)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md border border-gray-200 text-gray-700 bg-white hover:bg-gray-50 transition-colors">
                                  <svg className="w-3 h-3" viewBox="0 0 20 20" fill="currentColor"><path d="M10 12a2 2 0 100-4 2 2 0 000 4z" /><path fillRule="evenodd" d="M.664 10.59a1.651 1.651 0 010-1.186A10.004 10.004 0 0110 3c4.257 0 7.893 2.66 9.336 6.41.147.381.147.804 0 1.186A10.004 10.004 0 0110 17c-4.257 0-7.893-2.66-9.336-6.41zM14 10a4 4 0 11-8 0 4 4 0 018 0z" clipRule="evenodd" /></svg>
                                  View PDF
                                </button>
                              )}
                              {canDecide && (
                                <>
                                  <button type="button" disabled={consentActionLoading !== null}
                                    onClick={() => { setPendingRejectId(null); handleConsentVerify(c, "approve"); }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md text-white bg-green-600 hover:bg-green-700 disabled:opacity-50 transition-colors">
                                    {isApprovingThis ? "Approving..." : "Approve"}
                                  </button>
                                  {isConfirmingReject ? (
                                    <>
                                      <button type="button" disabled={consentActionLoading !== null}
                                        onClick={() => handleConsentVerify(c, "reject")}
                                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 transition-colors">
                                        {isRejectingThis ? "Rejecting..." : "Confirm"}
                                      </button>
                                      <button type="button" onClick={() => setPendingRejectId(null)}
                                        className="px-1.5 py-1 text-[11px] text-gray-500 hover:text-gray-800">Cancel</button>
                                    </>
                                  ) : (
                                    <button type="button" disabled={consentActionLoading !== null}
                                      onClick={() => setPendingRejectId(c.id)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md border border-red-200 text-red-700 bg-white hover:bg-red-50 disabled:opacity-50 transition-colors">
                                      Reject
                                    </button>
                                  )}
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {consentActionError && (
                    <div className="mx-4 mb-4 flex items-start gap-2 p-2 rounded-lg bg-red-50 border border-red-200">
                      <svg className="w-4 h-4 text-red-600 mt-0.5 flex-shrink-0" viewBox="0 0 20 20" fill="currentColor">
                        <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                      </svg>
                      <p className="text-xs text-red-700">{consentActionError}</p>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}
        </div>
      </div>

      {/* Verifications + Documents only appear once the dealer has clicked
          "Submit for Verification" on their KYC page. That action consumes
          the reserved coupon and flips metadata.couponStatus from 'reserved'
          to 'used'. Until then (no coupon, or coupon merely 'reserved' after
          validate-coupon), the admin sees a placeholder — early review of
          documents the dealer might still be replacing is not allowed. */}
      {!docsUnlocked ? (<>
        <div className="bg-white border border-gray-200 rounded-2xl p-8 text-center shadow-sm">
          <div className="w-12 h-12 rounded-full bg-amber-50 ring-1 ring-amber-200 mx-auto mb-3 flex items-center justify-center">
            <svg className="w-6 h-6 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
          <p className="text-sm font-bold text-gray-900">
            {isWhatsappLead ? "Verify Consent to Unlock Documents" : "Awaiting Dealer Submission"}
          </p>
          <p className="text-xs text-gray-500 mt-1 max-w-md mx-auto">
            {isWhatsappLead
              ? "This lead was created over WhatsApp. Review and verify the customer's consent above — the documents and verification cards will unlock here once the consent is verified."
              : metadata?.couponStatus === "reserved"
              ? "Dealer has validated the coupon but has not yet clicked Submit for Verification. Documents will appear here once the dealer formally submits."
              : "Documents and verification cards will appear here once the dealer uploads documents, validates the coupon, and clicks Submit for Verification."}
          </p>
        </div>
        {/* No tabs before the submit, but the steps so far are already worth tracking. */}
        {isOtherFinanceLead && <OtherFinanceTracking leadId={leadId} />}
      </>) : (<>
      {/* Tab Navigation */}
      <div className="inline-flex max-w-full gap-1 overflow-x-auto whitespace-nowrap bg-gray-100 p-1.5 rounded-2xl border border-gray-200 shadow-sm">
        <button onClick={() => setActiveTab("verifications")}
          className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold transition-all ${
            activeTab === "verifications"
              ? "bg-white text-teal-700 shadow-md ring-1 ring-teal-100"
              : "text-gray-600 hover:text-gray-900 hover:bg-white/60"
          }`}>
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg>
          Verification Cards
        </button>
        <button onClick={() => setActiveTab("documents")}
          className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold transition-all ${
            activeTab === "documents"
              ? "bg-white text-teal-700 shadow-md ring-1 ring-teal-100"
              : "text-gray-600 hover:text-gray-900 hover:bg-white/60"
          }`}>
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
          Documents
          <span className={`ml-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
            activeTab === "documents" ? "bg-teal-100 text-teal-700" : "bg-gray-200 text-gray-600"
          }`}>{documents.length}</span>
        </button>
        {showLenderTab && <button onClick={() => setActiveTab("nbfc")}
          className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold transition-all ${
            activeTab === "nbfc"
              ? "bg-white text-teal-700 shadow-md ring-1 ring-teal-100"
              : "text-gray-600 hover:text-gray-900 hover:bg-white/60"
          }`}>
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>
          NBFC Actions
        </button>}
        {isOtherFinanceLead && <button onClick={() => setActiveTab("tracking")}
          className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold transition-all ${
            activeTab === "tracking"
              ? "bg-white text-teal-700 shadow-md ring-1 ring-teal-100"
              : "text-gray-600 hover:text-gray-900 hover:bg-white/60"
          }`}>
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
          Tracking
        </button>}
      </div>

      {/* Verification Cards */}
      {activeTab === "verifications" && (
        <fieldset
          disabled={readOnly}
          className={`grid min-w-0 grid-cols-1 xl:grid-cols-2 gap-5 items-start ${readOnly ? "[&_button]:hidden" : ""}`}
        >
          {/* Aadhaar */}
          <AadhaarCard
            leadId={leadId}
            leadName={lead.name}
            phone={lead.phone}
            email={pd?.email || undefined}
            leadDob={pd?.dob || undefined}
            leadFatherName={pd?.fatherHusbandName || undefined}
            leadAddress={pd?.localAddress || undefined}
            existingTransaction={latestDigilocker ? {
              id: latestDigilocker.id,
              status: latestDigilocker.status,
              aadhaarExtractedData: latestDigilocker.aadhaarExtractedData,
              crossMatchResult: latestDigilocker.crossMatchResult as CrossMatchResult | null,
              expiresAt: latestDigilocker.expiresAt || undefined,
            } : null}
            existingVerification={getVerification("aadhaar") ? {
              id: getVerification("aadhaar")!.id,
              status: getVerification("aadhaar")!.status,
              adminAction: getVerification("aadhaar")!.adminAction,
              adminActionNotes: getVerification("aadhaar")!.adminActionNotes,
              adminActionSource: getVerification("aadhaar")!.adminActionSource,
            } : null}
            autoAccept={cardAutoAcceptFor("aadhaar")}
            onActionComplete={fetchData}
            onLinkChange={fetchData}
          />

          {/* PAN */}
          <PANCard
            // A result that arrives while the page is open must show: the card keeps its first state.
            key={`pan-${panRow?.status ?? "none"}-${panRow?.completedAt ?? ""}`}
            link={panLink}
            phone={lead.phone}
            leadId={leadId}
            leadName={lead.name}
            panNumber={pd?.panNo || ocrPan || undefined}
            dob={pd?.dob || ocrDob || undefined}
            ocrData={documents.find((d) => d.docType === "pan_card")?.ocrData || null}
            existingVerification={getVerification("pan") ? {
              id: getVerification("pan")!.id,
              apiRequest: getVerification("pan")!.apiRequest,
              status: getVerification("pan")!.status,
              adminAction: getVerification("pan")!.adminAction,
              adminActionNotes: getVerification("pan")!.adminActionNotes,
              adminActionSource: getVerification("pan")!.adminActionSource,
              matchScore: getVerification("pan")!.matchScore,
              apiResponse: getVerification("pan")!.apiResponse,
            } : null}
            autoAccept={cardAutoAcceptFor("pan")}
            onActionComplete={fetchData}
          />

          {/* Bank */}
          <BankCard
            leadId={leadId}
            leadName={lead.name}
            accountNumber={ocrAccountNumber}
            ifsc={ocrIfsc}
            bankName={ocrBankName}
            branch={ocrBranch}
            ocrData={documents.find((d) => ["bank_statement", "cheque_1", "cheque_2", "cheque_3", "cheque_4"].includes(d.docType) && d.ocrData)?.ocrData || null}
            existingVerification={getVerification("bank") ? {
              id: getVerification("bank")!.id,
              status: getVerification("bank")!.status,
              adminAction: getVerification("bank")!.adminAction,
              adminActionNotes: getVerification("bank")!.adminActionNotes,
              adminActionSource: getVerification("bank")!.adminActionSource,
              matchScore: getVerification("bank")!.matchScore,
              apiResponse: getVerification("bank")!.apiResponse,
            } : null}
            autoAccept={cardAutoAcceptFor("bank")}
            onActionComplete={fetchData}
          />

          {/* CIBIL */}
          <CIBILCard
            leadId={leadId}
            leadName={lead.name}
            panNumber={
              pd?.panNo ||
              ocrPan ||
              ((getVerification("pan")?.apiRequest as Record<string, unknown> | undefined)?.pan_number as string | undefined) ||
              undefined
            }
            dob={pd?.dob || ocrDob || undefined}
            phone={lead.phone}
            address={pd?.localAddress || undefined}
            existingVerification={getVerification("cibil") ? {
              id: getVerification("cibil")!.id,
              status: getVerification("cibil")!.status,
              matchScore: getVerification("cibil")!.matchScore,
              adminAction: getVerification("cibil")!.adminAction,
              adminActionNotes: getVerification("cibil")!.adminActionNotes,
              adminActionSource: getVerification("cibil")!.adminActionSource,
              apiResponse: getVerification("cibil")!.apiResponse,
            } : null}
            autoAccept={cardAutoAcceptFor("cibil")}
            onActionComplete={fetchData}
          />

          {/* RC */}
          <RCCard
            leadId={leadId}
            rcNumber={pd?.vehicleRc || ocrRcNumber || undefined}
            ocrData={documents.find((d) => d.docType === "rc_copy")?.ocrData || null}
            existingVerification={getVerification("rc") ? {
              id: getVerification("rc")!.id,
              status: getVerification("rc")!.status,
              adminAction: getVerification("rc")!.adminAction,
              adminActionNotes: getVerification("rc")!.adminActionNotes,
              adminActionSource: getVerification("rc")!.adminActionSource,
              apiResponse: getVerification("rc")!.apiResponse,
            } : null}
            autoAccept={cardAutoAcceptFor("rc")}
            onActionComplete={fetchData}
          />

        </fieldset>
      )}

      {/* Step 3 — Panel 2: Document Requests card (BRD §2.9.3). Always
          rendered while on the verifications tab so admins can request docs
          from a card-style UI; the panel body shows requested docs below. */}
      {activeTab === "verifications" && (
        <SupportingDocsPanel
          leadId={leadId}
          docs={data.supportingDocs}
          onRefresh={fetchData}
          onRequestDocs={readOnly ? undefined : () => setShowGlobalDocsModal(true)}
          readOnly={readOnly}
        />
      )}

      {/* Change 6 — everything the NBFC has verified / asked for on this lead,
          with Forward / Push / Decline / Message controls. Self-fetches; renders
          nothing when there is no NBFC activity. */}
      {/* NBFC Actions — its own tab. Every NBFC-originated action for this lead
          (per-doc verdicts + notes + attachments, correction / additional-doc /
          co-borrower requests, manual-consent uploads, direct messages). */}
      {activeTab === "nbfc" && (
        <>
          <NbfcKycVerificationCard leadId={leadId} />
          {/* E-238 — read-only record of the dealer <-> NBFC haggling over the
              firm offer. Self-hides when nobody negotiated. */}
          <OfferNegotiationsPanel leadId={leadId} />
        </>
      )}

      {/* Every step on an Other/Self Finance lead, with date, time and who. */}
      {activeTab === "tracking" && isOtherFinanceLead && <OtherFinanceTracking leadId={leadId} />}

      {/* Step 3 — Panel 3: Co-Borrower KYC Review (BRD §2.9.3) */}
      {activeTab === "verifications" && data.coBorrower && !data.coBorrower.gated && (
        <CoBorrowerPanel
          leadId={leadId}
          coBorrower={data.coBorrower as CoBorrowerData}
          autoAcceptFor={coBorrowerAutoAcceptFor}
          onRefresh={fetchData}
          readOnly={readOnly}
        />
      )}

      {/* Awaiting Dealer Submission Banner — shown when admin requested
          a co-borrower but the dealer hasn't yet hit Submit for Verification
          on Step 3. Documents and verification controls are intentionally
          withheld until the dealer formally submits. */}
      {activeTab === "verifications" && data.coBorrower?.gated && (
        <div className="bg-gradient-to-r from-amber-50 to-orange-50 border border-amber-200 rounded-2xl p-5 flex flex-col sm:flex-row items-start sm:items-center gap-4">
          <div className="flex-shrink-0 w-10 h-10 rounded-xl bg-amber-100 flex items-center justify-center">
            <svg className="w-5 h-5 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold text-gray-900">
              {data.coBorrower.requestedAt ? "Co-borrower KYC requested — awaiting dealer submission" : "Co-borrower not submitted — no request sent yet"}
            </p>
            <p className="text-xs text-gray-600 mt-0.5">
              {!data.coBorrower.requestedAt && "A co-borrower was opened on this file, but nobody has been asked for the details. "}
              Documents and verification controls will appear here once the dealer submits Step 3.
              {data.coBorrower.requestedAt && (
                <> Requested on {new Date(data.coBorrower.requestedAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}.</>
              )}
            </p>
          </div>
          {!readOnly && data.coBorrower.requestedAt && <ResendRequestButton leadId={leadId} kind="coborrower" />}
          {/* No saved request (the record came from the dealer page or a chat): nothing to resend, so ask now. */}
          {!readOnly && !data.coBorrower.requestedAt && (
            <button
              type="button"
              onClick={() => setShowCoBorrowerModal(true)}
              className="inline-flex items-center px-3 py-1.5 rounded-lg text-xs font-semibold border border-amber-300 bg-white text-amber-800 hover:bg-amber-50 transition-colors flex-shrink-0"
            >
              Send request
            </button>
          )}
        </div>
      )}

      {/* Request Co-Borrower Banner — shown when no co-borrower exists yet */}
      {activeTab === "verifications" && !data.coBorrower && !readOnly && (
        <div className="bg-gradient-to-r from-amber-50 to-orange-50 border border-amber-200 rounded-2xl p-5 flex flex-col sm:flex-row items-start sm:items-center gap-4">
          <div className="flex-shrink-0 w-10 h-10 rounded-xl bg-amber-100 flex items-center justify-center">
            <svg className="w-5 h-5 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z" />
            </svg>
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold text-gray-900">Need a Co-Borrower?</p>
            <p className="text-xs text-gray-600 mt-0.5">Request co-borrower KYC if CIBIL is low, income insufficient, high DTI ratio, or risk flags detected.</p>
          </div>
          <button
            type="button"
            onClick={() => setShowCoBorrowerModal(true)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold text-white bg-amber-600 hover:bg-amber-700 transition-colors shadow-sm flex-shrink-0"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z" />
            </svg>
            Request Co-Borrower KYC
          </button>
        </div>
      )}

      {/* Documents Tab — split into Primary and Co-Borrower sections so admins
          can review each applicant's docs separately instead of a flat mixed
          grid. Co-Borrower section is hidden when there are no co-borrower
          docs and no co-borrower record on the lead. */}
      {activeTab === "documents" && (() => {
        // Primary = explicitly marked primary OR has no marker (legacy rows).
        // Anything else (co_borrower, coborrower, co-borrower, borrower, ...)
        // falls into the co-borrower bucket so DB rows with non-canonical
        // doc_for values still get surfaced under the right section.
        const isPrimaryDoc = (d: Document) =>
          !d.docFor || d.docFor === "customer" || d.docFor === "primary";
        const primaryDocs = documents.filter(isPrimaryDoc);
        const coBorrowerDocs = documents.filter((d) => !isPrimaryDoc(d));
        const renderDocCard = (doc: Document) => {
          const label = DOC_TYPE_LABELS[doc.docType] || doc.docType;
          const docIsPdf = isPdfUrl(doc.fileUrl);
          // ID 166: open through a fresh 15-minute link, so the address in the
          // viewer (or its open-in-new-tab fallback) stops working if pasted.
          const openDoc = async () => {
            if (!doc.fileUrl) return;
            let url = doc.fileUrl;
            try {
              url = await freshFileUrl(doc.fileUrl);
            } catch (err) {
              alert(err instanceof Error ? err.message : "You can't open this file.");
              return;
            }
            if (docIsPdf) setPdfViewer({ url, title: label });
            else setLightboxUrl(url);
          };
          return (
          <button key={doc.id} onClick={openDoc}
            className="group bg-white border border-gray-100 rounded-2xl p-3 hover:border-teal-300 hover:shadow-lg hover:-translate-y-0.5 transition-all text-left shadow-sm">
            <div className="aspect-[4/3] bg-gradient-to-br from-gray-100 to-gray-50 rounded-xl mb-3 overflow-hidden flex items-center justify-center relative ring-1 ring-gray-100">
              {doc.fileUrl ? (
                docIsPdf ? (
                  <div className="w-full h-full flex flex-col items-center justify-center">
                    <div className="w-12 h-14 bg-white rounded-lg shadow-sm border border-gray-200 flex flex-col items-center justify-center">
                      <FileText className="w-6 h-6 text-red-400" strokeWidth={2.2} />
                      <span className="text-[8px] font-black text-red-500 tracking-wider mt-0.5">PDF</span>
                    </div>
                  </div>
                ) : (
                  <Image src={doc.fileUrl} alt={doc.docType} fill
                    className="object-cover group-hover:scale-110 transition-transform duration-300" />
                )
              ) : (
                <svg className="w-8 h-8 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
              )}
              <div className="absolute inset-0 bg-gradient-to-t from-black/20 to-transparent opacity-0 group-hover:opacity-100 transition-opacity" />
            </div>
            <p className="text-[13px] font-semibold text-gray-800 truncate group-hover:text-teal-700 transition-colors">
              {label}
            </p>
            <span className={`inline-flex items-center gap-1 mt-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold ring-1 ring-inset capitalize ${
              doc.verificationStatus === "success" ? "bg-emerald-50 text-emerald-700 ring-emerald-600/20" :
              doc.verificationStatus === "failed" ? "bg-red-50 text-red-700 ring-red-600/20" :
              doc.verificationStatus === "in_progress" || doc.verificationStatus === "awaiting_action" ? "bg-amber-50 text-amber-700 ring-amber-600/20" :
              "bg-gray-50 text-gray-600 ring-gray-500/20"
            }`}>
              <span className={`w-1.5 h-1.5 rounded-full ${
                doc.verificationStatus === "success" ? "bg-emerald-500" :
                doc.verificationStatus === "failed" ? "bg-red-500" :
                doc.verificationStatus === "in_progress" || doc.verificationStatus === "awaiting_action" ? "bg-amber-500" :
                "bg-gray-400"
              }`} />
              {doc.verificationStatus.replace(/_/g, " ")}
            </span>
          </button>
          );
        };

        if (documents.length === 0) {
          return (
            <div className="bg-gradient-to-br from-gray-50 to-gray-100/50 border-2 border-dashed border-gray-200 rounded-2xl p-12 text-center">
              <div className="w-14 h-14 rounded-2xl bg-white shadow-sm mx-auto mb-3 flex items-center justify-center">
                <svg className="w-7 h-7 text-gray-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
              </div>
              <p className="text-gray-500 font-medium">No documents uploaded yet</p>
            </div>
          );
        }

        return (
          <div className="space-y-6">
            {/* Primary Applicant section */}
            <section>
              <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3 flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-teal-500" />
                Primary Applicant Documents
                <span className="text-gray-400 normal-case font-normal">({primaryDocs.length})</span>
              </h3>
              {primaryDocs.length > 0 ? (
                <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4">
                  {primaryDocs.map(renderDocCard)}
                </div>
              ) : (
                <p className="text-sm text-gray-400 italic">No primary documents uploaded yet.</p>
              )}
              {(data.skippedDocs ?? []).length > 0 && (
                <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-amber-800 mb-2">
                    Skipped documents ({data.skippedDocs!.length})
                  </p>
                  <ul className="space-y-1.5">
                    {data.skippedDocs!.map((d) => (
                      <li key={d.docType} className="text-sm text-amber-900">
                        <b>{d.label}</b> — {d.reason}
                        <span className="block text-xs text-amber-700">
                          {d.skippedByName ?? "—"} · {d.channel === "whatsapp" ? "WhatsApp" : "CRM"} ·{" "}
                          {new Date(d.skippedAt).toLocaleString("en-IN")}
                          {d.docType === "rc_copy" ? " · RC verification not needed" : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>

            {/* Co-Borrower section — only render when co-borrower exists or
                their docs exist. Avoids confusing empty section on solo leads.
                When the dealer hasn't submitted Step 3 yet, the case-review
                API marks coBorrower as gated; suppress this section so admin
                doesn't see (or act on) documents pre-submission. */}
            {(coBorrowerDocs.length > 0 || data.coBorrower) && !data.coBorrower?.gated && (
              <section>
                <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3 flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-purple-500" />
                  Co-Borrower Documents
                  <span className="text-gray-400 normal-case font-normal">({coBorrowerDocs.length})</span>
                </h3>
                {coBorrowerDocs.length > 0 ? (
                  <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4">
                    {coBorrowerDocs.map(renderDocCard)}
                  </div>
                ) : (
                  <p className="text-sm text-gray-400 italic">Co-borrower hasn&apos;t uploaded any documents yet.</p>
                )}
              </section>
            )}
          </div>
        );
      })()}
      </>)}

      {/* Document Lightbox */}
      {lightboxUrl && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-8"
          onClick={() => setLightboxUrl(null)}>
          <div className="relative max-w-4xl max-h-full" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => setLightboxUrl(null)}
              className="absolute -top-3 -right-3 w-8 h-8 bg-white rounded-full shadow-lg flex items-center justify-center text-gray-600 hover:text-gray-900">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
            <Image src={lightboxUrl} alt="Document" width={800} height={600}
              className="max-h-[80vh] w-auto rounded-lg shadow-2xl" />
          </div>
        </div>
      )}

      {/* PDF document viewer — dealers can upload KYC docs as PDFs, which the
          image lightbox can't render. Reuse the iframe-based modal (with its
          open-in-new-tab fallback) used for consent PDFs. */}
      {pdfViewer && (
        <ConsentPdfViewerModal
          open
          onClose={() => setPdfViewer(null)}
          pdfUrl={pdfViewer.url}
          title={pdfViewer.title}
        />
      )}

      {/* Consent PDF Viewer — only open with a signed URL; handleConsentClick
          is responsible for resolving it before opening the modal. */}
      {viewingConsent && viewingConsent.signedConsentUrl && (
        <ConsentPdfViewerModal
          open
          onClose={() => setViewingConsent(null)}
          pdfUrl={viewingConsent.signedConsentUrl}
          title={`Consent — ${viewingConsent.consentFor}`}
        />
      )}

      {/* Final Decision Panel */}
      <div className="relative bg-white border border-gray-100 rounded-3xl p-6 md:p-7 shadow-xl ring-1 ring-gray-200/50 overflow-hidden">
        {/* Decorative gradient strip */}
        <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-teal-500 via-emerald-500 to-blue-500" />

        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-teal-500 to-emerald-500 flex items-center justify-center shadow-md shadow-teal-500/20">
              <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg>
            </div>
            <div>
              <h2 className="text-lg font-bold text-gray-900">Final Decision</h2>
              <p className="text-xs text-gray-500">{readOnly ? "Trontek decides this KYC case" : "Submit your verdict for this KYC case"}</p>
            </div>
          </div>
          {isFinalDecided && metadata?.finalDecision && (
            <span className={`inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-sm font-bold ring-2 ${
              metadata.finalDecision === "approved"
                ? "bg-emerald-50 text-emerald-700 ring-emerald-200"
                : "bg-red-50 text-red-700 ring-red-200"
            }`}>
              <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                {metadata.finalDecision === "approved"
                  ? <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                  : <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                }
              </svg>
              Already {metadata.finalDecision.toUpperCase()}
            </span>
          )}
          {isFinalDecided && !reopenDecision && !readOnly && (
            <button type="button"
              onClick={() => { setReopenDecision(true); setDecisionResult(null); }}
              className="ml-2 inline-flex items-center px-3 py-1.5 rounded-full text-xs font-semibold bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors">
              Change decision
            </button>
          )}
        </div>

        {/* Co-Borrower Status Indicator. When gated (dealer hasn't submitted
            Step 3 yet), the API only returns the gated stub — render a
            simpler awaiting-submission line. */}
        {data.coBorrower && (
          <div className="flex items-center gap-2 mb-4 px-3 py-2 rounded-xl bg-blue-50 border border-blue-200 text-sm">
            <svg className="w-4 h-4 text-blue-600 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z" />
            </svg>
            <span className="text-blue-800 font-medium">
              {data.coBorrower.gated
                ? "Co-Borrower: awaiting dealer submission"
                : (() => {
                    const cb = data.coBorrower as CoBorrowerData;
                    const status = cb.kycStatus;
                    return (
                      <>
                        Co-Borrower: {cb.fullName || "Pending submission"}
                        {status === "not_started" || status === "draft"
                          ? " — awaiting dealer submission"
                          : status === "completed"
                            ? " — submitted for review"
                            : ` — ${(status || "pending").replace(/_/g, " ")}`}
                      </>
                    );
                  })()}
            </span>
          </div>
        )}

        {!readOnly && (!isFinalDecided || reopenDecision) ? (
          <div className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {/* Approve */}
              <label className={`relative flex items-start gap-3 p-4 rounded-2xl border-2 cursor-pointer transition-all ${
                decision === "approved"
                  ? "border-emerald-500 bg-gradient-to-br from-emerald-50 to-white shadow-md shadow-emerald-500/10 scale-[1.02]"
                  : "border-gray-200 hover:border-emerald-300 hover:bg-emerald-50/30"
              }`}>
                <input type="radio" name="decision" value="approved"
                  checked={decision === "approved"}
                  onChange={() => setDecision("approved")}
                  className="sr-only" />
                <div className={`flex-shrink-0 w-10 h-10 rounded-xl flex items-center justify-center transition-colors ${
                  decision === "approved" ? "bg-emerald-500 text-white" : "bg-emerald-100 text-emerald-600"
                }`}>
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" /></svg>
                </div>
                <div className="min-w-0 flex-1">
                  <p className="font-bold text-gray-900">Approve Lead</p>
                  <p className="text-[11px] text-gray-500 mt-0.5 leading-snug">
                    {data.coBorrower || data.supportingDocs.length > 0
                      ? "Step 3 cleared — Step 4 unlocks"
                      : "KYC verified, coupon consumed"}
                  </p>
                </div>
                {decision === "approved" && (
                  <div className="absolute top-2 right-2 w-5 h-5 rounded-full bg-emerald-500 flex items-center justify-center">
                    <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>
                  </div>
                )}
              </label>

              {/* Reject */}
              <label className={`relative flex items-start gap-3 p-4 rounded-2xl border-2 cursor-pointer transition-all ${
                decision === "rejected"
                  ? "border-red-500 bg-gradient-to-br from-red-50 to-white shadow-md shadow-red-500/10 scale-[1.02]"
                  : "border-gray-200 hover:border-red-300 hover:bg-red-50/30"
              }`}>
                <input type="radio" name="decision" value="rejected"
                  checked={decision === "rejected"}
                  onChange={() => setDecision("rejected")}
                  className="sr-only" />
                <div className={`flex-shrink-0 w-10 h-10 rounded-xl flex items-center justify-center transition-colors ${
                  decision === "rejected" ? "bg-red-500 text-white" : "bg-red-100 text-red-600"
                }`}>
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" /></svg>
                </div>
                <div className="min-w-0 flex-1">
                  <p className="font-bold text-gray-900">Reject Lead</p>
                  <p className="text-[11px] text-gray-500 mt-0.5 leading-snug">Lead closed permanently</p>
                </div>
                {decision === "rejected" && (
                  <div className="absolute top-2 right-2 w-5 h-5 rounded-full bg-red-500 flex items-center justify-center">
                    <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>
                  </div>
                )}
              </label>

            </div>

            {decision === "rejected" && (
              <div className="bg-red-50/50 border border-red-100 rounded-xl p-4">
                <label className="flex items-center gap-1.5 text-[11px] font-bold text-red-700 uppercase tracking-wider mb-2">
                  <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" /></svg>
                  Rejection Reason (optional)
                </label>
                <textarea value={rejectionReason} onChange={(e) => setRejectionReason(e.target.value)} rows={2}
                  placeholder="Why is this being rejected? (optional)"
                  className="w-full text-sm border border-red-200 bg-white rounded-lg px-3 py-2 focus:ring-2 focus:ring-red-500 focus:border-red-500 outline-none transition" />
              </div>
            )}

            <div>
              <label className="flex items-center gap-1.5 text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-2">
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
                Notes (optional)
              </label>
              <textarea value={decisionNotes} onChange={(e) => setDecisionNotes(e.target.value)} rows={2}
                placeholder="Additional notes…"
                className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2 focus:ring-2 focus:ring-teal-500 focus:border-teal-500 outline-none transition" />
            </div>

            <div className="flex flex-wrap gap-3 items-center">
              {(() => {
                const blockers =
                  decision === "approved"
                    ? approveBlockers
                    : decision === "rejected"
                      ? rejectBlockers
                      : [];
                const blocked = blockers.length > 0;
                const tooltip = blocked
                  ? `Resolve these first:\n• ${blockers.join("\n• ")}`
                  : "";
                return (
              <button onClick={handleFinalDecision} disabled={!decision || decisionLoading || blocked}
                title={tooltip}
                className={`inline-flex items-center gap-2 px-8 py-3 rounded-xl text-sm font-bold text-white shadow-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed disabled:shadow-none ${
                  decision === "approved"
                    ? "bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-600 hover:to-emerald-700 shadow-emerald-500/30"
                    : decision === "rejected"
                      ? "bg-gradient-to-r from-red-500 to-red-600 hover:from-red-600 hover:to-red-700 shadow-red-500/30"
                      : "bg-gray-300 !text-gray-500 !shadow-none"
                }`}>
                {decisionLoading ? (
                  <>
                    <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
                    Submitting…
                  </>
                ) : (
                  <>
                    Submit Decision
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M14 5l7 7m0 0l-7 7m7-7H3" /></svg>
                  </>
                )}
              </button>
                );
              })()}
              {/* Inline blocker hint shown right under the button so it's
                  noticeable without hovering for the tooltip. Mirrors what the
                  server would return; vanishes once the admin resolves them. */}
              {decision === "approved" && approveBlockers.length > 0 && (
                <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 whitespace-pre-line w-full">
                  Resolve before approving:{"\n• "}{approveBlockers.join("\n• ")}
                </p>
              )}
              {decision === "rejected" && rejectBlockers.length > 0 && (
                <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 whitespace-pre-line w-full">
                  Resolve before rejecting:{"\n• "}{rejectBlockers.join("\n• ")}
                </p>
              )}
              <Link href={queueHref}
                className="inline-flex items-center gap-1.5 px-5 py-3 rounded-xl text-sm font-semibold bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" /></svg>
                Back to Queue
              </Link>
            </div>

            {decisionResult && (
              <div className={`flex items-start gap-2 rounded-xl p-3 text-sm border ${
                decisionResult.success
                  ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                  : "bg-red-50 text-red-800 border-red-200"
              }`}>
                <svg className="w-4 h-4 mt-0.5 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                  {decisionResult.success
                    ? <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                    : <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                  }
                </svg>
                <span className="font-medium whitespace-pre-line">{decisionResult.message}</span>
              </div>
            )}
          </div>
        ) : (
          <div className="flex gap-3">
            <Link href={queueHref}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-xl text-sm font-bold bg-gradient-to-r from-teal-500 to-emerald-500 hover:from-teal-600 hover:to-emerald-600 text-white shadow-lg shadow-teal-500/30 transition-all">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" /></svg>
              Back to Queue
            </Link>
          </div>
        )}
      </div>

      {/* Request Co-Borrower Modal */}
      <RequestCoBorrowerModal
        open={showCoBorrowerModal}
        onClose={() => setShowCoBorrowerModal(false)}
        leadId={leadId}
        onSuccess={() => {
          setShowCoBorrowerModal(false);
          setRequestToast({
            kind: "success",
            title: "Co-borrower KYC request sent",
            detail: "The dealer will see this on their portal.",
          });
          fetchData();
        }}
      />

      {/* Global Request Additional Documents modal — opened by the single
          fixed "Request Docs" button. lockScope omitted so the dialog renders
          its Primary / Co-Borrower radio. sourceCardLabel omitted so the
          "From: …" subtitle is not shown. */}
      <RequestMoreDocsModal
        open={showGlobalDocsModal}
        onClose={() => setShowGlobalDocsModal(false)}
        leadId={leadId}
        defaultDocFor="primary"
        onSuccess={() => {
          setShowGlobalDocsModal(false);
          setRequestToast({
            kind: "success",
            title: "Document request sent",
            detail: "The dealer will see this on their portal.",
          });
          fetchData();
        }}
      />

      {/* Floating toast for admin requests sent to the dealer. */}
      {requestToast && (
        <div className="fixed bottom-6 right-6 z-50 max-w-sm">
          <div className={`rounded-xl shadow-lg ring-1 px-4 py-3 ${
            requestToast.kind === "success"
              ? "bg-emerald-50 ring-emerald-200 text-emerald-800"
              : "bg-red-50 ring-red-200 text-red-800"
          }`}>
            <div className="flex items-start gap-2">
              <svg className="w-5 h-5 mt-0.5 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                {requestToast.kind === "success"
                  ? <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                  : <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                }
              </svg>
              <div className="flex-1">
                <p className="font-semibold text-sm">{requestToast.title}</p>
                {requestToast.detail && (
                  <p className="text-xs opacity-90 mt-0.5">{requestToast.detail}</p>
                )}
              </div>
              <button onClick={() => setRequestToast(null)} className="text-current opacity-60 hover:opacity-100 ml-2">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
