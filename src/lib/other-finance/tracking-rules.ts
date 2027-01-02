/**
 * Other/Self Finance — the "Tracking" tab of the KYC review page: every step on
 * one file, in words, with date, time and who did it. PURE (no I/O).
 *
 * Two sources are joined:
 *   - the KYC action log (kycTimeline) — already in words;
 *   - steps other tables time-stamp but nobody logs: the customer's Aadhaar
 *     link, automatic checks, wallet charges, the plan, payments, battery
 *     requests, messages. Read from the rows, so older files have them too.
 * A row step that the log already tells (`sameAs` within `within` ms) is dropped.
 */
import type { KycActorType, KycChannel } from "@/lib/kyc/kycEventText";
import { REASON_LABEL } from "./device-rules";

export type TrackTone = "good" | "bad" | "wait" | "info";
export type TrackSide = "dealer" | "customer" | "itarang" | "system";

export interface TrackEvent {
  at: string;
  line: string;
  byName: string | null;
  byRole: string | null;
  actorType: KycActorType;
  channel: KycChannel;
  tone: TrackTone;
  /** The step is the customer's, or was sent to the customer. */
  customerStep: boolean;
}

type When = Date | string | null | undefined;
type Num = string | number | null | undefined;

export interface Person {
  name: string | null;
  role: string | null;
  type: KycActorType;
}

export interface TrackRows {
  lead?: { created_at: When; uploader_id?: string | null } | null;
  plan?: {
    file_no: string; status: string; channel: string; created_at: When; created_by: string | null;
    loan_amount: Num; emi: Num; tenure_months: number | null; battery_serial: string | null;
    plan_entered_at: When; otp_verified_at: When; disbursed_at: When; closed_at: When; close_reason: string | null;
    access_warned_at: When; access_ended_notified_at: When;
  } | null;
  verification?: { results_ready_at: When; decision: string | null; decided_at: When; decided_by: string | null; decided_by_name: string | null; decision_reason: string | null; requested_doc: string | null } | null;
  digilocker?: Array<{ status: string; link_sent_at: When; link_opened_at: When; customer_authorized_at: When; expires_at: When; updated_at: When; sms_delivered_at: When; sms_failed_reason: string | null }>;
  consents?: Array<{ consent_for: string; consent_status: string | null; link_sent_at: When; signed_at: When; verified_at: When; verified_by: string | null; verification_source: string | null; rejected_at: When; rejected_by: string | null; rejection_reason: string | null }>;
  checks?: Array<{ type: string; applicant: string | null; status: string | null; completed_at: When; failed_reason: string | null; admin_action: string | null; admin_action_at: When; admin_action_source: string | null }>;
  ledger?: Array<{ kind: string; description: string; amount: Num; created_at: When; posted_by: string | null }>;
  payments?: Array<{ kind: string; amount: Num; mode: string; recorded_at: When; recorded_by: string | null; recorded_by_name: string | null; channel: string; reversed_at: When; reversed_by: string | null; reversal_reason: string | null }>;
  devices?: Array<{ type: string; reason: string; status: string; raised_by: string | null; raised_via: string; created_at: When; expires_at: When; decided_by: string | null; decided_at: When; decision_reason: string | null; command_sent_at: When; acked_at: When; failed_reason: string | null; updated_at: When }>;
  messages?: Array<{ kind: string; channel: string; status: string; error: string | null; created_at: When }>;
  alerts?: Array<{ kind: string; created_at: When }>;
  otps?: Array<{ created_at: When }>;
}

interface Draft extends TrackEvent {
  sameAs?: RegExp;
  within?: number;
}

const MIN = 60_000;
const DAY = 86_400_000;
const inr = (v: Num) => `₹${Math.round(Math.abs(Number(v ?? 0))).toLocaleString("en-IN")}`;
const words = (s: string) => s.replace(/_/g, " ").trim();
const withReason = (line: string, reason: string | null | undefined) => (reason?.trim() ? `${line} — ${reason.trim()}` : line);

const CHECK_LABEL: Record<string, string> = { pan: "PAN", aadhaar: "Aadhaar", bank: "Bank account", rc: "RC", cibil: "Credit score", face_match: "Face match" };

const MESSAGE_LABEL: Record<string, string> = {
  received: "EMI payment received",
  device_notice: "battery will be switched off",
  device_restoring: "battery will be switched back on",
  device_restored: "battery is back on",
};
function messageLabel(kind: string): string {
  if (MESSAGE_LABEL[kind]) return MESSAGE_LABEL[kind];
  const late = kind.match(/^overdue_(\d+)$/);
  return late ? `EMI overdue by ${late[1]} days` : words(kind);
}

const SYSTEM: Person = { name: null, role: null, type: "system" };
const CUSTOMER: Person = { name: "Customer", role: null, type: "customer" };

/** The steps the tables know about. `who` turns a user id into a person. */
export function eventsFromRows(rows: TrackRows, who: (id: string | null | undefined) => Person | null): Draft[] {
  const out: Draft[] = [];
  const add = (at: When, line: string, by: Person | null, o: Partial<Pick<Draft, "tone" | "channel" | "customerStep" | "sameAs" | "within">> = {}) => {
    if (!at) return;
    const d = new Date(at);
    if (Number.isNaN(d.getTime())) return;
    const p = by ?? SYSTEM;
    out.push({
      at: d.toISOString(),
      line,
      byName: p.name,
      byRole: p.role,
      actorType: p.type,
      channel: o.channel ?? (p.type === "system" ? "system" : "web"),
      tone: o.tone ?? "info",
      customerStep: o.customerStep ?? p.type === "customer",
      sameAs: o.sameAs,
      within: o.within,
    });
  };
  const via = (c: string | null | undefined): KycChannel => (c === "whatsapp" ? "whatsapp" : "web");

  if (rows.lead) add(rows.lead.created_at, "Lead created", who(rows.lead.uploader_id));

  const p = rows.plan;
  if (p) {
    add(p.created_at, `Other/Self Finance file ${p.file_no} opened`, who(p.created_by), { channel: via(p.channel) });
    add(p.plan_entered_at, `Instalment plan entered: loan ${inr(p.loan_amount)}, ${p.tenure_months ?? "?"} instalments of ${inr(p.emi)}${p.battery_serial ? `, battery ${p.battery_serial}` : ""}`, who(p.created_by), { channel: via(p.channel), sameAs: /instalment plan (saved|entered)/i, within: MIN });
    add(p.otp_verified_at, "Customer confirmed the instalment plan with the code", CUSTOMER, { tone: "good", channel: via(p.channel) });
    add(p.disbursed_at, `Battery ${p.battery_serial ?? ""} dispatched — the plan is active`.replace("  ", " "), who(p.created_by), { tone: "good", sameAs: /dispatched/i, within: DAY });
    if (p.status !== "rejected") {
      add(p.closed_at, withReason(p.status === "closed" ? "File completed" : "File cancelled", p.close_reason), SYSTEM, { tone: p.status === "closed" ? "good" : "bad", sameAs: /file (cancelled|converted to cash)/i, within: 5 * MIN });
    }
    add(p.access_warned_at, "Dealer told that the access period is ending soon", SYSTEM, { tone: "wait" });
    add(p.access_ended_notified_at, "Access period ended", SYSTEM, { tone: "wait" });
  }

  const v = rows.verification;
  if (v) {
    add(v.results_ready_at, "Verification results are ready", SYSTEM, { tone: "good" });
    if (v.decision) {
      const line =
        v.decision === "rejected" ? withReason("File rejected", v.decision_reason)
        : v.decision === "ask_document" ? withReason("Document requested", v.requested_doc)
        : v.decision === "approved_with_condition" ? "File approved with a condition"
        : "File approved";
      const by = v.decided_by ? (who(v.decided_by) ?? { name: v.decided_by_name, role: null, type: "itarang" as const }) : SYSTEM;
      add(v.decided_at, line, by, { tone: v.decision === "rejected" ? "bad" : v.decision === "ask_document" ? "wait" : "good", sameAs: /approved|rejected|document requested/i, within: 2 * MIN });
    }
  }

  for (const t of rows.digilocker ?? []) {
    add(t.link_sent_at, "Aadhaar (DigiLocker) link sent to the customer", SYSTEM, { customerStep: true, tone: "wait", sameAs: /DigiLocker \(Aadhaar\) request sent(?!.*co-borrower)|new Aadhaar link made/i, within: 2 * MIN });
    if (t.sms_failed_reason) add(t.link_sent_at, `The SMS with the Aadhaar link did not reach the customer — ${t.sms_failed_reason}`, SYSTEM, { customerStep: true, tone: "bad" });
    add(t.link_opened_at, "Customer opened the Aadhaar link", CUSTOMER);
    add(t.customer_authorized_at, "Customer gave permission in DigiLocker (Aadhaar)", CUSTOMER, { tone: "good" });
    // The row does not say why: the customer may have refused, or DigiLocker failed.
    if (t.status === "failed") add(t.updated_at, "Aadhaar (DigiLocker) not completed — refused by the customer, or DigiLocker failed", SYSTEM, { customerStep: true, tone: "bad" });
    if (t.status === "expired") add(t.expires_at, "Aadhaar (DigiLocker) link expired — the customer did not finish it", SYSTEM, { customerStep: true, tone: "bad", sameAs: /DigiLocker.*expired(?!.*co-borrower)/i, within: 7 * DAY });
  }

  for (const c of rows.consents ?? []) {
    const co = c.consent_for !== "primary" && c.consent_for !== "customer";
    const person = co ? "co-borrower" : "customer";
    const near = { sameAs: /consent/i, within: 5 * MIN };
    add(c.link_sent_at, `Consent sent to the ${person}`, SYSTEM, { customerStep: true, tone: "wait", ...near });
    add(c.signed_at, `${co ? "Co-borrower" : "Customer"} gave consent`, co ? { ...CUSTOMER, name: "Co-borrower" } : CUSTOMER, { tone: "good", ...near });
    add(c.verified_at, `Consent of the ${person} verified${c.verification_source === "system" ? " automatically" : ""}`, who(c.verified_by), { tone: "good", ...near });
    add(c.rejected_at, withReason(`Consent of the ${person} rejected`, c.rejection_reason), who(c.rejected_by), { tone: "bad", ...near });
  }

  for (const c of rows.checks ?? []) {
    const co = c.applicant === "co_borrower";
    const label = `${CHECK_LABEL[c.type] ?? words(c.type)}${co ? " (co-borrower)" : ""}`;
    const status = (c.status ?? "").toLowerCase();
    // The credit report has its own lines in the log ("Credit report pulled — score …").
    if (c.type !== "cibil" && (status === "success" || status === "failed")) {
      const passed = status === "success";
      const short = c.type === "bank" ? "bank" : c.type;
      const logged = new RegExp(`\\b${short.replace(/_/g, "[_ ]")}\\b.*(check|fetched|approved|rejected)`, "i");
      add(c.completed_at, passed ? `${label} check passed` : withReason(`${label} check failed`, c.failed_reason), SYSTEM, { tone: passed ? "good" : "bad", sameAs: logged, within: MIN });
    }
    if (c.admin_action_source === "system" && c.admin_action) {
      add(c.admin_action_at, `${label} ${words(c.admin_action)} automatically (time limit reached)`, SYSTEM, { tone: "good" });
    }
  }

  for (const l of rows.ledger ?? []) {
    const line =
      l.kind === "charge" ? `${inr(l.amount)} taken from the dealer's wallet: ${l.description}`
      : l.kind === "refund" || l.kind === "reversal" ? `${inr(l.amount)} returned to the dealer's wallet: ${l.description}`
      : `Wallet ${words(l.kind)} ${inr(l.amount)}: ${l.description}`;
    add(l.created_at, line, l.kind === "charge" ? SYSTEM : who(l.posted_by));
  }

  for (const x of rows.payments ?? []) {
    const what = x.kind === "down_payment" ? "Down payment" : "EMI payment";
    const by = who(x.recorded_by) ?? { name: x.recorded_by_name, role: null, type: "dealer" as const };
    add(x.recorded_at, `${what} of ${inr(x.amount)} recorded (${words(x.mode)})`, by, { tone: "good", channel: via(x.channel) });
    add(x.reversed_at, withReason(`${what} of ${inr(x.amount)} cancelled`, x.reversal_reason), who(x.reversed_by), { tone: "bad" });
  }

  for (const r of rows.devices ?? []) {
    const what = r.type === "off" ? "switch the battery off" : "switch the battery back on";
    const reason = (REASON_LABEL as Record<string, string>)[r.reason] ?? words(r.reason);
    add(r.created_at, `Dealer asked iTarang to ${what} — ${reason}`, who(r.raised_by), { tone: "wait", channel: via(r.raised_via) });
    if (r.decided_at) {
      const no = r.status === "rejected";
      add(r.decided_at, withReason(`Request to ${what} ${no ? "rejected" : "approved"}`, r.decision_reason), who(r.decided_by), { tone: no ? "bad" : "good" });
    }
    add(r.command_sent_at, `Command sent to ${what}`, SYSTEM);
    add(r.acked_at, r.type === "off" ? "Battery switched off" : "Battery switched back on", SYSTEM, { tone: r.type === "off" ? "wait" : "good" });
    if (r.status === "failed") add(r.updated_at, withReason(`Could not ${what}`, r.failed_reason), SYSTEM, { tone: "bad" });
    if (r.status === "cancelled") add(r.updated_at, `Dealer cancelled the request to ${what}`, who(r.raised_by));
    if (r.status === "expired") add(r.expires_at, `Request to ${what} expired without an answer`, SYSTEM, { tone: "bad" });
  }

  for (const m of rows.messages ?? []) {
    // 'skipped' = nothing went out, so nothing happened.
    if (m.status !== "sent" && m.status !== "failed") continue;
    const ch = m.channel === "whatsapp" ? "WhatsApp" : "SMS";
    const sent = m.status === "sent";
    add(m.created_at, sent ? `${ch} sent to the customer: ${messageLabel(m.kind)}` : withReason(`${ch} to the customer failed: ${messageLabel(m.kind)}`, m.error), SYSTEM, { customerStep: true, tone: sent ? "info" : "bad", channel: m.channel === "whatsapp" ? "whatsapp" : "system" });
  }

  for (const a of rows.alerts ?? []) add(a.created_at, `Alert to the dealer: ${words(a.kind)}`, SYSTEM, { tone: "wait" });

  for (const o of rows.otps ?? []) {
    add(o.created_at, "Code to confirm the instalment plan sent to the customer", SYSTEM, { customerStep: true, tone: "wait", sameAs: /plan code.*customer/i, within: 2 * MIN });
  }
  return out;
}

/** Colour of a line that comes from the log (words only). */
export function toneOf(line: string): TrackTone {
  if (/^skipped\b/i.test(line)) return "wait";
  if (/\b(failed|rejected|expired|cancelled|did not|could not|not reach|refused|wrong)\b/i.test(line)) return "bad";
  if (/\b(requested|request sent|asked|waiting|pending|resent|skipped)\b|sent .*to the/i.test(line)) return "wait";
  if (/\b(approved|passed|verified|submitted|dispatched|pulled|confirmed|fetched)\b/i.test(line)) return "good";
  return "info";
}

const isCustomerLine = (line: string) =>
  /to the (customer|co-borrower)|customer's (consent|aadhaar)|(consent|code).*(given|verified|confirmed)|signed consent|digilocker/i.test(line);

export interface LogLine {
  at: string;
  line: string;
  byName: string | null;
  byRole: string | null;
  actorType: KycActorType;
  channel: KycChannel;
}

/** Log + table steps, without the ones told twice, newest first. */
export function buildTracking(log: LogLine[], drafts: Draft[]): TrackEvent[] {
  const logged: TrackEvent[] = log.map((l) => ({
    at: l.at,
    // "sent (passed)" only means the SMS went out; the check itself has not passed.
    line: l.line.replace(/\b((?:re)?sent(?: \(co-borrower\))?) \(passed\)/i, "$1"),
    byName: l.byName,
    byRole: l.byRole,
    actorType: l.actorType,
    channel: l.channel,
    tone: toneOf(l.line),
    customerStep: l.actorType === "customer" || isCustomerLine(l.line),
  }));
  const kept = drafts
    .filter((d) => !d.sameAs || !logged.some((l) => d.sameAs!.test(l.line) && Math.abs(Date.parse(l.at) - Date.parse(d.at)) <= (d.within ?? 0)))
    .map((d): TrackEvent => ({ at: d.at, line: d.line, byName: d.byName, byRole: d.byRole, actorType: d.actorType, channel: d.channel, tone: d.tone, customerStep: d.customerStep }));
  return [...logged, ...kept]
    .map((e, i) => ({ e, i }))
    .sort((a, b) => Date.parse(b.e.at) - Date.parse(a.e.at) || a.i - b.i)
    .map((x) => x.e);
}

export function sideOf(e: Pick<TrackEvent, "actorType">): TrackSide {
  // The house login does the dealer's part of the file (upload, submit …).
  if (e.actorType === "dealer" || e.actorType === "salesperson" || e.actorType === "house") return "dealer";
  if (e.actorType === "customer") return "customer";
  return e.actorType === "system" ? "system" : "itarang";
}

export interface NowAt {
  /** Whose turn it is. */
  waitingOn: "dealer" | "customer" | "itarang" | "nobody";
  text: string;
}

/** One line for the top of the tab: where the file is and who has to act. */
export function whereNow(i: { status: string | null; submitted: boolean; consentDone: boolean; aadhaarLinkLive: boolean; planEntered: boolean; otpVerified: boolean; requestedDoc: string | null; planWaitsFor?: string | null }): NowAt {
  if (i.planWaitsFor) return { waitingOn: "customer", text: `Waiting for the customer's ${i.planWaitsFor} verification. The plan opens after that` };
  switch (i.status) {
    case null:
      return { waitingOn: "itarang", text: "The Other/Self Finance file is not open yet. Check that it is switched on for this dealer." };
    case "checks_pending":
      if (!i.consentDone) return { waitingOn: "customer", text: "Waiting for the customer's consent" };
      if (!i.submitted) return { waitingOn: "dealer", text: "Waiting for the dealer to submit the KYC" };
      if (i.aadhaarLinkLive) return { waitingOn: "customer", text: "Waiting for the customer to finish the Aadhaar (DigiLocker) link" };
      return { waitingOn: "itarang", text: "Checks are running" };
    case "waiting_wallet":
      return { waitingOn: "dealer", text: "Waiting for the dealer to recharge the wallet" };
    case "report_pending":
      return { waitingOn: "itarang", text: "Waiting for iTarang to run the credit report" };
    case "needs_decision":
      return { waitingOn: "itarang", text: "Results are in. Waiting for a decision" };
    case "document_requested":
      return { waitingOn: "dealer", text: withReason("Waiting for the dealer to upload the requested document", i.requestedDoc) };
    case "approved":
      if (i.otpVerified) return { waitingOn: "dealer", text: "Plan confirmed. Waiting for the dealer to dispatch the battery" };
      if (i.planEntered) return { waitingOn: "customer", text: "Waiting for the customer to confirm the plan with the code" };
      return { waitingOn: "dealer", text: "Approved. Waiting for the dealer to enter the instalment plan" };
    case "active":
      return { waitingOn: "nobody", text: "Battery dispatched. The customer is paying instalments" };
    case "closed":
      return { waitingOn: "nobody", text: "Completed. All instalments are paid" };
    case "rejected":
      return { waitingOn: "nobody", text: "File rejected" };
    case "cancelled":
      return { waitingOn: "nobody", text: "File cancelled" };
    default:
      return { waitingOn: "nobody", text: words(i.status ?? "") };
  }
}
