/**
 * Other/Self Finance — when an automatic PAN / bank / RC check runs, waits, is
 * tried again or needs something from the dealer. PURE (no I/O).
 */
export const DOC_CHECKS = ["pan", "bank", "rc"] as const;
export type DocCheck = (typeof DOC_CHECKS)[number];

export const MAX_TRIES = 3;
/** A run older than this died with its process (deploy, crash): start it again. */
export const STALE_RUN_MS = 150_000;
/** Wait between two tries when the provider did not answer. */
export const RETRY_AFTER_MS = 20_000;

export interface CheckRow {
  status: string | null;
  admin_action?: string | null;
  retry_count?: number | null;
  updated_at: Date | string;
  api_request?: unknown;
  api_response?: unknown;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** The provider could not answer (down, too slow) — not an answer about the customer. */
export function isTransientAnswer(res: unknown): boolean {
  const r = obj(res);
  if (r.transient === true) return true;
  const key = String(r.responseKey ?? r.response_key ?? "").toLowerCase();
  if (/timeout|timed_out|unavailable|internal_server|provider_error|provider_down|too_many_requests|rate_limit/.test(key)) return true;
  const message = typeof r.message === "string" ? r.message.toLowerCase() : "";
  return /timed? ?out|no response received|temporarily unavailable|service unavailable|try again (later|after)|internal server error|too many requests/.test(message);
}

/**
 * Before 30 Dec 2026 the automatic bank check asked for a name match without
 * sending the name, and misread the answer: such a "failed" says nothing.
 */
function isOldBankFailure(type: DocCheck, row: CheckRow): boolean {
  const q = obj(row.api_request);
  return type === "bank" && q.perform_name_match === true && q.name_sent !== true;
}

export type NextStep = "run" | "wait" | "needs_input" | "done";

export function nextStep(type: DocCheck, row: CheckRow | null | undefined, now: Date): NextStep {
  if (!row) return "run";
  if (row.admin_action) return "done";
  const age = now.getTime() - new Date(row.updated_at).getTime();
  const tries = row.retry_count ?? 0;
  switch ((row.status ?? "").toLowerCase()) {
    case "success":
    case "verified":
      return "done";
    case "in_progress":
      return age < STALE_RUN_MS ? "wait" : "run";
    case "failed":
      if (tries >= MAX_TRIES) return "done";
      if (isOldBankFailure(type, row)) return "run";
      if (!isTransientAnswer(row.api_response)) return "done";
      return age < RETRY_AFTER_MS ? "wait" : "run";
    case "awaiting_action":
      return obj(row.api_response).missing_input === true ? "needs_input" : "run";
    default:
      return "run"; // placeholder written at Submit
  }
}

export interface CheckInputs {
  pan: string | null;
  account: string | null;
  ifsc: string | null;
  rc: string | null;
}

export function hasInput(type: DocCheck, i: CheckInputs): boolean {
  if (type === "pan") return !!i.pan;
  if (type === "bank") return !!i.account && !!i.ifsc;
  return !!i.rc;
}

/** What the dealer reads when a number is missing. */
export function missingReason(type: DocCheck, i: CheckInputs, hasDocument: boolean): string {
  if (type === "pan") return hasDocument ? "The PAN number could not be read from the photo. Upload a clearer PAN card photo." : "No PAN number. Upload the PAN card.";
  if (type === "rc") return hasDocument ? "The vehicle number could not be read from the RC. Upload a clearer RC photo." : "No vehicle number. Upload the RC.";
  if (!hasDocument) return "No bank details. Upload a cancelled cheque or passbook.";
  const what = !i.account && !i.ifsc ? "account number and IFSC" : !i.account ? "account number" : "IFSC";
  return `The ${what} could not be read from the photo. Upload a clearer cheque or passbook photo.`;
}

/** The PAN card in DigiLocker's list of issued files: `in.gov.pan-PANCR-ABCDE1234F`. */
export function panFileOf(res: unknown): { uri: string; pan: string | null } | null {
  const data = obj(res).data;
  const files = Array.isArray(data) ? data : Array.isArray(obj(data).items) ? (obj(data).items as unknown[]) : [];
  for (const f of files) {
    const file = obj(f);
    const uri = String(file.uri ?? "");
    if (String(file.doctype ?? "").toUpperCase() !== "PANCR" || !uri) continue;
    return { uri, pan: uri.toUpperCase().match(/(?:^|[^A-Z0-9])([A-Z]{5}\d{4}[A-Z])(?![A-Z0-9])/)?.[1] ?? null };
  }
  return null;
}

/** DigiLocker's PAN details in the shape the PAN check reads. Null = no usable answer. */
export function panDetailsOf(res: unknown, panFromUri: string | null): { pan: string; answer: Record<string, unknown> } | null {
  const r = obj(res);
  const d = obj(obj(r.data).data);
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const id = text(d.idNumber).toUpperCase();
  const pan = /^[A-Z]{5}\d{4}[A-Z]$/.test(id) ? id : panFromUri;
  if (text(r.status).toUpperCase() !== "SUCCESS" || !pan || !text(d.userName)) return null;
  return {
    pan,
    answer: {
      decentroTxnId: r.decentroTxnId,
      status: "SUCCESS",
      responseKey: r.responseKey,
      message: "PAN received from DigiLocker",
      kycResult: { fullName: text(d.userName), idStatus: text(d.documentStatus), dateOfBirth: text(d.userDateOfBirth), gender: text(d.userGender), verifiedOn: text(d.documentVerifiedOn), issuer: text(d.documentIssuer) },
    },
  };
}

/** DigiLocker lets us read documents for one hour after the customer allows it. */
export const DIGILOCKER_READ_MS = 60 * 60_000;

/**
 * Does the customer's DigiLocker link bring the PAN?
 *   waiting — the link is open and asks for the PAN: wait for it, like Aadhaar
 *   ready   — the customer allowed it: read the PAN now
 *   old     — an open link that never asked for the PAN: a new one is needed
 *   none    — no link, or DigiLocker cannot give the PAN: check the number instead
 */
export type PanRoute = "waiting" | "ready" | "old" | "none";
export function panRoute(txn: { status: string; expires_at: Date | string | null; updated_at: Date | string } | null | undefined, withPan: unknown, now: Date): PanRoute {
  if (!txn || withPan === false) return "none";
  if (txn.status === "document_fetched") return withPan === true && now.getTime() - new Date(txn.updated_at).getTime() < DIGILOCKER_READ_MS ? "ready" : "none";
  const open = ["initiated", "link_sent", "link_opened", "consent_given"].includes(txn.status) && (!txn.expires_at || new Date(txn.expires_at) > now);
  if (!open) return "none";
  return withPan === true ? "waiting" : "old";
}
