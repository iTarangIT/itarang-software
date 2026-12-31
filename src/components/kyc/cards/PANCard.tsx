"use client";

import { useEffect, useState } from "react";
import { panLinkAllowed, panLinkOf, panStamp } from "@/lib/kyc/pan-link-rules";
import { verdictSentence } from "./verdictLabel";
import AutoAcceptTimeline from "./AutoAcceptTimeline";
import OcrAutofillButton from "./OcrAutofillButton";
import { oldNumberCheckHidden, panLinkText, panShareHref, type PanLink } from "./panLink";

interface PANCardProps {
  leadId: string;
  leadName: string;
  panNumber?: string;
  dob?: string;
  ocrData?: Record<string, unknown> | null;
  applicant?: "primary" | "co_borrower";
  // Lead-scoped KYC API base. Defaults to the admin route so the admin flow is
  // unchanged; the NBFC Acquire panel passes its own mirror base.
  kycBase?: string;
  existingVerification?: {
    id: string;
    status: string;
    adminAction?: string | null;
    // E-246 — 'system' when the SLA sweep accepted this without a provider call.
    adminActionSource?: string | null;
    adminActionNotes?: string | null;
    matchScore?: string | null;
    apiResponse?: Record<string, unknown> | null;
    /** Holds the PAN's own DigiLocker link. */
    apiRequest?: Record<string, unknown> | null;
  } | null;
  // E-247 — the case-level auto-approval clock, rendered as one row under the
  // card header. Omitted by callers that have no queue row (the NBFC mirror),
  // in which case nothing renders.
  autoAccept?: {
    dueAt: string | null;
    startAt: string | null;
    now: number;
    automationEnabled: boolean;
  } | null;
  onActionComplete?: () => void;
  /** Where the PAN stands on this person's DigiLocker link. */
  link?: PanLink;
  phone?: string | null;
}

interface CrossMatchField {
  field: string;
  leadValue: string | null;
  panValue: string | null;
  aadhaarValue: string | null;
  // backward compat
  apiValue?: string | null;
  matchScore: number | null;
  pass: boolean;
}

type CardStatus = "pending" | "loading" | "success" | "failed";

export default function PANCard({
  leadId,
  leadName,
  panNumber,
  dob,
  ocrData,
  applicant = "primary",
  kycBase,
  existingVerification,
  onActionComplete,
  autoAccept,
  link,
  phone,
}: PANCardProps) {
  const base = kycBase ?? `/api/admin/kyc/${leadId}`;
  const apiBase = applicant === "co_borrower" ? `${base}/coborrower` : base;
  const [pan, setPan] = useState(panNumber || "");
  const [status, setStatus] = useState<CardStatus>(() => {
    if (existingVerification?.adminAction === "accepted") return "success";
    if (existingVerification?.adminAction === "rejected") return "failed";
    if (existingVerification?.status === "success") return "success";
    if (existingVerification?.status === "failed") return "failed";
    return "pending";
  });
  const [crossMatchFields, setCrossMatchFields] = useState<CrossMatchField[]>(
    () => {
      const resp = existingVerification?.apiResponse;
      const d = resp?.data as Record<string, unknown> | undefined;
      const fields = d?.crossMatchFields as CrossMatchField[] | undefined;
      return fields || [];
    },
  );
  const [verificationId, setVerificationId] = useState(existingVerification?.id || "");
  const [error, setError] = useState("");
  const [message, setMessage] = useState(() => {
    const resp = existingVerification?.apiResponse;
    return (resp?.message as string) || "";
  });
  const [adminNotes, setAdminNotes] = useState("");
  const [actionLoading, setActionLoading] = useState("");
  const [actionResult, setActionResult] = useState<{ success: boolean; message: string } | null>(null);

  const [ranHere, setRanHere] = useState(false);
  const [byNumber, setByNumber] = useState(false);
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState(false);
  const who = applicant === "co_borrower" ? "co-borrower" : "customer";
  // An old check by number that failed says nothing while the PAN comes through DigiLocker.
  // The PAN's details are not in yet, even if the check was accepted or rejected without them.
  const wanted = panLinkAllowed(existingVerification) && !(ranHere && status === "success");
  const hideOld = (status === "failed" || wanted) && status !== "loading" && !ranHere && oldNumberCheckHidden(link, crossMatchFields);
  const shown: CardStatus = hideOld ? "pending" : status;
  const numberOpen = !link || byNumber;

  const own = panLinkOf(existingVerification?.apiRequest);
  const canSend = !!link && !["reading", "from_digilocker"].includes(link) && wanted;

  const handleSendLink = async () => {
    setSending(true);
    setError("");
    try {
      const res = await fetch(`${apiBase}/pan/digilocker`, { method: "POST" });
      const data = await res.json();
      if (data.success) onActionComplete?.();
      else setError(data.error?.message || "The link could not be sent.");
    } catch {
      setError("Network error. Please try again.");
    }
    setSending(false);
  };

  // While the customer has the PAN link, ask now and then whether the PAN has come.
  const stamp = panStamp(existingVerification?.status, existingVerification?.apiRequest);
  useEffect(() => {
    if (link !== "own_waiting") return;
    const t = setInterval(async () => {
      try {
        const res = await fetch(`${apiBase}/pan/digilocker`);
        const data = res.ok ? await res.json() : null;
        if (data?.data?.stamp && data.data.stamp !== stamp) onActionComplete?.();
      } catch {
        // The next round asks again.
      }
    }, 10_000);
    return () => clearInterval(t);
  }, [link, stamp, apiBase, onActionComplete]);

  const handleVerify = async () => {
    if (!pan.trim()) {
      setError("PAN number is required");
      return;
    }
    setRanHere(true);
    setStatus("loading");
    setError("");
    setMessage("");
    setCrossMatchFields([]);

    // https://in.staging.decentro.tech/kyc/public_registry/validate
    // PAN_DETAILED_COMPLETE

    try {
      const res = await fetch(`${apiBase}/pan/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pan_number: pan.trim().toUpperCase(), dob }),
      });
      const data = await res.json();

      if (data.data?.crossMatchFields) {
        setCrossMatchFields(data.data.crossMatchFields);
      }
      if (data.data?.verificationId) setVerificationId(data.data.verificationId);
      setMessage(data.message || "");
      setStatus(data.success ? "success" : "failed");
      if (!data.success)
        setError(data.message || data.error || "PAN verification failed");
    } catch {
      setStatus("failed");
      setError("Network error. Please try again.");
    }
  };

  const handleAdminAction = async (action: "accept" | "reject") => {
    if (action === "reject" && !adminNotes.trim()) {
      setError("Please add rejection reason");
      return;
    }
    setActionLoading(action);
    setError("");
    setActionResult(null);
    try {
      const vid = verificationId || existingVerification?.id;
      const res = vid
        ? await fetch(`${base}/verification/${vid}/action`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action, notes: adminNotes, rejection_reason: action === "reject" ? adminNotes : undefined }),
          })
        : await fetch(`${base}/verification/manual`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action, verification_type: "pan", applicant, notes: adminNotes, rejection_reason: action === "reject" ? adminNotes : undefined }),
          });
      const data = await res.json();
      if (data.success) {
        if (action === "accept") {
          setStatus("success");
          setActionResult({ success: true, message: "PAN verification accepted successfully" });
        } else if (action === "reject") {
          setStatus("failed");
          setActionResult({ success: true, message: "PAN verification rejected" });
        }
        onActionComplete?.();
      } else {
        setError(data.error?.message || "Action failed");
      }
    } catch {
      setError("Network error");
    } finally {
      setActionLoading("");
    }
  };

  const getMatchBadge = (score: number | null, pass: boolean) => {
    if (score === null)
      return <span className="text-gray-400 text-xs">N/A</span>;
    if (score >= 80 && pass) {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-green-700">
          <span className="w-1.5 h-1.5 rounded-full bg-green-500" />
          {score}% Strong Match
        </span>
      );
    }
    if (pass) {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-yellow-700">
          <span className="w-1.5 h-1.5 rounded-full bg-yellow-500" />
          {score}% Weak Match
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700">
        <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
        {score}% Mismatch
      </span>
    );
  };

  const statusConfig: Record<CardStatus, { bg: string; label: string }> = {
    pending: { bg: "bg-gray-100 text-gray-600", label: "Pending" },
    loading: { bg: "bg-blue-100 text-blue-700", label: "Verifying..." },
    success: { bg: "bg-green-100 text-green-700", label: "Verified" },
    failed: { bg: "bg-red-100 text-red-700", label: "Failed" },
  };

  return (
    <div className="border border-gray-200 rounded-xl bg-white shadow-sm overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 bg-gradient-to-r from-teal-50 to-white">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-teal-600 flex items-center justify-center text-white font-bold text-sm">
            P
          </div>
          <div>
            <h3 className="text-base font-semibold text-gray-900">
              PAN Verification
            </h3>
            <p className="text-xs text-gray-500">
              {link ? (link === "from_digilocker" ? "via DigiLocker" : link === "waiting" ? "via DigiLocker, on the same link as Aadhaar" : "via DigiLocker") : "via Decentro Public Registry"}
            </p>
          </div>
        </div>
        {(() => {
          // Admin's accept/reject decision overrides the verification result
          // for the badge — admins want the badge to mirror their action
          // ("Accepted"/"Rejected") not the underlying API state.
          const adminBadge =
            existingVerification?.adminAction === "accepted"
              ? { bg: "bg-green-100 text-green-700", label: "Accepted" }
              : existingVerification?.adminAction === "rejected"
                ? { bg: "bg-red-100 text-red-700", label: "Rejected" }
                : null;
          const linkBadge =
            shown !== "pending"
              ? null
              : link === "waiting" || link === "own_waiting"
                ? { bg: "bg-amber-100 text-amber-700", label: "Awaiting Consent" }
                : link === "reading"
                  ? statusConfig.loading
                  : null;
          const badge = adminBadge ?? linkBadge ?? statusConfig[shown];
          return (
            <span
              className={`px-3 py-1 rounded-full text-xs font-semibold ${badge.bg}`}
            >
              {badge.label}
            </span>
          );
        })()}
      </div>

      {/* E-247 — case SLA countdown. Deliberately a single ~22px row: five of
          these are on screen at once and the fields below are the real work. */}
      <AutoAcceptTimeline
        dueAt={autoAccept?.dueAt}
        startAt={autoAccept?.startAt}
        now={autoAccept?.now ?? 0}
        settled={Boolean(existingVerification?.adminAction)}
        automationEnabled={autoAccept?.automationEnabled}
      />

      <div className="p-5 space-y-5">
        {link && link !== "from_digilocker" && wanted && (
          <div
            className={`rounded-lg border p-3 text-sm ${
              link === "waiting" || link === "own_waiting" || link === "reading"
                ? "border-blue-200 bg-blue-50 text-blue-800"
                : "border-amber-200 bg-amber-50 text-amber-800"
            }`}
          >
            {panLinkText(link, who)}
            {own?.problem && <p className="mt-2 font-medium text-amber-800">Last try: {own.problem}</p>}
            {link === "own_waiting" && own?.sms && own.sms !== "delivered" && (
              <p className="mt-2 font-medium text-amber-800">The SMS did not go out. Share the link on WhatsApp.</p>
            )}
            {link === "own_waiting" && own && (
              <div className="mt-3 flex flex-wrap gap-2">
                <a
                  href={panShareHref(phone, leadName, own.url)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-lg bg-[#25D366] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
                >
                  Share on WhatsApp
                </a>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(own.url).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    }, () => setError("Could not copy the link."));
                  }}
                  className="rounded-lg bg-white px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-100"
                >
                  {copied ? "Copied" : "Copy link"}
                </button>
              </div>
            )}
          </div>
        )}

        {canSend && (
          <div>
            <button
              onClick={() => void handleSendLink()}
              disabled={sending || status === "loading"}
              className={`w-full py-2.5 rounded-lg text-sm font-medium disabled:opacity-50 transition-colors ${
                link === "own_waiting" ? "border border-gray-300 bg-white hover:bg-gray-50 text-gray-700" : "bg-teal-600 hover:bg-teal-700 text-white"
              }`}
            >
              {sending ? "Sending..." : link === "own_waiting" ? "Send a new PAN link" : "Verify PAN through DigiLocker"}
            </button>
            <p className="mt-1.5 text-xs text-gray-500">
              Sends the {who} a link by SMS for the PAN only, valid 24 hours. The Aadhaar link is not changed.
              {existingVerification?.adminAction && " The decision on this PAN stays until you change it."}
            </p>
          </div>
        )}

        {!numberOpen && status !== "loading" && (
          <button type="button" onClick={() => setByNumber(true)} className="text-sm font-medium text-gray-600 underline hover:text-gray-900">
            Check by PAN number instead
          </button>
        )}

        {/* Input: PAN Number Only */}
        {numberOpen && <div className="bg-gray-50 rounded-lg p-4">
          <div className="flex items-center justify-between mb-3">
            <p className="text-xs text-gray-500 uppercase font-semibold tracking-wide">
              Input Data
            </p>
            <OcrAutofillButton
              leadId={leadId}
              ocrUrl={`${base}/ocr`}
              docType="pan_card"
              cachedOcrData={ocrData}
              disabled={status === "loading"}
              applicant={applicant}
              onOcrResult={(data) => {
                const searchTargets = [data];
                for (const k of ["kycResult", "extractedData", "result", "ocrResult"]) {
                  if (data[k] && typeof data[k] === "object") searchTargets.push(data[k] as Record<string, unknown>);
                }
                for (const t of searchTargets) {
                  for (const f of ["pan_number", "panNumber", "id_number", "idNumber", "pan", "panNo"]) {
                    const v = t[f];
                    if (typeof v === "string" && v.trim()) { setPan(v.trim().toUpperCase()); return; }
                  }
                }
              }}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-gray-500">PAN Number</label>
              <input
                type="text"
                value={pan}
                onChange={(e) => setPan(e.target.value.toUpperCase())}
                placeholder="e.g. ABCDE1234F"
                maxLength={10}
                disabled={status === "loading"}
                className="w-full mt-1 border border-gray-200 rounded-lg px-3 py-2 text-sm uppercase font-mono tracking-wider focus:ring-2 focus:ring-teal-500 focus:border-teal-500 disabled:bg-gray-100"
              />
            </div>
            <div>
              <label className="text-xs text-gray-500">Lead Name (auto)</label>
              <input
                type="text"
                value={leadName}
                disabled
                className="w-full mt-1 border border-gray-200 rounded-lg px-3 py-2 text-sm bg-gray-100 text-gray-500"
              />
            </div>
          </div>
        </div>}

        {/* Run Button — always visible so admin can re-run after a verify/accept/reject */}
        {numberOpen && <button
          onClick={handleVerify}
          disabled={!pan.trim() || status === "loading"}
          className={`w-full py-2.5 rounded-lg text-sm font-medium disabled:opacity-50 transition-colors ${
            link ? "border border-gray-300 bg-white hover:bg-gray-50 text-gray-700" : "bg-teal-600 hover:bg-teal-700 text-white"
          }`}
        >
          {link ? "Check this PAN number" : status === "success" ? "Re-run PAN Verification" : "Run PAN Verification"}
        </button>}


        {/* Loading */}
        {status === "loading" && (
          <div className="flex items-center justify-center py-8">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-teal-600" />
            <span className="ml-3 text-sm text-gray-600">Verifying PAN...</span>
          </div>
        )}

        {/* Cross-Match Table (BRD: Field Name | As per Lead | PAN Card | Aadhaar | Match Result) */}
        {!hideOld && crossMatchFields.length > 0 && (
          <div>
            <p className="text-xs text-gray-500 uppercase font-semibold tracking-wide mb-3">
              Verification Match Results
            </p>
            <div className="overflow-x-auto rounded-lg border border-gray-200">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-200">
                    <th className="text-left px-3 py-2.5 text-xs font-semibold text-gray-500 uppercase">
                      Field Name
                    </th>
                    <th className="text-left px-3 py-2.5 text-xs font-semibold text-gray-500 uppercase">
                      As per Lead
                    </th>
                    <th className="text-left px-3 py-2.5 text-xs font-semibold text-gray-500 uppercase">
                      PAN Card
                    </th>
                    <th className="text-left px-3 py-2.5 text-xs font-semibold text-gray-500 uppercase">
                      Aadhaar
                    </th>
                    <th className="text-left px-3 py-2.5 text-xs font-semibold text-gray-500 uppercase">
                      Match Result
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {crossMatchFields.map((f) => (
                    <tr
                      key={f.field}
                      className={`hover:bg-gray-50/50 ${!f.pass && f.matchScore !== null ? "bg-red-50/30" : ""}`}
                    >
                      <td className="px-3 py-2.5 font-semibold text-gray-800">
                        {f.field}
                      </td>
                      <td
                        className="px-3 py-2.5 text-gray-600 max-w-[140px] truncate"
                        title={f.leadValue || undefined}
                      >
                        {f.leadValue || (
                          <span className="text-gray-300">—</span>
                        )}
                      </td>
                      <td
                        className="px-3 py-2.5 text-gray-600 max-w-[140px] truncate font-mono text-xs"
                        title={(f.panValue ?? f.apiValue) || undefined}
                      >
                        {(f.panValue ?? f.apiValue) || (
                          <span className="text-gray-300 italic text-[10px]">
                            Not in response
                          </span>
                        )}
                      </td>
                      <td
                        className="px-3 py-2.5 text-gray-600 max-w-[140px] truncate font-mono text-xs"
                        title={f.aadhaarValue || undefined}
                      >
                        {f.aadhaarValue || (
                          <span className="text-gray-300">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        {getMatchBadge(f.matchScore, f.pass)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Result Message */}
        {message && !hideOld && status !== "pending" && status !== "loading" && (
          <div
            className={`rounded-lg p-3 text-sm ${
              status === "success" && (!existingVerification?.adminAction || message.startsWith("PAN verified"))
                ? "bg-green-50 text-green-700 border border-green-200"
                : "bg-red-50 text-red-700 border border-red-200"
            }`}
          >
            {message}
          </div>
        )}

        {/* Retry */}
        {status === "failed" && !hideOld && crossMatchFields.length === 0 && (
          <button
            onClick={() => {
              setStatus("pending");
              setError("");
            }}
            className="w-full bg-gray-100 hover:bg-gray-200 text-gray-700 py-2 rounded-lg text-sm font-medium transition-colors"
          >
            Retry
          </button>
        )}

        {/* Admin Actions — Always visible */}
        {status !== "loading" && (
          <div className="space-y-3 pt-4 border-t border-gray-200">
            {(existingVerification?.adminAction || actionResult) && (
              <div className={`rounded-lg p-3 text-sm font-medium flex items-center gap-2 ${
                (existingVerification?.adminAction === "accepted" || actionResult?.success)
                  ? "bg-green-50 border border-green-200 text-green-700"
                  : "bg-red-50 border border-red-200 text-red-700"
              }`}>
                <svg className="w-4 h-4 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                  {(existingVerification?.adminAction === "accepted" || (actionResult?.success && actionResult.message.includes("accepted")))
                    ? <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                    : <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                  }
                </svg>
                {actionResult?.message || verdictSentence("PAN verification", existingVerification?.adminAction, existingVerification?.adminActionSource)}
              </div>
            )}
            <div>
              <label className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                Admin Notes
              </label>
              <textarea
                value={adminNotes}
                onChange={(e) => setAdminNotes(e.target.value)}
                rows={2}
                placeholder="PAN verification remarks..."
                className="w-full mt-1.5 text-sm border border-gray-200 rounded-lg px-3 py-2 focus:ring-2 focus:ring-teal-500 focus:border-teal-500 resize-none"
              />
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => handleAdminAction("accept")}
                disabled={!!actionLoading}
                className="flex-1 bg-green-600 hover:bg-green-700 text-white py-2.5 rounded-lg text-sm font-semibold disabled:opacity-50 transition-colors shadow-sm"
              >
                {actionLoading === "accept" ? "Accepting..." : "Accept"}
              </button>
              <button
                onClick={() => handleAdminAction("reject")}
                disabled={!!actionLoading}
                className="flex-1 bg-red-600 hover:bg-red-700 text-white py-2.5 rounded-lg text-sm font-semibold disabled:opacity-50 transition-colors shadow-sm"
              >
                {actionLoading === "reject" ? "Rejecting..." : "Reject"}
              </button>
            </div>
          </div>
        )}

        {error && (!message || hideOld) && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-red-700 text-sm">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
