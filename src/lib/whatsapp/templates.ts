/**
 * E-264 — the Meta template catalogue for the customer journey.
 *
 * WHY THIS LIVES IN CODE AND NOT IN ENV.
 *
 * Every existing WhatsApp sender in this repo reads its template name from an
 * environment variable and falls back to a free-form send when the variable is
 * unset — operator-handoff, the calculator OTP, the auction notifier. That
 * pattern grew from modelling a template name as a SECRET. It isn't one. It is a
 * contract with Meta: a fixed body, a fixed parameter count, a fixed order. Put
 * it next to the code that has to satisfy it, and the "if the env var is set"
 * branch disappears along with the class of bug where the name is configured and
 * the parameters are not.
 *
 * WHY THERE ARE ONLY FOUR.
 *
 * A template cannot carry a list, cannot carry more than three buttons, and
 * rejects newlines in body parameters. So a template can never BE a step of the
 * journey — it can only ring the doorbell, after which the customer's reply
 * re-opens the service window and the real interactive prompt is replayed.
 *
 * Once you accept that, one generic "something needs your attention" template
 * covers a co-borrower request, a document request, Step-4 routing, an offer
 * arriving and dispatch being ready. Four approval cycles instead of eleven —
 * and, more usefully, the journey's ship date stops depending on Meta's review
 * queue, because a stage can go live before its bespoke template exists.
 *
 * 22 Dec 2026 (user): the co-borrower and document requests got their own
 * templates (coborrower_request, docs_request) so a salesperson who never
 * replies still reads what the Sales Head needs. preferTemplate() keeps
 * lead_action as the fallback until Meta approves them.
 */

import type { WhatsAppLanguage } from "./language";

export type WaTemplateKey =
  | "lead_action"
  | "coborrower_request"
  | "docs_request"
  | "dispatch_otp"
  | "sanctioned"
  | "dispatch_done"
  | "kyc_update"
  | "callback_missed"
  | "fi_visit_link"
  | "vkyc_link"
  | "aadhaar_link"
  | "pan_link"
  | "of_score_ready"
  | "of_wallet_low"
  | "of_collections_due"
  | "of_battery_alert"
  | "of_payment_receipt"
  | "of_emi_receipt";

export interface WaTemplateSpec {
  /** Name registered in Meta Business Manager. */
  name: string;
  /** Default language code — used when no CRM language preference applies. */
  lang: string;
  /**
   * Every language this name is registered in on Meta, when there is more than
   * one (or the only one is not `lang`). The CRM language setting picks from
   * this list; a language Meta has not approved for this name is never sent,
   * because Meta answers that with 132001 "template does not exist".
   */
  langs?: readonly string[];
  /** Ordered body parameters. The names document; the ORDER is the contract. */
  params: readonly string[];
  /**
   * Quick-reply button labels as registered on Meta, in order. Each send gives
   * every button its payload (a lead action id), so a tap starts the step.
   */
  quickReplies?: readonly string[];
  /** Env var that overrides `name`, for a sandbox WABA with different names. */
  envOverride: string;
  envLangOverride: string;
}

export const WA_TEMPLATES: Record<WaTemplateKey, WaTemplateSpec> = {
  /**
   * The doorbell. Deliberately vague about WHAT is needed, because the detail
   * arrives in the free-form prompt we replay once the window is open — and
   * because a vaguer template survives more journey changes without a re-review.
   */
  lead_action: {
    name: "itarang_lead_action_required",
    lang: "en",
    params: ["customerName", "referenceId", "whatIsNeeded"],
    envOverride: "WA_LEAD_ACTION_TEMPLATE",
    envLangOverride: "WA_LEAD_ACTION_TEMPLATE_LANG",
  },
  /**
   * 22 Dec 2026 (user) — the Sales Head asked for a co-borrower. Says what is
   * needed even when the reader never replies (a salesperson out of the 24h
   * window). Until approved, pushCoBorrowerRequest falls back to lead_action.
   * Body (docs/whatsapp-templates.md): "Hi {{1}}, iTarang needs a co-borrower
   * for the loan application of {{2}} (ref {{3}}). Reason: {{4}}. Reply to this
   * message to add the co-borrower's details and documents here."
   */
  coborrower_request: {
    name: "itarang_coborrower_request",
    lang: "en",
    params: ["greetName", "customerName", "referenceId", "reason"],
    // Payloads cb_start:<leadId>, cb_later:<leadId>: "Add co-borrower" starts the questions.
    quickReplies: ["Add co-borrower", "Later"],
    envOverride: "WA_COBORROWER_REQUEST_TEMPLATE",
    envLangOverride: "WA_COBORROWER_REQUEST_TEMPLATE_LANG",
  },
  /**
   * 22 Dec 2026 (user) — the Sales Head asked for more documents. Falls back to
   * lead_action until approved.
   * Body (docs/whatsapp-templates.md): "Hi {{1}}, iTarang needs more documents
   * for the loan application of {{2}} (ref {{3}}): {{4}}. Reply to this message
   * to send them here."
   */
  docs_request: {
    name: "itarang_documents_request",
    lang: "en",
    params: ["greetName", "customerName", "referenceId", "documents"],
    // Payload dr_send:<leadId>: "Send documents" asks for them one by one.
    quickReplies: ["Send documents"],
    envOverride: "WA_DOCS_REQUEST_TEMPLATE",
    envLangOverride: "WA_DOCS_REQUEST_TEMPLATE_LANG",
  },
  /**
   * Step-5 dispatch OTP. Separate from the calculator's OTP template because
   * the copy is different and a dispatch OTP routinely goes out more than 24h
   * after the customer last typed — this is the one that MUST be a template.
   */
  dispatch_otp: {
    name: "itarang_dispatch_otp",
    lang: "en",
    params: ["otp"],
    envOverride: "WA_DISPATCH_OTP_TEMPLATE",
    envLangOverride: "WA_DISPATCH_OTP_TEMPLATE_LANG",
  },
  sanctioned: {
    name: "itarang_loan_sanctioned",
    lang: "en",
    params: ["customerName", "nbfcName", "emiLine"],
    envOverride: "WA_SANCTION_TEMPLATE",
    envLangOverride: "WA_SANCTION_TEMPLATE_LANG",
  },
  dispatch_done: {
    name: "itarang_dispatch_done",
    lang: "en",
    params: ["customerName", "referenceId", "batterySerial"],
    envOverride: "WA_DISPATCH_DONE_TEMPLATE",
    envLangOverride: "WA_DISPATCH_DONE_TEMPLATE_LANG",
  },
  /**
   * The KYC action log for iTarang staff and the dealer (lib/kyc/kycEventLog):
   * "{action} by {actor} at {time} on {customerName} ({referenceId})". A staff
   * member rarely has an open window with our number, so this is the send that
   * reaches them; until it is approved the log goes out as free text, which
   * only lands inside the 24h window.
   */
  kyc_update: {
    name: "itarang_kyc_update",
    lang: "en",
    params: ["customerName", "referenceId", "action", "actor", "time"],
    envOverride: "WA_KYC_UPDATE_TEMPLATE",
    envLangOverride: "WA_KYC_UPDATE_TEMPLATE_LANG",
  },
  /**
   * ID 212 — a callback still not made 30 min after the agreed time, to the
   * Sales Head and the ISR's manager (lib/ai-dialer/callbackMissedAlert):
   * "Callback missed: {dealer}, agreed for {dueTime}, owner {owner}". Free text
   * until approved (reaches only an open 24h window).
   */
  callback_missed: {
    name: "itarang_callback_missed",
    lang: "en",
    params: ["dealer", "dueTime", "owner"],
    envOverride: "WA_CALLBACK_MISSED_TEMPLATE",
    envLangOverride: "WA_CALLBACK_MISSED_TEMPLATE_LANG",
  },
  /**
   * Field Investigation — the single-use field-form link to the NBFC's FI agent
   * (lib/nbfc/fi-dispatch). An agent has almost never messaged our number, so
   * the 24h window is shut and only a template reaches them. Registered 10 Dec
   * 2026 on the onboarding WABA in Hindi only (Utility): agent, customer, link,
   * expiry. Add "en" to `langs` once an English/Hinglish version is approved.
   */
  fi_visit_link: {
    name: "itarang_fi_visit_link",
    lang: "hi",
    langs: ["hi"],
    params: ["agentName", "customerName", "link", "expiresAt"],
    envOverride: "WA_FI_VISIT_TEMPLATE",
    envLangOverride: "WA_FI_VISIT_TEMPLATE_LANG",
  },
  /**
   * NBFC passive Video KYC — the single-use capture link to the CUSTOMER
   * (lib/nbfc/vkyc-whatsapp). Registered 10 Dec 2026 on the onboarding WABA in
   * Hindi only (Utility): customer, link, expiry. Worded without "verification"
   * — Meta's checker files that under the OTP-only Authentication category.
   */
  vkyc_link: {
    name: "itarang_vkyc_link",
    lang: "hi",
    langs: ["hi"],
    params: ["customerName", "link", "expiresAt"],
    envOverride: "WA_VKYC_TEMPLATE",
    envLangOverride: "WA_VKYC_TEMPLATE_LANG",
  },
  /**
   * 31 Dec 2026 (user) — Other/Self Finance: the DigiLocker links to the CUSTOMER
   * (lib/other-finance/verification-link-wa), one template for the Aadhaar and one
   * for the PAN. A link that asks for both goes in `aadhaar_link`, whose text
   * covers the PAN too: the link works once, so it must not go out in two messages.
   * Bodies: docs/whatsapp-templates.md, in English AND Hindi (list a key as approved
   * only when both are). Until then the link goes in lead_action.
   */
  aadhaar_link: {
    name: "itarang_aadhaar_link",
    lang: "en",
    langs: ["en", "hi"],
    params: ["customerName", "link", "expiresAt"],
    envOverride: "WA_AADHAAR_LINK_TEMPLATE",
    envLangOverride: "WA_AADHAAR_LINK_TEMPLATE_LANG",
  },
  pan_link: {
    name: "itarang_pan_link",
    lang: "en",
    langs: ["en", "hi"],
    params: ["customerName", "link", "expiresAt"],
    envOverride: "WA_PAN_LINK_TEMPLATE",
    envLangOverride: "WA_PAN_LINK_TEMPLATE_LANG",
  },
  /**
   * E-409 — Other/Self Finance alerts to the dealer. Body texts to register:
   * OF_TEMPLATE_BODIES in lib/other-finance/wa-config.ts. Until a key is listed
   * in WA_TEMPLATES_APPROVED the sender uses lead_action instead.
   */
  of_score_ready: {
    name: "itarang_of_score_ready",
    lang: "en",
    params: ["customerName", "result"],
    envOverride: "WA_OF_SCORE_READY_TEMPLATE",
    envLangOverride: "WA_OF_SCORE_READY_TEMPLATE_LANG",
  },
  of_wallet_low: {
    name: "itarang_of_wallet_low",
    lang: "en",
    params: ["balance", "needed"],
    envOverride: "WA_OF_WALLET_LOW_TEMPLATE",
    envLangOverride: "WA_OF_WALLET_LOW_TEMPLATE_LANG",
  },
  of_collections_due: {
    name: "itarang_of_collections_due",
    lang: "en",
    params: ["dueToday", "overdue"],
    envOverride: "WA_OF_COLLECTIONS_TEMPLATE",
    envLangOverride: "WA_OF_COLLECTIONS_TEMPLATE_LANG",
  },
  of_battery_alert: {
    name: "itarang_of_battery_alert",
    lang: "en",
    params: ["customerName", "batterySerial", "alert"],
    envOverride: "WA_OF_BATTERY_ALERT_TEMPLATE",
    envLangOverride: "WA_OF_BATTERY_ALERT_TEMPLATE_LANG",
  },
  of_payment_receipt: {
    name: "itarang_of_payment_receipt",
    lang: "en",
    params: ["amount", "purpose", "receiptNo", "balance"],
    envOverride: "WA_OF_PAYMENT_RECEIPT_TEMPLATE",
    envLangOverride: "WA_OF_PAYMENT_RECEIPT_TEMPLATE_LANG",
  },
  of_emi_receipt: {
    name: "itarang_of_emi_receipt",
    lang: "en",
    params: ["customerName", "amount", "paidOn", "pending", "dealerName", "receiptNo"],
    envOverride: "WA_OF_EMI_RECEIPT_TEMPLATE",
    envLangOverride: "WA_OF_EMI_RECEIPT_TEMPLATE_LANG",
  },
};

/** CRM WhatsApp language setting → Meta language code (Hinglish is Latin script → "en"). */
export function metaLangFor(language: WhatsAppLanguage): string {
  return language === "hindi" ? "hi" : "en";
}

/**
 * Pick the language to send a template in: the CRM setting's language when
 * this template is registered in it, otherwise the template's default. Pure.
 */
export function pickTemplateLang(spec: WaTemplateSpec, preferred?: WhatsAppLanguage): string {
  const available = spec.langs && spec.langs.length > 0 ? spec.langs : [spec.lang];
  if (preferred) {
    const want = metaLangFor(preferred);
    if (available.includes(want)) return want;
  }
  return available.includes(spec.lang) ? spec.lang : available[0];
}

export interface ResolvedTemplate {
  name: string;
  lang: string;
}

/**
 * Resolve a template to the name actually registered on the WABA in use.
 *
 * Returns null when no name is configured AND the built-in default has not been
 * approved yet — signalled by WA_TEMPLATES_APPROVED not listing the key. The
 * caller must treat null as "we cannot reach this customer right now" rather
 * than falling back to a free-form send Meta will reject with 131047.
 *
 * `preferred` is the CRM WhatsApp language setting (Settings → WhatsApp →
 * Language). It only picks among the languages in the spec's `langs`; the
 * `*_LANG` env override, when set, still wins.
 */
export function resolveTemplate(
  key: WaTemplateKey,
  preferred?: WhatsAppLanguage,
): ResolvedTemplate | null {
  const spec = WA_TEMPLATES[key];
  const override = process.env[spec.envOverride]?.trim();
  const name = override || (isApproved(key) ? spec.name : "");
  if (!name) return null;
  return {
    name,
    lang: process.env[spec.envLangOverride]?.trim() || pickTemplateLang(spec, preferred),
  };
}

/**
 * Which built-in template names have actually cleared Meta review.
 *
 * Comma-separated keys in WA_TEMPLATES_APPROVED, e.g. "lead_action,dispatch_otp".
 * This exists so a half-approved catalogue degrades honestly: an unapproved
 * stage parks its prompt and waits for the customer to come back on their own,
 * instead of firing a send that fails silently and looks like the customer
 * ignored us. Setting the explicit env override for a key also counts.
 */
function isApproved(key: WaTemplateKey): boolean {
  const raw = process.env.WA_TEMPLATES_APPROVED ?? "";
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .includes(key);
}

/**
 * The specific template when it is approved, else the generic fallback. Lets a
 * stage ship before Meta approves its own template (22 Dec 2026: co-borrower
 * and document requests fall back to lead_action).
 */
export function preferTemplate(
  key: WaTemplateKey,
  params: string[],
  fallback: { template: WaTemplateKey; params: string[] },
  buttons?: string[],
): { template: WaTemplateKey; params: string[]; buttons?: string[] } {
  return resolveTemplate(key) ? { template: key, params, ...(buttons ? { buttons } : {}) } : fallback;
}

/**
 * The payloads to send with this template's quick-reply buttons: exactly one
 * per registered button, or none for a template without buttons (a payload
 * for a button Meta does not have fails the send).
 */
export function quickReplyPayloads(key: WaTemplateKey, buttons: readonly string[] | undefined): string[] | undefined {
  const labels = WA_TEMPLATES[key].quickReplies ?? [];
  if (labels.length === 0) return undefined;
  if (!buttons || buttons.length !== labels.length) {
    throw new Error(`WhatsApp template ${key} has ${labels.length} quick-reply button(s) (${labels.join(", ")}), got ${buttons?.length ?? 0} payload(s)`);
  }
  return [...buttons];
}

/** Count check, so a spec change cannot silently ship a param-count mismatch. */
export function assertParamCount(
  key: WaTemplateKey,
  params: readonly string[],
): void {
  const expected = WA_TEMPLATES[key].params.length;
  if (params.length !== expected) {
    throw new Error(
      `WhatsApp template ${key} expects ${expected} params (${WA_TEMPLATES[key].params.join(", ")}), got ${params.length}`,
    );
  }
}
