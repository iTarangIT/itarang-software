"use client";

import { useEffect, useRef, useState } from "react";

import { REFERENCE_ASK, REFERENCE_LABEL, acceptsTypedAnswer, otherDetailLabel } from "@/lib/kyc/typed-answer";

// BRD §2.9.3 "Request Additional Documents Form" — opened from any primary
// KYC verification card's [Request More Docs] button, or from the supporting-
// docs panel's per-card [Request Docs] action.
//
// The form lets admin queue one-or-more document requests in a single action.
// Each row carries its own doc label + reason (visible to the dealer). On
// submit we POST the full list to the step3/request-docs route which creates
// one otherDocumentRequests row per item and flips the lead into a Step 3
// waiting state.

export type DocItem = {
  doc_label: string;
  is_required: boolean;
  reason: string;
};

const PRESET_DOC_LABELS = [
  "Aadhaar Front",
  "Aadhaar Back",
  "PAN Card",
  "Passport Size Photo",
  "Bank Statement (3 months)",
  "Address Proof",
  "Cancelled Cheque",
  "RC Copy",
  "Salary Slips (3 months)",
  "ITR",
  "Business Proof",
];
const OTHER_DOCUMENT = "Other (custom)";
const OTHER_DETAIL = "Other detail (typed)";

/** A row of the form. `pick` is the list choice; for the two "Other" ones the name is typed. */
type FormItem = DocItem & { pick: string };
const EMPTY_ITEM: FormItem = { pick: "", doc_label: "", is_required: true, reason: "" };
const isNamed = (pick: string) => pick === OTHER_DOCUMENT || pick === OTHER_DETAIL;
const isTyped = (i: FormItem) => i.pick === OTHER_DETAIL || acceptsTypedAnswer(i);

interface RequestMoreDocsModalProps {
  open: boolean;
  onClose: () => void;
  leadId: string;
  sourceVerificationId?: string | null;
  sourceCardLabel?: string; // e.g. "PAN Verification"
  defaultDocFor?: "primary" | "co_borrower";
  // When true, hide the Primary/Co-Borrower radio toggle and lock the
  // request scope to defaultDocFor. Use from card-triggered invocations
  // where the scope is implied by which card was clicked.
  lockScope?: boolean;
  onSuccess?: () => void;
  // When provided, the modal calls this instead of POSTing to the admin
  // step3/request-docs route — used by the NBFC Acquire panel to route the
  // structured request to the admin via its own doc-requests endpoint. Return
  // { success:false, error } to surface an error and keep the modal open.
  submitItems?: (payload: {
    items: DocItem[];
    doc_for: "primary" | "co_borrower";
  }) => Promise<{ success: boolean; error?: string }>;
  // Optional overrides for the non-admin (NBFC) context.
  title?: string;
  noteText?: string;
  submitLabel?: string;
}

export default function RequestMoreDocsModal({
  open,
  onClose,
  leadId,
  sourceVerificationId,
  sourceCardLabel,
  defaultDocFor = "primary",
  lockScope = false,
  onSuccess,
  submitItems,
  title,
  noteText,
  submitLabel,
}: RequestMoreDocsModalProps) {
  const [docFor, setDocFor] = useState<"primary" | "co_borrower">(
    defaultDocFor,
  );
  const [items, setItems] = useState<FormItem[]>([EMPTY_ITEM]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  // Per-field validation errors keyed by item index. Set on submit attempt and
  // cleared per-field as the user types — gives immediate feedback instead of
  // burying the message in the bottom red banner that admins were missing.
  const [fieldErrors, setFieldErrors] = useState<
    Record<number, { doc_label?: string; reason?: string }>
  >({});
  const labelRefs = useRef<(HTMLSelectElement | null)[]>([]);
  const reasonRefs = useRef<(HTMLTextAreaElement | null)[]>([]);

  useEffect(() => {
    if (open) {
      setDocFor(defaultDocFor);
      setItems([EMPTY_ITEM]);
      setError("");
      setFieldErrors({});
    }
  }, [open, defaultDocFor]);

  // Disable Send Request when nothing is fillable yet — admin gets a tooltip
  // instead of clicking a dead button.
  const canSubmit =
    items.some((i) => i.doc_label.trim()) &&
    items.every(
      (i) => !i.doc_label.trim() || i.reason.trim().length > 0,
    );

  if (!open) return null;

  const updateItem = (index: number, patch: Partial<FormItem>) => {
    setItems((prev) =>
      prev.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );
    // Clear matching per-field error as soon as the user types into that field.
    setFieldErrors((prev) => {
      const next = { ...prev };
      const cur = next[index] || {};
      const updated: { doc_label?: string; reason?: string } = { ...cur };
      if ("doc_label" in patch && (patch.doc_label || "").trim()) delete updated.doc_label;
      if ("reason" in patch && (patch.reason || "").trim()) delete updated.reason;
      if (Object.keys(updated).length === 0) delete next[index];
      else next[index] = updated;
      return next;
    });
  };

  const addItem = () => {
    setItems((prev) => [...prev, EMPTY_ITEM]);
  };

  const removeItem = (index: number) => {
    setItems((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSubmit = async () => {
    // Validate every item the admin started filling out — set per-field errors
    // and surface inline so the user can see exactly which fields blocked the
    // submission. Also auto-scroll to the first invalid field.
    const newFieldErrors: Record<number, { doc_label?: string; reason?: string }> = {};
    let firstInvalidIndex: number | null = null;
    let firstInvalidField: "label" | "reason" | null = null;

    items.forEach((item, idx) => {
      const label = item.doc_label.trim();
      const reason = item.reason.trim();
      if (!label) {
        newFieldErrors[idx] = { ...newFieldErrors[idx], doc_label: "Choose a document or detail, and name it if it is an \"Other\" one" };
        if (firstInvalidIndex === null) {
          firstInvalidIndex = idx;
          firstInvalidField = "label";
        }
      }
      if (label && !reason) {
        newFieldErrors[idx] = { ...newFieldErrors[idx], reason: "Reason is required — the dealer will see this" };
        if (firstInvalidIndex === null) {
          firstInvalidIndex = idx;
          firstInvalidField = "reason";
        }
      }
    });

    const hasAnyLabel = items.some((i) => i.doc_label.trim());
    if (!hasAnyLabel) {
      setError("Add at least one document to request.");
      setFieldErrors(newFieldErrors);
      const ref = labelRefs.current[0];
      ref?.scrollIntoView({ behavior: "smooth", block: "center" });
      ref?.focus();
      return;
    }
    if (Object.keys(newFieldErrors).length > 0) {
      setError("Some fields need attention — see highlighted rows below.");
      setFieldErrors(newFieldErrors);
      if (firstInvalidIndex !== null) {
        const ref =
          firstInvalidField === "reason"
            ? reasonRefs.current[firstInvalidIndex]
            : labelRefs.current[firstInvalidIndex];
        ref?.scrollIntoView({ behavior: "smooth", block: "center" });
        ref?.focus();
      }
      return;
    }

    const cleaned = items
      .map((i) => ({
        doc_label: i.pick === OTHER_DETAIL ? otherDetailLabel(i.doc_label) : i.doc_label.trim(),
        is_required: i.is_required,
        reason: i.reason.trim(),
      }))
      .filter((i) => i.doc_label.length > 0);

    setFieldErrors({});
    setSubmitting(true);
    setError("");
    try {
      // NBFC context: hand the structured request to the caller (routes to the
      // admin via the NBFC doc-requests endpoint) instead of the admin route.
      if (submitItems) {
        const out = await submitItems({ items: cleaned, doc_for: docFor });
        if (!out.success) {
          setError(out.error ?? "Request failed");
          setSubmitting(false);
          return;
        }
        onSuccess?.();
        onClose();
        return;
      }

      const res = await fetch(
        `/api/admin/kyc/${leadId}/step3/request-docs`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: cleaned,
            doc_for: docFor,
            source_verification_id: sourceVerificationId ?? undefined,
          }),
        },
      );
      const data = await res.json();
      if (!data.success) {
        setError(data.error?.message ?? "Request failed");
        setSubmitting(false);
        return;
      }
      onSuccess?.();
      onClose();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col">
        <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">
              {title ?? "Request Additional Documents"}
            </h2>
            {sourceCardLabel && (
              <p className="text-xs text-gray-500 mt-0.5">
                From: {sourceCardLabel}
              </p>
            )}
          </div>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 text-2xl leading-none"
            aria-label="Close"
          >
            ×
          </button>
        </div>

        <div className="px-6 py-5 space-y-5 overflow-y-auto">
          <div>
            <label className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
              Request For
            </label>
            {lockScope ? (
              <div className="mt-2 text-sm text-gray-700">
                Requesting documents from:{" "}
                <span className="font-semibold">
                  {docFor === "co_borrower" ? "Co-Borrower" : "Primary Applicant"}
                </span>
              </div>
            ) : (
              <div className="flex gap-4 mt-2">
                <label className="flex items-center gap-2 text-sm text-gray-700">
                  <input
                    type="radio"
                    checked={docFor === "primary"}
                    onChange={() => setDocFor("primary")}
                  />
                  Primary Applicant
                </label>
                <label className="flex items-center gap-2 text-sm text-gray-700">
                  <input
                    type="radio"
                    checked={docFor === "co_borrower"}
                    onChange={() => setDocFor("co_borrower")}
                  />
                  Co-Borrower
                </label>
              </div>
            )}
          </div>

          <div className="space-y-4">
            {items.map((item, i) => (
              <div
                key={i}
                className="border border-gray-200 rounded-lg p-4 bg-gray-50/50"
              >
                <div className="flex items-start justify-between mb-3">
                  <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                    Document #{i + 1}
                  </span>
                  {items.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeItem(i)}
                      className="text-xs text-red-600 hover:text-red-700 font-medium"
                    >
                      Remove
                    </button>
                  )}
                </div>

                <div className="space-y-3">
                  <div>
                    <label className="text-xs text-gray-500">
                      Document Label <span className="text-red-500">*</span>
                    </label>
                    <select
                      ref={(el) => { labelRefs.current[i] = el; }}
                      value={item.pick}
                      onChange={(e) => {
                        const pick = e.target.value;
                        const reason =
                          pick === REFERENCE_LABEL
                            ? item.reason.trim() || REFERENCE_ASK
                            : item.reason === REFERENCE_ASK
                              ? ""
                              : item.reason;
                        updateItem(i, { pick, doc_label: isNamed(pick) ? "" : pick, reason });
                      }}
                      className={`w-full mt-1 border rounded-lg px-3 py-2 text-sm ${
                        fieldErrors[i]?.doc_label
                          ? "border-red-400 focus:ring-2 focus:ring-red-300 focus:border-red-500"
                          : "border-gray-200"
                      }`}
                    >
                      <option value="">Select document or detail…</option>
                      <optgroup label="Documents">
                        {[...PRESET_DOC_LABELS, OTHER_DOCUMENT].map((label) => (
                          <option key={label} value={label}>
                            {label}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Details (typed, no file needed)">
                        <option value={REFERENCE_LABEL}>{REFERENCE_LABEL} (name, mobile, relationship)</option>
                        <option value={OTHER_DETAIL}>{OTHER_DETAIL}</option>
                      </optgroup>
                    </select>
                    {isNamed(item.pick) && (
                      <input
                        type="text"
                        value={item.doc_label}
                        onChange={(e) =>
                          updateItem(i, { doc_label: e.target.value })
                        }
                        maxLength={120}
                        aria-label={item.pick === OTHER_DETAIL ? "Name of the detail" : "Custom document label"}
                        placeholder={item.pick === OTHER_DETAIL ? "Which detail? e.g. Landlord name and number" : "Custom document label"}
                        className={`w-full mt-2 border rounded-lg px-3 py-2 text-sm ${
                          fieldErrors[i]?.doc_label
                            ? "border-red-400"
                            : "border-gray-200"
                        }`}
                      />
                    )}
                    {isTyped(item) && (
                      <p className="mt-1 text-xs text-gray-500">
                        They can type this on WhatsApp or on the web link. No file is needed.
                      </p>
                    )}
                    {fieldErrors[i]?.doc_label && (
                      <p className="text-xs text-red-600 mt-1">
                        {fieldErrors[i]?.doc_label}
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="text-xs text-gray-500">
                      {isTyped(item) ? "What is needed" : "Reason"} (shown to dealer) <span className="text-red-500">*</span>
                    </label>
                    <textarea
                      ref={(el) => { reasonRefs.current[i] = el; }}
                      value={item.reason}
                      onChange={(e) =>
                        updateItem(i, { reason: e.target.value })
                      }
                      rows={2}
                      placeholder="e.g. Pincode on address proof is not readable"
                      className={`w-full mt-1 border rounded-lg px-3 py-2 text-sm focus:ring-2 ${
                        fieldErrors[i]?.reason
                          ? "border-red-400 focus:ring-red-300 focus:border-red-500"
                          : "border-gray-200 focus:ring-teal-500 focus:border-teal-500"
                      }`}
                    />
                    {fieldErrors[i]?.reason ? (
                      <p className="text-xs text-red-600 mt-1">
                        {fieldErrors[i]?.reason}
                      </p>
                    ) : (
                      <p className="text-xs text-gray-400 mt-1">
                        Required — the dealer will see this exact text on their portal.
                      </p>
                    )}
                  </div>

                  <label className="flex items-center gap-2 text-sm text-gray-700">
                    <input
                      type="checkbox"
                      checked={item.is_required}
                      onChange={(e) =>
                        updateItem(i, { is_required: e.target.checked })
                      }
                    />
                    Required
                  </label>
                </div>
              </div>
            ))}

            <button
              type="button"
              onClick={addItem}
              className="w-full border-2 border-dashed border-gray-300 rounded-lg py-3 text-sm text-gray-600 hover:border-teal-500 hover:text-teal-600 transition-colors"
            >
              + Add another document or detail
            </button>
          </div>

          <div className="bg-gray-50 rounded-lg p-3 text-xs text-gray-500">
            {noteText ??
              "Notifications to the dealer (SMS / WhatsApp / Email) are sent from the dealer portal after the request is created."}
          </div>

          {error && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-700">
              {error}
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-gray-100 flex justify-end gap-2 bg-gray-50">
          <button
            onClick={onClose}
            disabled={submitting}
            className="px-4 py-2 text-sm text-gray-600 hover:text-gray-800 font-medium"
          >
            Cancel
          </button>
          <button
            onClick={handleSubmit}
            disabled={submitting || !canSubmit}
            title={
              submitting
                ? "Sending…"
                : !canSubmit
                  ? "Add a document label and reason for each row"
                  : ""
            }
            className="px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white text-sm font-medium rounded-lg disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {submitting ? "Sending request…" : (submitLabel ?? "Send Request")}
          </button>
        </div>
      </div>
    </div>
  );
}
