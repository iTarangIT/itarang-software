// One WhatsApp number — where does a staff member's message go? PURE, no I/O.
//
// Only asked for a staff member who may use the AI (access.ts). Everyone else
// never reaches this, so their chat is exactly as it was.
//
//   a button tap            → the feature that sent the button (AI ids start "ast:")
//   the visit photo form    → AI
//   a location              → AI (visits), even while a file is open
//   a file is open          → the file (typed text, voice notes, photos)
//   the bot asked something → typed text answers it; a photo or voice note → AI
//   nothing open            → AI, except the menu's own typed shortcuts
//
// "hi" / "menu" / "stop" are handled before this and always show the menu.

import type { InboundEvent } from "@/lib/whatsapp/types";

/** The hub state while the staff member is chatting with the AI. */
export const OP_AI_STATE = "OP_AI";

/** States where the operator flow waits for a typed answer. */
const AWAITING_ANSWER = new Set(["OP_NEW_PHONE", "OP_NEW_NAME", "OP_CUST_DEALER", "OP_CUST_DEALER_PICK"]);
const FILE_OPEN = new Set(["OP_FILE_ACTIVE", "OP_FILE_MENU", "OP_FILE_HANDED_OFF"]);

/** What onMenuChoice() accepts as typed text. Kept in step by a test. */
const MENU_SHORTCUT = /^(new|1|open|drafts?|2|customer|kyc|(my\s*)?leads?|help|3)$/i;
const LEAD_CARD_SHORTCUT = /^(continue|resume)$/i;

/** WhatsApp notices that are not something the person asked. */
const NOT_A_MESSAGE = new Set(["reaction", "system", "ephemeral", "unknown"]);

const rawOf = (event: InboundEvent) =>
  (event.raw && typeof event.raw === "object" ? event.raw : {}) as {
    type?: string;
    interactive?: { nfm_reply?: unknown };
  };

/** A real tap on one of the AI's own buttons, or its submitted photo form. Never typed text. */
export function isAssistantTap(event: InboundEvent): boolean {
  if (event.type !== "interactive") return false;
  return (event.text ?? "").startsWith("ast:") || Boolean(rawOf(event).interactive?.nfm_reply);
}

/** "LINK 123456": the same shape wa-assistant/link.ts accepts. */
export function isLinkText(text: string | null | undefined): boolean {
  return /^\s*LINK\s+\d{6}\s*$/i.test(text ?? "");
}

export type StaffSpot = {
  /** whatsapp_onboarding_sessions.current_state of the hub. */
  state: string;
  /** A customer KYC is running on the hub. */
  customerKyc: boolean;
  /** They switched to their own dealer account. */
  inDealerConsole: boolean;
};

export type StaffRoute = "assistant" | "onboarding";

export function routeStaffMessage(event: InboundEvent, spot: StaffSpot): StaffRoute {
  if (isAssistantTap(event)) return "assistant";
  if (event.type === "interactive" || event.type === "status") return "onboarding";
  const raw = rawOf(event).type ?? "";
  if (NOT_A_MESSAGE.has(raw)) return "onboarding";
  if (raw === "location") return "assistant";

  if (spot.inDealerConsole) return "onboarding";
  if (FILE_OPEN.has(spot.state)) return "onboarding";
  if (spot.customerKyc && !spot.state.startsWith("OP_")) return "onboarding";

  if (event.type !== "text") return "assistant";
  const text = (event.text ?? "").trim();
  if (AWAITING_ANSWER.has(spot.state)) return "onboarding";
  if (spot.state === "OP_LEAD_VIEW" && LEAD_CARD_SHORTCUT.test(text)) return "onboarding";
  // In the AI chat "1", "help" or "my leads" answer the AI, not the menu.
  if (spot.state !== OP_AI_STATE && MENU_SHORTCUT.test(text)) return "onboarding";
  return "assistant";
}

/**
 * After an AI turn from the menu, stay in the AI chat, so "1" or "haan" next
 * answers the AI. Lists, open files and half-answered questions keep their place.
 */
export function entersAssistantChat(event: InboundEvent, state: string): boolean {
  return state === "OP_MENU" && !isAssistantTap(event) && rawOf(event).type !== "location";
}

/** A hello, as opposed to "menu" / "stop": asks "Which account?" when the phone is staff and dealer. */
export function isHello(text: string): boolean {
  return /^(hi+|hey+|hello+|helo|hii+|namaste|start)$/i.test(text.trim());
}
