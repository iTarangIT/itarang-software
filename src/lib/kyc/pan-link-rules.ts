/**
 * PAN through its own DigiLocker link (30 Dec 2026): Decentro's UIStream
 * DIGILOCKER_PAN_CERTIFICATE. Pure rules, also used in the browser.
 *
 * A UIStream address works for 15 minutes only, so the customer gets OUR link
 * (valid 24 hours) and a fresh Decentro session starts when they open it.
 */
import { panDetailsOf } from "@/lib/other-finance/check-rules";

export const PAN_LINK_HOURS = 24;
/** Each opening is a paid Decentro session. */
export const MAX_PAN_LINK_OPENS = 10;

/** Kept on the PAN check as api_request.pan_link until the PAN is in. */
export interface PanLinkRecord {
  url: string;
  expires_at: string;
  sent_at: string;
  sms?: "delivered" | "skipped" | "failed";
  opens?: number;
  opened_at?: string;
  /** Decentro's id of the newest session. */
  txn?: string | null;
  /** Why the last try gave no PAN. The link can still be used again. */
  problem?: string | null;
  /** Sent on purpose for a check that was already accepted or rejected. */
  after_decision?: boolean;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const PAN = /^[A-Z]{5}\d{4}[A-Z]$/;

export function panLinkOf(apiRequest: unknown): PanLinkRecord | null {
  const l = obj(obj(apiRequest).pan_link);
  return typeof l.url === "string" && typeof l.expires_at === "string" ? (l as unknown as PanLinkRecord) : null;
}

type PanCheck = { status?: string | null; adminAction?: string | null; apiRequest?: unknown; apiResponse?: unknown } | null | undefined;

/**
 * May a reviewer ask for the PAN through DigiLocker? Until its details are in.
 * Accept sets status "success" by itself, so a decision alone is no PAN.
 */
export function panLinkAllowed(pan: PanCheck): boolean {
  if (pan?.adminAction) return !text(obj(obj(pan.apiResponse).data).pan_name);
  return pan?.status !== "success";
}

/** Does the customer's link still count? After a decision, only one sent for the decided check. */
export function panLinkOpen(pan: PanCheck): boolean {
  return panLinkAllowed(pan) && (!pan?.adminAction || panLinkOf(pan.apiRequest)?.after_decision === true);
}

export const panLinkLive = (l: PanLinkRecord | null, now: Date): boolean => !!l && new Date(l.expires_at) > now;

/** Changes when there is something new to show on the PAN card. */
export function panStamp(status: string | null | undefined, apiRequest: unknown): string {
  const l = panLinkOf(apiRequest);
  return [status ?? "", l?.url ?? "", l?.opened_at ?? "", l?.problem ?? ""].join("|");
}

export type PanCallback =
  | { kind: "pan"; pan: string; answer: Record<string, unknown> }
  | { kind: "problem"; txn: string | null; problem: string }
  | { kind: "event" };

const PROBLEMS: Array<[RegExp, string]> = [
  [/timeout|timed out/, "The customer did not finish in DigiLocker in time."],
  [/session_termination/, "The customer closed DigiLocker before sharing the PAN."],
  [/wallet_empty/, "The customer's DigiLocker is empty."],
  [/no_data_found/, "No PAN record was found for the customer in DigiLocker."],
  [/insufficient_privileges/, "The customer did not allow the PAN to be shared."],
  [/dob_mismatch/, "The date of birth on the PAN does not match the customer's Aadhaar."],
  [/name_mismatch/, "The name on the PAN does not match the customer's Aadhaar."],
  [/invalid_pan/, "DigiLocker says the PAN number on this file is not valid."],
  [/no_digilocker_account/, "The customer has no DigiLocker account yet."],
  [/not_linked|no_aadhaar|mobile_unlinked|no_mobile/, "The customer's Aadhaar, mobile and DigiLocker are not linked to each other."],
];

/** What one call from Decentro says. */
export function readPanCallback(body: unknown): PanCallback {
  const b = obj(body);
  const key = text(b.responseKey) || text(b.response_key);
  const txn = text(b.initialDecentroTxnId) || null;
  if (key === "event_uistream_session_initiated") return { kind: "event" };

  const data = obj(b.data);
  // { DIGILOCKER_PAN_CERTIFICATE: { "<PAN>": {…} } }, or { PAN: {…} } in the Aadhaar + PAN flow.
  const found: Array<[string, unknown]> = [...Object.entries(obj(data.DIGILOCKER_PAN_CERTIFICATE)), ["", data.PAN]];
  let why = "";
  for (const [name, item] of found) {
    const upper = name.toUpperCase();
    const details = panDetailsOf({ status: "SUCCESS", decentroTxnId: txn, responseKey: key, data: { data: item } }, PAN.test(upper) ? upper : null);
    if (details) return { kind: "pan", pan: details.pan, answer: details.answer };
    why ||= text(obj(item).message);
  }
  // The real reason is often only inside the message, as the inner answer's responseKey.
  const all = `${key} ${text(b.message)}`.toLowerCase();
  const known = PROBLEMS.find(([re]) => re.test(all))?.[1];
  const said = why || text(b.message).split(/ Response: ?\{/)[0];
  return { kind: "problem", txn, problem: known ?? (said ? `DigiLocker gave no PAN: ${said.slice(0, 200)}` : "DigiLocker gave no PAN.") };
}
