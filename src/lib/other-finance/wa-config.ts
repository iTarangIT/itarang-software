/**
 * Other/Self Finance — the WhatsApp messages a Sales Head can switch and the
 * templates behind them (E-409, Kartik review items 5 + 6). PURE, client-safe:
 * the dealer configuration page, the senders and the template script share it.
 *
 * Two audiences:
 *   OF_WA_EVENTS     → messages to the DEALER, and the EMI receipt to the
 *                      CUSTOMER, one switch each (wa_notifications)
 *   reminder kinds   → EMI reminders to the CUSTOMER (customer_reminders +
 *                      reminder_settings.kinds hold their switches)
 *
 * A template only matters when the 24-hour WhatsApp window is closed; inside it
 * the full text goes out as a normal message. Choice per message:
 *   dedicated  its own template (says what happened). Not approved on this
 *              server yet → the general one is used, so nothing goes silent.
 *   general    "your attention is needed" (itarang_lead_action_required); the
 *              full text follows as soon as the person replies.
 */
import { EMI_KIND_LABEL, EMI_MESSAGE_KINDS, type EmiMessageKind } from "@/lib/emi-messages/rules";
import type { WaTemplateKey } from "@/lib/whatsapp/templates";

export type OfWaTemplateChoice = "dedicated" | "general";

export const OF_WA_EVENT_KEYS = [
  "wallet_short",
  "low_balance",
  "results",
  "document_request",
  "collections",
  "battery_alert",
  "device_requests",
  "access_period",
  "auto_recharge",
  "payment_receipt",
  "emi_receipt",
] as const;
export type OfWaEvent = (typeof OF_WA_EVENT_KEYS)[number];
export type OfWaMessage = OfWaEvent | EmiMessageKind;

export interface OfWaEventSpec {
  key: OfWaEvent;
  label: string;
  hint: string;
  /** On for a dealer the Sales Head has not configured (what was sent before E-409). */
  defaultOn: boolean;
  /** Its own template in WA_TEMPLATES, when it has one. */
  dedicated: WaTemplateKey | null;
  /** Who reads it; the dealer unless said otherwise. */
  audience?: "customer";
}

export const OF_WA_EVENTS: readonly OfWaEventSpec[] = [
  { key: "results", label: "Credit score and results", hint: "The customer's score and checks are ready, approved with a condition, or not approved.", defaultOn: true, dedicated: "of_score_ready" },
  { key: "wallet_short", label: "Wallet too low — file waiting", hint: "A file cannot move until the wallet is recharged.", defaultOn: true, dedicated: "of_wallet_low" },
  { key: "low_balance", label: "Wallet running low", hint: "The balance covers only a few more files.", defaultOn: false, dedicated: "of_wallet_low" },
  { key: "collections", label: "Daily collections", hint: "EMIs due today and overdue, every morning.", defaultOn: true, dedicated: "of_collections_due" },
  { key: "battery_alert", label: "Battery alerts", hint: "Which alerts is set under Battery alerts below.", defaultOn: true, dedicated: "of_battery_alert" },
  { key: "document_request", label: "Document needed", hint: "iTarang asked for one more document on a file.", defaultOn: true, dedicated: null },
  { key: "device_requests", label: "Switch-off / switch-on requests", hint: "Approved, rejected, done or expired.", defaultOn: true, dedicated: null },
  { key: "access_period", label: "Access period", hint: "Ending within 30 days, or ended.", defaultOn: true, dedicated: null },
  { key: "auto_recharge", label: "Auto-recharge", hint: "A mandate debit started or failed.", defaultOn: true, dedicated: null },
  { key: "payment_receipt", label: "Payment receipts", hint: "A receipt for every recharge and every file payment. The email and SMS go out either way.", defaultOn: true, dedicated: "of_payment_receipt" },
  { key: "emi_receipt", label: "EMI receipt", hint: "A PDF receipt in the dealer's name after every EMI payment the dealer records.", defaultOn: true, dedicated: "of_emi_receipt", audience: "customer" },
];

const SPEC = new Map(OF_WA_EVENTS.map((e) => [e.key, e]));

/** Customer reminders, in the order they go out. */
export const OF_REMINDER_KINDS: ReadonlyArray<{ key: EmiMessageKind; label: string }> = EMI_MESSAGE_KINDS.map((k) => ({
  key: k,
  label: { due_3d: "3 days before the due date", due_today: "On the due date", overdue_1: "1 day overdue", overdue_3: "3 days overdue", overdue_7: "7 days overdue", received: EMI_KIND_LABEL.received }[k],
}));

type CfgLike = { wa_notifications?: unknown; wa_templates?: unknown } | null | undefined;
const asRecord = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Does this dealer get this WhatsApp message? */
export function waEventOn(cfg: CfgLike, event: OfWaEvent): boolean {
  const v = asRecord(cfg?.wa_notifications)[event];
  return typeof v === "boolean" ? v : (SPEC.get(event)?.defaultOn ?? true);
}

/** The template choice for a message; default = its own template. */
export function waTemplateChoice(cfg: CfgLike, message: OfWaMessage): OfWaTemplateChoice {
  return asRecord(cfg?.wa_templates)[message] === "general" ? "general" : "dedicated";
}

/** Which catalogue template a dealer message uses outside the 24-hour window. */
export function waTemplateFor(cfg: CfgLike, event: OfWaEvent, approved: (key: WaTemplateKey) => boolean): WaTemplateKey {
  const own = SPEC.get(event)?.dedicated ?? null;
  return own && waTemplateChoice(cfg, event) === "dedicated" && approved(own) ? own : "lead_action";
}

/**
 * What to register in Meta Business Manager for the templates this module adds
 * (category Utility, language en). Parameter order = WA_TEMPLATES[key].params.
 * of_payment_receipt and of_emi_receipt need a DOCUMENT header (Media > Document): the receipt PDF.
 */
export const OF_TEMPLATE_BODIES: Record<"of_score_ready" | "of_wallet_low" | "of_collections_due" | "of_battery_alert" | "of_payment_receipt" | "of_emi_receipt", { body: string; example: string[] }> = {
  of_score_ready: { body: "The verification results for {{1}} are ready: {{2}}. Reply to this message to see the file and the next step.", example: ["Ram Kumar", "credit score 712"] },
  of_wallet_low: { body: "Your iTarang wallet balance is {{1}} and the next file needs {{2}}. Reply to this message to get the recharge link.", example: ["₹120", "₹300"] },
  of_collections_due: { body: "Your EMI collections for today. Due today: {{1}}. Overdue: {{2}}. Reply to this message to see the list.", example: ["3 EMIs, ₹12,750", "1 EMI, ₹4,250"] },
  of_battery_alert: { body: "Battery alert for {{1}}, battery {{2}}: {{3}}. Reply to this message to see the details.", example: ["Ram Kumar", "TK-51105-0042", "offline for more than 48 hours"] },
  of_payment_receipt: { body: "Payment receipt from iTarang. Amount: {{1}}. Paid for: {{2}}. Receipt number: {{3}}. Wallet balance after this payment: {{4}}. Thank you.", example: ["₹500", "Full payment (OF-2026-0012)", "OFR-20261229-1A2B3C4D5E", "₹1,500"] },
  of_emi_receipt: { body: "Hello {{1}}, we have received your EMI payment. Amount paid: {{2}}. Paid on: {{3}}. Pending amount: {{4}}. Received by: {{5}}. Receipt number: {{6}}. Thank you.", example: ["Ram Kumar", "₹4,250", "29 Dec 2026", "₹38,250", "Sample Motors", "EMI-20261229-1A2B3C4D5E"] },
};
