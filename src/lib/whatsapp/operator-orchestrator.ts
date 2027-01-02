// E-214 — the internal onboarding OPERATOR console.
//
// PROBLEM THIS SOLVES. The onboarding bot supported exactly one dealer per
// WhatsApp number: getOrCreateSession() keyed identity on wa_phone and the row
// it returned was immortal (stop/restart reuse the same session AND the same
// application), so once that one application was approved every later message
// from the number went to the dealer lead console. iTarang's internal team needs
// each member to onboard MANY dealers from their own single number.
//
// HOW IT WORKS. wa_phone was never unique on whatsapp_onboarding_sessions, so an
// operator gets several rows:
//
//   operator_hub   — one per operator number. Holds the OP_* menu state and the
//                    "currently-open dealer file" pointer (ctx.op).
//   operator_file  — one per dealer file. Carries the OPERATOR's wa_phone (so
//                    reply() reaches them) while application_id points at that
//                    dealer's application.
//
// Because every onboarding handler reads and writes ONLY the session row it is
// handed, delegating to runOnboardingStates(fileSession, event) drives a full
// dealer onboarding — company type, the Gemini/Decentro document pipeline,
// fields, signer, confirm, submit — with zero changes to any of it. SUBMITTED
// becomes terminal per dealer FILE instead of per phone, which was the whole
// problem.
//
// This module imports orchestrator.ts statically; orchestrator.ts imports THIS
// one lazily (`await import`) inside the gate, so there is no module-eval cycle.

import { linkOnboardingToLead } from "@/lib/onboarding/linkToLead";
import { and, desc, eq, inArray, isNull, notInArray } from "drizzle-orm";

import { db } from "@/lib/db/index";
import {
  dealerOnboardingApplications,
  leads,
  whatsappOnboardingSessions,
  whatsappOperators,
} from "@/lib/db/schema";
import { notifyOnboardingChatStarted } from "@/lib/notifications/events";

import {
  PLACEHOLDER_COMPANY,
  askCompanyType,
  runConsoleTurn,
  runCustomerTurn,
  resumeDraft,
  runOnboardingStates,
  saveLadderPosition,
  startOperatorCustomerFlow,
} from "./orchestrator";
import { getDealerDraft, loadApplication, resolveHouseDealer, resolvePushedCustomerDealer } from "./customer-lead";
import {
  MY_LEAD_IDS_CAP,
  MY_LEADS_PAGE_SIZE,
  kycStageLabel,
  listOperatorLeads,
  maskMobile,
  operatorLeadCard,
  operatorOwnsLead,
} from "./operator-leads";
import { findActiveDealerByMobile, type PushTargetDealer } from "@/lib/leads/dealerByMobile";
import {
  DealerCheckError,
  eligibleDealersForStaff,
  kindForSalespersonPick,
  parseDealerFixRowId,
  pickOutcome,
  resubmitDealer,
} from "@/lib/leads/dealer-assignment";
import {
  NO_ACTIVE_DEALER_MESSAGE,
  OPERATOR_DEALER_SKIP_ID,
  parseOperatorDealerAnswer,
} from "@/lib/leads/pushToDealer";
import { creditLeadToExecutive } from "@/lib/trontek/direct";
import { trontekOperator } from "@/lib/trontek/whatsappTeam";
import { ensureExecutiveUser } from "@/lib/trontek/executiveOptions";
import { resolveWhatsAppDealer } from "./dealer-identity";
import { getAdapter } from "./index";
import { parseLeadAction, type LeadActionKey } from "./leadActionButton";
import { leadStateHandler } from "./lead-states";
import { INITIATOR_ACTIONS, handleLeadAction } from "./leadActionReply";
import type { WhatsAppOperator } from "./operator-identity";
import { toWaPhone } from "./operator-identity";
import {
  type Ctx,
  type SessionRow,
  attachInboundToSession,
  loadSession,
  mergeContext,
  reply,
  replyList,
  setSession,
} from "./session-store";
import type { InboundEvent, ListRow } from "./types";
import type { StaffAiAccess } from "@/lib/staff-ai/access";
import { OP_AI_STATE, entersAssistantChat, isAssistantTap, isHello, routeStaffMessage } from "@/lib/staff-ai/rules";

// A dealer file is done (from the operator's point of view) once it reaches one
// of these. The operator is then bounced back to their menu to start the next.
const TERMINAL_FILE_STATES = new Set(["SUBMITTED", "REJECTED"]);

// Escapes back to the operator menu. Deliberately includes the global stop words
// (stop/end/exit): in operator mode those must NOT reach handleStop(), which
// wipes ctx.docs/answers on the row it is given — catastrophic mid-file.
const OP_ESCAPE = /^(hi+|hey+|hello+|helo|hii+|menu|start|home|back|#|namaste|stop|end|exit|restart)$/i;

const OP_MENU_ROWS: ListRow[] = [
  {
    id: "op_new_dealer",
    title: "🆕 New Dealer",
    description: "Start onboarding a new dealer",
  },
  {
    id: "op_open_files",
    title: "📂 Open Files",
    description: "Resume a dealer you started",
  },
  // ID 33: a customer's KYC, for an onboarded dealer or the iTarang house.
  {
    id: "op_customer_kyc",
    title: "👤 Customer KYC",
    description: "Start a customer's KYC for a dealer",
  },
  // 20 Nov — the customer leads this number started, with their information.
  {
    id: "op_my_leads",
    title: "📋 My Leads",
    description: "Customers you started",
  },
  {
    id: "op_help",
    title: "❓ Help",
    description: "How this works",
  },
];

// One WhatsApp number — only on the menu of a number whose AI switch is on.
const AI_ROW_ID = "op_ai";
const AI_ROW: ListRow = {
  id: AI_ROW_ID,
  title: "🤖 AI Assistant",
  description: "Your leads, calls, visits and quotations",
};
const AI_LINK_ROW: ListRow = { ...AI_ROW, description: "Link this number once to use it" };

const DEALER_CONSOLE_ROW: ListRow = {
  id: "op_my_console",
  title: "🏪 My Dealer Console",
  description: "Your own dealer account",
};

const FILE_MENU_ROWS: ListRow[] = [
  {
    id: "opf_continue",
    title: "▶️ Continue",
    description: "Keep collecting for this dealer",
  },
  {
    id: "opf_invite",
    title: "📲 Invite Dealer",
    description: "Let the dealer upload from their own WhatsApp",
  },
  {
    id: "opf_restart",
    title: "♻️ Start Over",
    description: "Clear this file and begin again",
  },
  {
    id: "opf_close",
    title: "⬅️ Back to Menu",
    description: "Park this file for later",
  },
];

const PICK_PAGE_SIZE = 9;

// ── Public entry point ──────────────────────────────────────────────────────

/**
 * One turn for an allowlisted internal operator. `hub` is their `operator_hub`
 * session row (see getOrCreateSession in orchestrator.ts).
 */
export async function runOperatorTurn(
  hub: SessionRow,
  event: InboundEvent,
  operator: WhatsAppOperator,
): Promise<void> {
  await runOperatorTurnInner(hub, event, operator);
  // 20 Nov — remember any customer lead this turn created or touched, so
  // "My Leads" finds it later (a Skip / house-kept lead has no other trace).
  const leadId = await rememberCustomerLead(hub.id);
  // 22 Dec 2026 — a Trontek sales executive's number: the customer file is
  // credited to them (and so viewed by their manager). The first credit stands.
  if (leadId) await creditTrontekLead(operator.id, leadId);
}

/** Give a Trontek executive's number its users row (made if missing). Null when that fails. */
async function linkTrontekNumber(operatorId: string, executiveId: string): Promise<string | null> {
  try {
    if (!(await ensureExecutiveUser(executiveId))) return null;
    await db
      .update(whatsappOperators)
      .set({ user_id: executiveId })
      .where(and(eq(whatsappOperators.id, operatorId), isNull(whatsappOperators.user_id)));
    return executiveId;
  } catch (err) {
    console.warn("[WhatsApp/operator] Trontek link failed", err instanceof Error ? err.message : String(err));
    return null;
  }
}

async function creditTrontekLead(operatorId: string, leadId: string): Promise<void> {
  try {
    const trontek = await trontekOperator(operatorId);
    if (trontek) await creditLeadToExecutive(leadId, trontek.executiveId);
  } catch (err) {
    console.warn("[WhatsApp/operator] Trontek credit failed", err instanceof Error ? err.message : String(err));
  }
}

/** The customer lead this turn is on, if any (remembered in My Leads). */
async function rememberCustomerLead(hubId: string): Promise<string | null> {
  try {
    const fresh = await loadSession(hubId);
    const ctx = (fresh?.context ?? {}) as Ctx;
    const leadId = ctx.lead?.leadId;
    if (!leadId || !ctx.op) return null;
    const list = ctx.op.myLeadIds ?? [];
    if (list[list.length - 1] === leadId) return leadId;
    await mergeContext(fresh, (c) => {
      if (!c.op) return;
      const next = (c.op.myLeadIds ?? []).filter((id) => id !== leadId);
      next.push(leadId);
      c.op.myLeadIds = next.slice(-MY_LEAD_IDS_CAP);
    });
    return leadId;
  } catch (err) {
    console.warn("[WhatsApp/operator] remember lead failed", err instanceof Error ? err.message : String(err));
    return null;
  }
}

async function runOperatorTurnInner(
  hub: SessionRow,
  event: InboundEvent,
  known: WhatsAppOperator,
): Promise<void> {
  try {
    // E-411 — inside the try: if this can't be answered, the turn fails with an
    // apology rather than treating a Trontek salesperson as iTarang's.
    const trontek = await trontekOperator(known.id);
    if (trontek && !trontek.active) {
      return await reply(hub, "Your Trontek WhatsApp access is switched off. Please contact your manager.");
    }
    // 22 Dec 2026: otherwise exactly an iTarang salesperson's flow (their own dealers
    // come from Account ownership, via whatsapp_operators.user_id = the executive).
    // A number added before that link existed has no user_id: link it now, so
    // "Customer KYC" lists the dealers the Sales Head made this executive owner of.
    const operator: WhatsAppOperator =
      trontek && !known.userId ? { ...known, userId: await linkTrontekNumber(known.id, trontek.executiveId) } : known;
    const ctx = (hub.context ?? {}) as Ctx;
    const text = (event.text ?? "").trim();
    const isEscape = event.type === "text" && OP_ESCAPE.test(text);

    // One WhatsApp number — an ISR / ASM whose AI switch is on (staff-ai/access.ts).
    // "off" for everyone else, and then nothing below differs from before.
    const ai = await staffAi(operator, event.waPhone);
    // The AI's own buttons (Confirm, a lead, a visit) work even while a file is open.
    if (ai.kind === "on" && isAssistantTap(event) && (await runAi(event))) return;
    if (ai.kind !== "off" && event.type === "interactive" && text === AI_ROW_ID) {
      return await onAiRow(hub, ai);
    }
    const toAi =
      ai.kind === "on" &&
      !isEscape &&
      routeStaffMessage(event, {
        state: hub.current_state,
        customerKyc: ctx.flow === "customer",
        inDealerConsole: Boolean(ctx.op?.inDealerConsole),
      }) === "assistant";

    // E-390 — the operator tapped a dealer in the "admin rejected the dealer"
    // message. Works from any state: it answers that message, not the menu.
    const fix = parseDealerFixRowId(text);
    if (fix) return await onDealerFix(hub, operator, fix);

    // 23 Nov 2026 (Battery Pool) — "View offers" / "Accept offer" on a file
    // this salesperson sent in. Works from any state; handleLeadAction checks
    // the number is the file's initiator and moves the hub into the offer step.
    // 22 Dec 2026: also the Sales Head's co-borrower ("Add now") and document
    // ("Send here") requests on a file they sent in.
    const press = parseLeadAction(text);
    // 2 Jan 2027: and every button on a file of their OWN dealership (lender,
    // battery, payment received …), when this staff number is also its dealer.
    const ownDealer = press ? await ownDealerOfLead(hub, event.waPhone, press.leadId) : null;
    if (press && (ownDealer || INITIATOR_ACTIONS.has(press.action))) {
      await handleLeadAction(hub, event);
      await settleAfterFileTap(hub, press.action, ctx, ownDealer ? operator.id : null);
      return;
    }

    // 22 Dec 2026: a request that arrived after the 24-hour window was parked
    // behind a template; their reply re-opened the window, so deliver it now
    // (with its buttons). Same as the customer and dealer chats (orchestrator).
    // A photo or file belongs to whatever the operator is doing now: keep the
    // prompt parked until they next type or tap.
    // A question for the AI is still answered after it, not swallowed.
    if ((event.type === "text" || event.type === "interactive") && (await replayParked(hub)) && !toAi) return;

    if (toAi) {
      if (entersAssistantChat(event, hub.current_state)) {
        await setSession(hub.id, { current_state: OP_AI_STATE });
      }
      if (await runAi(event)) return;
    }

    // The operator is browsing their OWN dealer console (only possible when
    // their number is also an approved dealer). Hand the message straight over,
    // and let an escape word bring them back to the operator menu.
    if (ctx.op?.inDealerConsole && !isEscape) {
      const dealer = await resolveOwnDealer(hub, event.waPhone);
      if (dealer) return await runConsoleTurn(hub, event, dealer);
    }

    if (isEscape) {
      if (hub.current_state === "OP_FILE_ACTIVE" && ctx.op?.openFileSessionId) {
        return await showFileMenu(hub, operator);
      }
      return await showOperatorMenu(hub, operator, isHello(text));
    }

    // ID 33: a customer KYC the operator started runs the customer lead flow
    // on the hub itself (DC_LEAD_* and journey states). Escapes above still
    // win and bring the operator back to the menu.
    if (ctx.flow === "customer" && !hub.current_state.startsWith("OP_")) {
      return await runCustomerTurn(hub, event);
    }

    switch (hub.current_state) {
      case "OP_MENU":
      case OP_AI_STATE:
        return await onMenuChoice(hub, event, operator);
      case "OP_CUST_DEALER":
        return await onCustomerDealer(hub, event, operator);
      case "OP_CUST_DEALER_PICK":
        return await onCustomerDealerPick(hub, event, operator);
      case "OP_NEW_PHONE":
        return await onNewDealerPhone(hub, event, operator);
      case "OP_NEW_NAME":
        return await onNewDealerName(hub, event, operator);
      case "OP_PICK_DEALER":
        return await onPickDealer(hub, event, operator);
      case "OP_FILE_MENU":
        return await onFileMenuChoice(hub, event, operator);
      case "OP_FILE_HANDED_OFF":
        return await onHandedOffChoice(hub, event, operator);
      case "OP_FILE_ACTIVE":
        return await delegateToFile(hub, event, operator);
      case "OP_MY_LEADS":
        return await onMyLeadsPick(hub, event, operator);
      case "OP_LEAD_VIEW":
        return await onLeadViewChoice(hub, event, operator);
      default:
        // Any leftover state (including a pre-E-214 dealer state, if this number
        // used to onboard as a dealer) drops back to the operator menu.
        return await showOperatorMenu(hub, operator);
    }
  } catch (err) {
    console.error("[WhatsApp/operator] turn failed:", err);
    await reply(
      hub,
      "Sorry, something went wrong on our side. Please try again in a moment.",
    );
  }
}

// ── AI Assistant on this number (src/lib/staff-ai) ──────────────────────────
// Imported lazily: a fault in the Assistant must never stop dealer onboarding.

async function staffAi(operator: WhatsAppOperator, waPhone: string): Promise<StaffAiAccess> {
  try {
    const { staffAiAccess } = await import("@/lib/staff-ai/access");
    return await staffAiAccess({ id: operator.id, waPhone });
  } catch (err) {
    console.error("[WhatsApp/operator] AI access check failed:", err);
    return { kind: "off" };
  }
}

/** True when the Assistant took the message. */
async function runAi(event: InboundEvent): Promise<boolean> {
  const { runAssistantTurn } = await import("@/lib/staff-ai/run");
  return await runAssistantTurn(event);
}

/** The menu's AI Assistant row. */
async function onAiRow(hub: SessionRow, ai: StaffAiAccess): Promise<void> {
  const ctx = (hub.context ?? {}) as Ctx;
  // Tapped on an old menu while a file is open: never leave the file silently.
  if (ctx.op?.openFileSessionId || ctx.flow === "customer" || ctx.op?.inDealerConsole) {
    return await reply(hub, "Send *menu* to go back to the main menu first, then tap *AI Assistant*. Your work here stays saved.");
  }
  if (ai.kind !== "on") {
    return await reply(
      hub,
      "🤖 To use the AI Assistant, link this number once: open the CRM → Settings → Link WhatsApp, get a code and send it here.",
    );
  }
  await setSession(hub.id, { current_state: OP_AI_STATE });
  await reply(
    hub,
    "🤖 *AI Assistant*\n\nType or say what you need, for example:\n" +
      "• show my hot leads\n• log a call\n" +
      (ai.user.role === "asm" ? "• aaj ka plan\n" : "") +
      "\nSend *menu* to go back.",
  );
}

/** Deliver a parked prompt and reset the nudge budget. True when this turn's reply was that prompt. */
async function replayParked(hub: SessionRow): Promise<boolean> {
  try {
    const { replayParkedPrompt, onInboundResetNudges } = await import("./outbound");
    await onInboundResetNudges(hub.id);
    if (!hub.pending_prompt) return false;
    return await replayParkedPrompt(await loadSession(hub.id));
  } catch (err) {
    console.error("[WhatsApp/operator] parked-prompt replay failed:", err);
    return false;
  }
}

// ── Menu ────────────────────────────────────────────────────────────────────

async function showOperatorMenu(
  hub: SessionRow,
  operator: WhatsAppOperator,
  /** They said hello: a phone that is both staff and dealer is asked which account. */
  hello = false,
): Promise<void> {
  const openCount = await countOpenFiles(operator.id);
  const rows = [...OP_MENU_ROWS];
  const ai = await staffAi(operator, hub.wa_phone);
  if (ai.kind !== "off") rows.splice(rows.length - 1, 0, ai.kind === "on" ? AI_ROW : AI_LINK_ROW);

  // Only offer the dealer console when this number really is an approved dealer
  // — otherwise the operator gate would have locked them out of their own shop.
  const ownDealer = await resolveWhatsAppDealer(hub.wa_phone).catch(() => null);
  if (ownDealer?.dealerUserId) rows.push(DEALER_CONSOLE_ROW);

  // Leaving a customer KYC mid-way: remember the exact step, so My Leads ›
  // Continue picks it up there instead of at the start of that step.
  if (((hub.context ?? {}) as Ctx).flow === "customer") await saveLadderPosition(hub);

  await mergeContext(hub, (ctx) => {
    ctx.op = { ...(ctx.op ?? {}), operatorId: operator.id };
    ctx.op.openFileSessionId = undefined;
    ctx.op.openApplicationId = undefined;
    ctx.op.draft = undefined;
    ctx.op.pickPage = 0;
    ctx.op.inDealerConsole = false;
    // ID 33: leaving a customer KYC — the lead (if created) stays as a draft
    // with its dealer; only the chat pointer is dropped.
    ctx.op.customerDealer = undefined;
    ctx.op.dealerAskRetried = undefined;
    ctx.op.viewLeadId = undefined;
    ctx.flow = undefined;
    ctx.lead = undefined;
  });
  await setSession(hub.id, {
    current_state: "OP_MENU",
    application_id: null,
    expected_document_type: null,
    detected_company_type: null,
    session_status: "active",
  });

  if (hello && ai.kind === "on" && ownDealer?.dealerUserId) {
    return await reply(
      await loadSession(hub.id),
      `👋 Hi *${operator.displayName}*!\n\nThis phone has two accounts. Which one do you want?`,
      [
        { id: "op_acc_staff", title: "iTarang staff" },
        { id: DEALER_CONSOLE_ROW.id, title: "My dealer account" },
      ],
    );
  }

  const summary = openCount
    ? `You have *${openCount}* open dealer file${openCount === 1 ? "" : "s"}.`
    : "No open dealer files right now.";

  await replyList(
    await loadSession(hub.id),
    `👋 Hi *${operator.displayName}*!\n\n${summary}\n\nWhat would you like to do?${ai.kind === "on" ? " You can also just type a question for the AI Assistant." : ""}`,
    "Choose",
    rows,
  );
}

async function onMenuChoice(
  hub: SessionRow,
  event: InboundEvent,
  operator: WhatsAppOperator,
): Promise<void> {
  const choice = (event.text ?? "").trim().toLowerCase();

  if (choice === "op_new_dealer" || /^(new|1)$/.test(choice)) {
    await setSession(hub.id, { current_state: "OP_NEW_PHONE" });
    return await reply(
      await loadSession(hub.id),
      "🆕 *New dealer*\n\nWhat is the dealer's own WhatsApp number? " +
        "Credentials and, if you hand the file over, the document requests go there.\n\n" +
        "Send the 10-digit mobile number.",
    );
  }

  if (choice === "op_open_files" || /^(open|drafts?|2)$/.test(choice)) {
    return await showOpenFiles(hub, operator, 0);
  }

  if (choice === "op_customer_kyc" || /^(customer|kyc)$/.test(choice)) {
    return await askCustomerDealer(hub, operator);
  }

  if (choice === "op_my_leads" || /^(my\s*)?leads?$/.test(choice)) {
    return await showMyLeads(hub, operator, 0);
  }

  if (choice === "op_my_console") {
    const dealer = await resolveOwnDealer(hub, hub.wa_phone);
    if (!dealer) {
      await reply(hub, "This number isn't linked to an active dealer account.");
      return await showOperatorMenu(hub, operator);
    }
    await mergeContext(hub, (ctx) => {
      ctx.op = { ...(ctx.op ?? {}), operatorId: operator.id };
      ctx.op.inDealerConsole = true;
    });
    await reply(
      hub,
      "Switching to your *dealer console*. Type *menu* any time to come back to onboarding.",
    );
    return await runConsoleTurn(await loadSession(hub.id), event, dealer);
  }

  if (choice === "op_help" || /^(help|3)$/.test(choice)) {
    await reply(hub, helpText(operator, (await staffAi(operator, hub.wa_phone)).kind === "on"));
    return await showOperatorMenu(hub, operator);
  }

  return await showOperatorMenu(hub, operator);
}

function helpText(operator: WhatsAppOperator, ai: boolean): string {
  void operator; // 22 Dec 2026: Trontek's salespeople get iTarang's menu and words.
  return (
    "*How onboarding over WhatsApp works*\n\n" +
    "1️⃣ *New Dealer* — give me the dealer's own WhatsApp number and name. " +
    "I open a fresh file for them.\n" +
    "2️⃣ Send me their documents right here (GST, PAN, bank cheque, Udyam…). " +
    "I read each one and fill the application.\n" +
    "3️⃣ Or tap *Invite Dealer* on the file menu and the dealer uploads from " +
    "their own WhatsApp instead.\n" +
    "4️⃣ When the file is complete I submit it to the Sales Admin, and you go " +
    "straight back to this menu to start the next dealer.\n\n" +
    "You can run as many dealer files as you like from this one number — " +
    "*Open Files* resumes any of them.\n\n" +
    "👤 *Customer KYC* — start a customer's KYC; send the dealer's mobile " +
    "and the lead goes to that dealer, or Skip to keep it with iTarang.\n\n" +
    "📋 *My Leads* — every customer you started from this number, with its " +
    "stage; open one to see its details or continue a draft.\n\n" +
    (ai
      ? "🤖 *AI Assistant* — ask about your leads, calls, visits and quotations. " +
        "With no file open, just type or send a voice note.\n\n"
      : "") +
    "Type *menu* at any point to come back here."
  );
}

// ── ID 33: customer KYC — which dealer is it for? ───────────────────────────

const CUSTOMER_DEALER_QUESTION =
  "👤 *Customer KYC*\n\nWhich dealer is this for? Send the dealer's mobile, or Skip.";

const SKIP_BUTTON = [{ id: OPERATOR_DEALER_SKIP_ID, title: "Skip" }];

async function askCustomerDealer(hub: SessionRow, operator?: WhatsAppOperator): Promise<void> {
  await mergeContext(hub, (ctx) => {
    if (ctx.op) {
      ctx.op.customerDealer = undefined;
      ctx.op.dealerAskRetried = false;
      ctx.op.dealerPickPage = 0;
    }
  });


  // E-390 — Battery Pool diagram 1: the dealers this iTarang salesperson owns
  // (Account ownership). One → tagged automatically; several → pick from a
  // list; none (or no sales person linked to this number) → ask for a mobile.
  if (operator) {
    const owned = await eligibleDealersForStaff(operator.userId).catch(() => [] as PushTargetDealer[]);
    const outcome = pickOutcome(owned.length);
    if (outcome === "auto") {
      return await startWithCustomerDealer(hub, operator, owned[0], {
        reasonKind: kindForSalespersonPick({ eligibleCount: 1, pickedFromOwned: true }),
        candidates: owned,
        note: `🏪 Tagged to *${owned[0].name}* — the dealer you look after. iTarang House confirms the dealer before the file goes to KYC review and a lender.`,
      });
    }
    if (outcome === "pick") return await showCustomerDealerPick(hub, owned, 0);
  }

  await setSession(hub.id, { current_state: "OP_CUST_DEALER" });
  return await reply(await loadSession(hub.id), CUSTOMER_DEALER_QUESTION, SKIP_BUTTON);
}

const DEALER_PICK_PAGE = 7;
const PICK_MOBILE_ID = "opdl_mobile";
const PICK_MORE_ID = "opdl_more";

/** E-390 — "Which dealer is this for?" as a list of the dealers the operator owns (or a shared number matches). */
async function showCustomerDealerPick(hub: SessionRow, dealers: PushTargetDealer[], page: number): Promise<void> {
  const start = page * DEALER_PICK_PAGE;
  const slice = dealers.slice(start, start + DEALER_PICK_PAGE);
  if (!slice.length && page > 0) return await showCustomerDealerPick(hub, dealers, 0);
  const rows: ListRow[] = slice.map((d) => ({
    id: `opdl_${d.dealerId}`,
    title: truncate(d.name, 24),
    description: d.financeEnabled ? "Finance + cash" : "Cash only",
  }));
  if (start + DEALER_PICK_PAGE < dealers.length) rows.push({ id: PICK_MORE_ID, title: "➡️ More", description: "Next page" });
  rows.push({ id: PICK_MOBILE_ID, title: "📱 Other dealer", description: "Type the dealer's mobile" });
  rows.push({ id: OPERATOR_DEALER_SKIP_ID, title: "⏭️ Skip", description: "Keep with iTarang House" });
  await mergeContext(hub, (ctx) => {
    if (ctx.op) ctx.op.dealerPickPage = page;
  });
  await setSession(hub.id, { current_state: "OP_CUST_DEALER_PICK" });
  await replyList(
    await loadSession(hub.id),
    "👤 *Customer KYC*\n\nWhich dealer is this customer for? Pick one of your dealers.",
    "Pick dealer",
    rows,
  );
}

async function onCustomerDealerPick(hub: SessionRow, event: InboundEvent, operator: WhatsAppOperator): Promise<void> {
  const choice = (event.text ?? "").trim();
  const ctx = (hub.context ?? {}) as Ctx;
  const owned = await eligibleDealersForStaff(operator.userId).catch(() => [] as PushTargetDealer[]);

  if (choice === PICK_MORE_ID) return await showCustomerDealerPick(hub, owned, (ctx.op?.dealerPickPage ?? 0) + 1);
  if (choice === PICK_MOBILE_ID) {
    await setSession(hub.id, { current_state: "OP_CUST_DEALER" });
    return await reply(await loadSession(hub.id), "Send the dealer's 10-digit mobile, or Skip.", SKIP_BUTTON);
  }
  if (choice === OPERATOR_DEALER_SKIP_ID) {
    await setSession(hub.id, { current_state: "OP_CUST_DEALER" });
    return await onCustomerDealer(await loadSession(hub.id), event, operator);
  }
  if (choice.startsWith("opdl_")) {
    const code = choice.slice("opdl_".length);
    const fromOwned = owned.find((d) => d.dealerId === code);
    // A shared-number list (ambiguous mobile) is not "owned" — re-resolve it.
    const target = fromOwned ?? (await findDealerForPick(code));
    if (target) {
      return await startWithCustomerDealer(hub, operator, target, {
        reasonKind: kindForSalespersonPick({ eligibleCount: owned.length, pickedFromOwned: !!fromOwned }),
        candidates: fromOwned ? owned : [],
      });
    }
  }
  // Anything else: show the list again.
  if (owned.length) return await showCustomerDealerPick(hub, owned, ctx.op?.dealerPickPage ?? 0);
  return await askCustomerDealer(hub);
}

async function findDealerForPick(code: string): Promise<PushTargetDealer | null> {
  const { findActiveDealerById } = await import("@/lib/leads/dealerByMobile");
  return await findActiveDealerById(code);
}

/** Start the customer KYC under the chosen dealer, flagged for the admin's dealer check. */
async function startWithCustomerDealer(
  hub: SessionRow,
  operator: WhatsAppOperator,
  target: PushTargetDealer,
  check: { reasonKind: string; candidates: PushTargetDealer[]; note?: string },
): Promise<void> {
  const picked = {
    dealerCode: target.dealerId,
    name: target.name,
    byUserId: operator.userId,
    byName: operator.displayName,
    check: {
      reasonKind: check.reasonKind,
      candidates: check.candidates.map((d) => ({ dealerId: d.dealerId, name: d.name })),
      waPhone: hub.wa_phone ?? null,
    },
  };
  const dealer = await resolvePushedCustomerDealer(picked);
  if (!dealer) {
    await reply(hub, `Sorry, ${target.name} can't take this customer right now. Send another dealer's mobile, or Skip.`, SKIP_BUTTON);
    await setSession(hub.id, { current_state: "OP_CUST_DEALER" });
    return;
  }
  await mergeContext(hub, (c) => {
    c.op = { ...(c.op ?? { operatorId: operator.id }), customerDealer: picked, dealerAskRetried: undefined };
  });
  if (check.note) await reply(hub, check.note);
  if (!dealer.financeEnabled) {
    await reply(hub, `ℹ️ ${dealer.dealerName} is not enabled for finance leads — only *cash* is offered for this customer.`);
  }
  return await startOperatorCustomerFlow(await loadSession(hub.id), dealer);
}

/** E-390 — the operator re-picks the dealer after iTarang House rejected it. */
async function onDealerFix(
  hub: SessionRow,
  operator: WhatsAppOperator,
  fix: { reviewId: string; dealerId: string },
): Promise<void> {
  const { leadDealerReviews } = await import("@/lib/db/schema");
  const [review] = await db
    .select({ lead_id: leadDealerReviews.lead_id, initiator: leadDealerReviews.initiator_wa_phone })
    .from(leadDealerReviews)
    .where(eq(leadDealerReviews.id, fix.reviewId))
    .limit(1);
  // Only the operator who started the file may answer for it.
  if (!review || review.initiator !== hub.wa_phone) {
    return await reply(hub, "That dealer list isn't for you, or it is out of date.");
  }
  try {
    const r = await resubmitDealer({
      leadId: review.lead_id,
      dealerId: fix.dealerId,
      reviewId: fix.reviewId,
      channel: "whatsapp",
      initiator: { userId: operator.userId, name: operator.displayName, waPhone: hub.wa_phone ?? null },
    });
    return await reply(
      hub,
      `✅ Sent back to iTarang House with *${r.dealer.name}*. We'll tell you here once it's confirmed.`,
    );
  } catch (err) {
    const msg = err instanceof DealerCheckError ? err.message : "Sorry, that didn't go through — try again in a moment.";
    return await reply(hub, msg);
  }
}

/**
 * Skip → the house dealer. A mobile of an active onboarded dealer → that
 * dealer (the lead is created under them, audited as a push, and they get a
 * WhatsApp). An unknown / invalid number re-asks ONCE with
 * NO_ACTIVE_DEALER_MESSAGE; a second miss falls back to the house dealer.
 */
async function onCustomerDealer(
  hub: SessionRow,
  event: InboundEvent,
  operator: WhatsAppOperator,
): Promise<void> {
  const answer = parseOperatorDealerAnswer(event.text);
  const ctx = (hub.context ?? {}) as Ctx;

  if (answer.kind === "mobile") {
    const found = await findActiveDealerByMobile(answer.mobile);
    if (found.status === "found") {
      // E-390 — a dealer named by mobile goes to the admin's dealer check.
      const owned = await eligibleDealersForStaff(operator.userId).catch(() => [] as PushTargetDealer[]);
      return await startWithCustomerDealer(hub, operator, found.dealer, {
        reasonKind: kindForSalespersonPick({
          eligibleCount: owned.length,
          pickedFromOwned: owned.some((d) => d.dealerId === found.dealer.dealerId),
        }),
        candidates: owned,
      });
    }
    // E-390 — one number, several dealers: let the operator pick instead of failing.
    if (found.status === "ambiguous" && found.candidates.length) {
      await reply(hub, "That mobile belongs to more than one dealer — pick the right one.");
      return await showCustomerDealerPick(hub, found.candidates, 0);
    }
  }

  if (answer.kind !== "skip" && !ctx.op?.dealerAskRetried) {
    await mergeContext(hub, (c) => {
      if (c.op) c.op.dealerAskRetried = true;
    });
    return await reply(
      hub,
      `${NO_ACTIVE_DEALER_MESSAGE}. Send the dealer's mobile again, or Skip to keep the customer with iTarang.`,
      SKIP_BUTTON,
    );
  }

  // Skip, or a second miss → the house dealer.
  const house = await resolveHouseDealer();
  if (!house) {
    await reply(hub, "Sorry, we can't take new customer leads right now. Please try again later.");
    return await showOperatorMenu(hub, operator);
  }
  await mergeContext(hub, (c) => {
    if (c.op) {
      c.op.customerDealer = undefined;
      c.op.dealerAskRetried = undefined;
    }
  });
  if (answer.kind !== "skip") {
    await reply(hub, `${NO_ACTIVE_DEALER_MESSAGE} — keeping this customer with iTarang.`);
  }
  return await startOperatorCustomerFlow(await loadSession(hub.id), house);
}

// ── 20 Nov: My Leads — the customers this number started ─────────────────────

const MY_LEADS_MORE_ID = "opl_more";
const MY_LEADS_MENU_ID = "opl_menu";
const LEAD_CONTINUE_ID = "oplv_continue";
const LEAD_BACK_ID = "oplv_back";
const LEAD_MENU_ID = "oplv_menu";

function ownerScope(hub: SessionRow, operator: WhatsAppOperator) {
  const ctx = (hub.context ?? {}) as Ctx;
  return { waPhone: hub.wa_phone, userId: operator.userId, ctxLeadIds: ctx.op?.myLeadIds ?? [] };
}

async function showMyLeads(hub: SessionRow, operator: WhatsAppOperator, page: number): Promise<void> {
  const all = await listOperatorLeads(ownerScope(hub, operator));
  if (!all.length) {
    await reply(hub, "📋 You haven't started any customer leads from this number yet. Tap *Customer KYC* to start one.");
    return await showOperatorMenu(hub, operator);
  }
  const start = page * MY_LEADS_PAGE_SIZE;
  if (start >= all.length && page > 0) return await showMyLeads(hub, operator, 0);
  const slice = all.slice(start, start + MY_LEADS_PAGE_SIZE);
  const names = await dealerDisplayNamesFor(slice.map((l) => l.dealerId));

  const rows: ListRow[] = slice.map((l) => ({
    id: `opl_${l.leadId}`,
    title: truncate(l.customerName ?? maskMobile(l.mobile), 24),
    description: truncate(
      `${l.referenceId ?? ""} · ${l.dealerId ? names.get(l.dealerId) ?? l.dealerId : "—"} · ${kycStageLabel(l.kycStatus)}`,
      72,
    ),
  }));
  if (start + MY_LEADS_PAGE_SIZE < all.length) {
    rows.push({ id: MY_LEADS_MORE_ID, title: "➡️ More", description: "Next page" });
  }
  rows.push({ id: MY_LEADS_MENU_ID, title: "⬅️ Menu", description: "Back to the main menu" });

  await mergeContext(hub, (ctx) => {
    ctx.op = { ...(ctx.op ?? { operatorId: operator.id }) };
    ctx.op.myLeadsPage = page;
    ctx.op.viewLeadId = undefined;
  });
  await setSession(hub.id, { current_state: "OP_MY_LEADS" });
  await replyList(
    await loadSession(hub.id),
    `📋 *Your customer leads* (${all.length})\n\nPick one to see its details.`,
    "Open lead",
    rows,
  );
}

async function dealerDisplayNamesFor(codes: Array<string | null>): Promise<Map<string, string>> {
  const { dealerDisplayNames } = await import("@/lib/leads/pushGuards");
  return dealerDisplayNames(codes.filter((c): c is string => !!c));
}

async function onMyLeadsPick(hub: SessionRow, event: InboundEvent, operator: WhatsAppOperator): Promise<void> {
  const choice = (event.text ?? "").trim();
  const ctx = (hub.context ?? {}) as Ctx;
  if (choice === MY_LEADS_MORE_ID) return await showMyLeads(hub, operator, (ctx.op?.myLeadsPage ?? 0) + 1);
  if (choice === MY_LEADS_MENU_ID) return await showOperatorMenu(hub, operator);
  if (choice.startsWith("opl_")) return await showLeadCard(hub, operator, choice.slice("opl_".length));
  return await showMyLeads(hub, operator, ctx.op?.myLeadsPage ?? 0);
}

async function showLeadCard(hub: SessionRow, operator: WhatsAppOperator, leadId: string): Promise<void> {
  // Row ids are typeable — never show a lead this number did not start.
  if (!(await operatorOwnsLead(ownerScope(hub, operator), leadId))) {
    await reply(hub, "That lead isn't one you started from this number.");
    return await showMyLeads(hub, operator, 0);
  }
  const card = await operatorLeadCard(leadId);
  if (!card) {
    await reply(hub, "I couldn't find that lead any more.");
    return await showMyLeads(hub, operator, 0);
  }

  const draft = card.dealerId ? await getDealerDraft(card.dealerId, leadId).catch(() => null) : null;

  await mergeContext(hub, (ctx) => {
    ctx.op = { ...(ctx.op ?? { operatorId: operator.id }) };
    ctx.op.viewLeadId = leadId;
  });
  await setSession(hub.id, { current_state: "OP_LEAD_VIEW" });
  const buttons = draft
    ? [
        { id: LEAD_CONTINUE_ID, title: "▶️ Continue" },
        { id: LEAD_BACK_ID, title: "📋 My Leads" },
        { id: LEAD_MENU_ID, title: "⬅️ Menu" },
      ]
    : [
        { id: LEAD_BACK_ID, title: "📋 My Leads" },
        { id: LEAD_MENU_ID, title: "⬅️ Menu" },
      ];
  await reply(
    await loadSession(hub.id),
    card.body +
      (draft
        ? "\n\nThis lead is still open on WhatsApp — tap *Continue* to pick up where it stopped."
        : "\n\nThis lead has left the WhatsApp capture steps — iTarang keeps you posted here."),
    buttons,
  );
}

async function onLeadViewChoice(hub: SessionRow, event: InboundEvent, operator: WhatsAppOperator): Promise<void> {
  const choice = (event.text ?? "").trim().toLowerCase();
  const ctx = (hub.context ?? {}) as Ctx;
  const leadId = ctx.op?.viewLeadId;
  if (choice === LEAD_MENU_ID) return await showOperatorMenu(hub, operator);
  if (choice === LEAD_BACK_ID || !leadId) return await showMyLeads(hub, operator, ctx.op?.myLeadsPage ?? 0);
  if (choice === LEAD_CONTINUE_ID || /^(continue|resume)$/.test(choice)) {
    return await continueOperatorLead(hub, operator, leadId);
  }
  return await showLeadCard(hub, operator, leadId);
}

/** Resume a still-open draft on the hub, under the dealer the lead is with. */
async function continueOperatorLead(hub: SessionRow, operator: WhatsAppOperator, leadId: string): Promise<void> {
  if (!(await operatorOwnsLead(ownerScope(hub, operator), leadId))) {
    return await showMyLeads(hub, operator, 0);
  }
  const card = await operatorLeadCard(leadId);
  const draft = card?.dealerId ? await getDealerDraft(card.dealerId, leadId).catch(() => null) : null;
  if (!card?.dealerId || !draft) {
    await reply(hub, "This lead can't be continued on WhatsApp any more — it has moved on to review.");
    return await showLeadCard(hub, operator, leadId);
  }

  const house = await resolveHouseDealer();
  const picked =
    house && card.dealerId === house.dealerCode
      ? undefined
      : {
          dealerCode: card.dealerId,
          name: card.dealerName,
          byUserId: operator.userId,
          byName: operator.displayName,
        };
  const dealer = (picked ? await resolvePushedCustomerDealer(picked) : null) ?? house;
  if (!dealer) {
    await reply(hub, "Sorry, we can't continue this lead right now. Please try again later.");
    return await showOperatorMenu(hub, operator);
  }

  await mergeContext(hub, (ctx) => {
    ctx.op = { ...(ctx.op ?? { operatorId: operator.id }) };
    ctx.op.customerDealer = picked;
    ctx.op.viewLeadId = undefined;
    ctx.flow = "customer";
  });
  return await resumeDraft(await loadSession(hub.id), dealer, draft);
}

// ── New dealer file ─────────────────────────────────────────────────────────


async function onNewDealerPhone(
  hub: SessionRow,
  event: InboundEvent,
  operator: WhatsAppOperator,
): Promise<void> {
  const waPhone = toWaPhone(event.text ?? "");
  if (!waPhone) {
    return await reply(
      hub,
      "That doesn't look like a valid mobile number. Send the dealer's 10-digit WhatsApp number.",
    );
  }

  // Don't let an operator start a file on a number that already belongs to a
  // live dealer — that number is already an identity in the system.
  const existingDealer = await resolveWhatsAppDealer(waPhone).catch(() => null);
  if (existingDealer) {
    await reply(
      hub,
      `⚠️ *${waPhone}* is already an active dealer (${existingDealer.dealerName ?? existingDealer.dealerCode}). ` +
        "Send a different number, or type *menu* to go back.",
    );
    return;
  }

  await mergeContext(hub, (ctx) => {
    ctx.op = { ...(ctx.op ?? {}), operatorId: operator.id };
    ctx.op.draft = { dealerWaPhone: waPhone };
  });
  await setSession(hub.id, { current_state: "OP_NEW_NAME" });
  await reply(
    await loadSession(hub.id),
    "Got it. What should I call this dealer? (Owner or shop name — just so you " +
      "can find the file later; the real name comes from their documents.)",
  );
}

async function onNewDealerName(
  hub: SessionRow,
  event: InboundEvent,
  operator: WhatsAppOperator,
): Promise<void> {
  const name = (event.text ?? "").trim();
  if (name.length < 2) {
    return await reply(hub, "Please send a name I can label this file with.");
  }

  const ctx = (hub.context ?? {}) as Ctx;
  const dealerWaPhone = ctx.op?.draft?.dealerWaPhone;
  if (!dealerWaPhone) {
    // Lost the draft (e.g. context wiped) — restart the two questions.
    await setSession(hub.id, { current_state: "OP_NEW_PHONE" });
    return await reply(
      hub,
      "I lost track of that — what is the dealer's WhatsApp number?",
    );
  }

  await openFile(hub, operator, { dealerWaPhone, dealerName: name });
}

/**
 * Create a dealer application + its `operator_file` session and hand control to
 * the ordinary onboarding state machine.
 */
async function openFile(
  hub: SessionRow,
  operator: WhatsAppOperator,
  params: { dealerWaPhone: string; dealerName: string },
): Promise<void> {
  const { dealerWaPhone, dealerName } = params;

  // Reuse rather than duplicate: an operator who re-enters the same number gets
  // the file they already started.
  const existing = await findOpenFileForPhone(operator.id, dealerWaPhone);
  if (existing) {
    await reply(
      hub,
      `You already have an open file for *${dealerWaPhone}* — resuming it.`,
    );
    return await activateFile(hub, existing.session, existing.application, {
      resume: true,
    });
  }

  const application = await db.transaction(async (tx) => {
    const [row] = await tx.insert(dealerOnboardingApplications).values({
      // company_name is NOT NULL; the operator's label is a better placeholder
      // than the generic one and is overwritten once the GST is read.
      company_name: dealerName || PLACEHOLDER_COMPANY,
      owner_name: dealerName || null,
      source: "whatsapp",
      // ALWAYS the dealer's own number — never the operator's. This is the
      // credentials destination and the key resolveWhatsAppDealer() matches on.
      wa_phone: dealerWaPhone,
      onboarding_operator_id: operator.id,
      onboarding_channel: "operator",
      onboarding_status: "draft",
      review_status: "draft",
      agreement_status: "not_generated",
      stamp_status: "pending",
      completion_status: "pending",
    }).returning();
    return row;
  });

  const [fileSession] = await db
    .insert(whatsappOnboardingSessions)
    .values({
      // The OPERATOR's number: every reply for this file goes to them.
      wa_phone: hub.wa_phone,
      wa_contact_name: dealerName,
      provider: getAdapter().provider,
      provider_conversation_id: hub.provider_conversation_id,
      application_id: application.id,
      session_kind: "operator_file",
      operator_id: operator.id,
      parent_session_id: hub.id,
      current_state: "GREETING",
      session_status: "active",
      last_inbound_at: new Date(),
    })
    .returning();

  await db
    .update(dealerOnboardingApplications)
    .set({ wa_operator_session_id: fileSession.id, updated_at: new Date() })
    .where(eq(dealerOnboardingApplications.id, application.id));

  // ID 67 / P1-4: link this onboarding to the dealer's lead by phone.
  await linkOnboardingToLead(application.id);

  // One "chat started" signal per real dealer (the hub greeting fires none).
  await notifyOnboardingChatStarted({
    phone: dealerWaPhone,
    sessionId: fileSession.id,
  }).catch((err) =>
    console.error("[WhatsApp/operator] chat-started notify failed:", err),
  );

  await activateFile(hub, fileSession, application, { resume: false });
}

/** Point the hub at a file row and start/resume the onboarding machine. */
async function activateFile(
  hub: SessionRow,
  fileSession: SessionRow,
  application: { id: string; company_name: string | null; wa_phone: string | null },
  opts: { resume: boolean },
): Promise<void> {
  await mergeContext(hub, (ctx) => {
    ctx.op = { ...(ctx.op ?? {}) } as NonNullable<Ctx["op"]>;
    ctx.op.openFileSessionId = fileSession.id;
    ctx.op.openApplicationId = application.id;
    ctx.op.draft = undefined;
  });
  await setSession(hub.id, {
    current_state: "OP_FILE_ACTIVE",
    application_id: application.id,
  });

  const label = application.company_name || application.wa_phone || "this dealer";
  await reply(
    await loadSession(hub.id),
    opts.resume
      ? `📂 *${label}* is open again. Type *menu* for file options.`
      : `📂 Opened a file for *${label}* (${application.wa_phone}).\n\n` +
          "Send their documents here as you get them. Type *menu* any time for " +
          "file options — including handing the upload over to the dealer.",
  );

  const fresh = await loadSession(fileSession.id);

  // A file that hasn't got past the entry states goes straight to the
  // company-type question. Replaying a greeting there would surface the
  // "are you a customer or a dealer?" chooser — the operator has already told us
  // this is a dealer, and CHOOSE_FLOW is outside the states delegateToFile
  // expects, so the file would stall.
  if (!opts.resume || ENTRY_STATES.has(fresh.current_state)) {
    await askCompanyType(fresh);
    return;
  }

  // Mid-file: a greeting is the one input every remaining state handles —
  // hasOnboardingProgress()/RESUMABLE_STATES turn it into the Resume/Start-Over
  // ask, and the rest simply re-prompt for whatever they were waiting on.
  await runOnboardingStates(fresh, syntheticGreeting(hub));
}

/** File states that predate the dealer-onboarding questions proper. */
const ENTRY_STATES = new Set(["GREETING", "CHOOSE_FLOW", "GENERAL_INFO"]);

/**
 * Clear a dealer file and start it again from the company-type question.
 *
 * Deliberately NOT restartOnboarding(), which ends at onGreeting() → the
 * "are you a customer or a dealer?" entry chooser. An operator has already told
 * us this file is a dealer; sending them through the role ask would be noise and
 * would leave the file in CHOOSE_FLOW, outside the states delegateToFile expects.
 */
async function restartFile(fileSession: SessionRow): Promise<void> {
  await mergeContext(fileSession, (ctx) => {
    ctx.docs = {};
    ctx.answers = {};
    ctx.fieldIndex = 0;
    ctx.skipped = [];
    ctx.attempts = {};
    ctx.resumeState = undefined;
  });
  await setSession(fileSession.id, {
    detected_company_type: null,
    expected_document_type: null,
    session_status: "active",
  });
  await askCompanyType(
    await loadSession(fileSession.id),
    "♻️ Starting this dealer's file again.",
  );
}

/**
 * A synthetic "hi" used to re-prompt a resumed file. It never reaches the
 * provider — only the state handlers read it — but recordInbound() has already
 * stored the operator's real message, so we must NOT reuse its
 * providerMessageId (the UNIQUE index would reject a second insert).
 */
function syntheticGreeting(hub: SessionRow): InboundEvent {
  return {
    providerMessageId: `internal-resume-${hub.id}`,
    waPhone: hub.wa_phone,
    type: "text",
    text: "hi",
    raw: { synthetic: "operator_resume" },
  };
}

// ── Delegation to the dealer-onboarding state machine ───────────────────────

async function delegateToFile(
  hub: SessionRow,
  event: InboundEvent,
  operator: WhatsAppOperator,
): Promise<void> {
  const ctx = (hub.context ?? {}) as Ctx;
  const fileSessionId = ctx.op?.openFileSessionId;
  if (!fileSessionId) return await showOperatorMenu(hub, operator);

  const file = await loadSession(fileSessionId);
  if (!file) return await showOperatorMenu(hub, operator);

  await setSession(file.id, { last_inbound_at: new Date() });
  // Re-attribute the inbound row from the hub to THIS dealer's file, so the
  // admin transcript shows the message on the conversation it belongs to.
  await attachInboundToSession(event.providerMessageId, file.id);
  await runOnboardingStates(file, event);

  // The file may have reached SUBMITTED (or been rejected mid-flow) — in which
  // case SUBMITTED is terminal for THAT DEALER, not for this phone.
  const after = await loadSession(file.id);
  if (after && TERMINAL_FILE_STATES.has(after.current_state)) {
    await closeFile(hub, after, operator);
  }
}

/**
 * A dealer file finished. Park it and return the operator to their menu so they
 * can start the next dealer immediately — this is what replaces the old
 * "SUBMITTED is terminal for this number, forever" behaviour.
 */
async function closeFile(
  hub: SessionRow,
  fileSession: SessionRow,
  operator: WhatsAppOperator,
): Promise<void> {
  const application = await loadApplication(fileSession.application_id);
  const label =
    application?.company_name || application?.wa_phone || "That dealer";

  const submitted = fileSession.current_state === "SUBMITTED";
  const total = await countSubmittedFiles(operator.id);

  await reply(
    hub,
    submitted
      ? `✅ *${label}* has been submitted for review.` +
          (total ? `\n\nThat's *${total}* submitted so far. 👏` : "")
      : `📕 *${label}* is closed.`,
  );

  // Clear the onboarding leftovers off the HUB. The file row keeps its own
  // context untouched — it is the audit trail and the transcript viewer's source.
  await mergeContext(hub, (ctx) => {
    ctx.docs = {};
    ctx.answers = {};
    ctx.fieldIndex = undefined;
    ctx.skipped = [];
    ctx.attempts = {};
    ctx.op = { ...(ctx.op ?? {}), operatorId: operator.id };
    ctx.op.openFileSessionId = undefined;
    ctx.op.openApplicationId = undefined;
  });

  await showOperatorMenu(await loadSession(hub.id), operator);
}

// ── File menu ───────────────────────────────────────────────────────────────

async function showFileMenu(
  hub: SessionRow,
  operator: WhatsAppOperator,
): Promise<void> {
  const ctx = (hub.context ?? {}) as Ctx;
  const application = await loadApplication(ctx.op?.openApplicationId ?? null);
  if (!application) return await showOperatorMenu(hub, operator);

  await setSession(hub.id, { current_state: "OP_FILE_MENU" });
  await replyList(
    await loadSession(hub.id),
    `📂 *${application.company_name || application.wa_phone}*\n` +
      `Dealer WhatsApp: ${application.wa_phone ?? "—"}\n\n` +
      "What next?",
    "File options",
    FILE_MENU_ROWS,
  );
}

async function onFileMenuChoice(
  hub: SessionRow,
  event: InboundEvent,
  operator: WhatsAppOperator,
): Promise<void> {
  const choice = (event.text ?? "").trim().toLowerCase();
  const ctx = (hub.context ?? {}) as Ctx;
  const fileSessionId = ctx.op?.openFileSessionId;
  const applicationId = ctx.op?.openApplicationId;

  if (!fileSessionId || !applicationId) {
    return await showOperatorMenu(hub, operator);
  }

  // Typed fallbacks alongside the list-row ids: an operator on a client that
  // doesn't render interactive lists (or who just prefers typing) must still be
  // able to drive every action. Mirrors onMenuChoice.
  if (choice === "opf_close" || /^(close|park|4)$/.test(choice)) {
    return await showOperatorMenu(hub, operator);
  }

  if (choice === "opf_continue" || /^(continue|resume|1)$/.test(choice)) {
    await setSession(hub.id, { current_state: "OP_FILE_ACTIVE" });
    // NOT `event` — that is the menu tap ("opf_continue"), which a document or
    // field state would try to parse as the operator's answer. Re-prompt instead.
    await runOnboardingStates(
      await loadSession(fileSessionId),
      syntheticGreeting(hub),
    );
    return;
  }

  if (choice === "opf_restart" || /^(restart|start ?over|3)$/.test(choice)) {
    await setSession(hub.id, { current_state: "OP_FILE_ACTIVE" });
    await restartFile(await loadSession(fileSessionId));
    return;
  }

  if (choice === "opf_invite" || /^(invite|handoff|hand ?over|2)$/.test(choice)) {
    const application = await loadApplication(applicationId);
    if (!application?.wa_phone) {
      await reply(hub, "This file has no dealer WhatsApp number to invite.");
      return await showFileMenu(hub, operator);
    }
    const { inviteDealerToApplication } = await import("./operator-handoff");
    const res = await inviteDealerToApplication({
      applicationId,
      dealerWaPhone: application.wa_phone,
      dealerName: application.owner_name || application.company_name || null,
      operatorFileSessionId: fileSessionId,
    });
    if (!res.ok) {
      await reply(
        hub,
        `Couldn't message the dealer (${res.error ?? "unknown error"}). ` +
          "You can keep uploading here instead.",
      );
      return await showFileMenu(hub, operator);
    }
    await setSession(hub.id, { current_state: "OP_FILE_HANDED_OFF" });
    return await replyList(
      await loadSession(hub.id),
      `📲 Invited *${application.wa_phone}* to upload their own documents.\n\n` +
        "I'll keep you posted. You can take the file back any time.",
      "Options",
      [
        {
          id: "opf_takeback",
          title: "↩️ Take Back",
          description: "Upload the documents yourself again",
        },
        {
          id: "opf_close",
          title: "⬅️ Back to Menu",
          description: "Start another dealer",
        },
      ],
    );
  }

  return await showFileMenu(hub, operator);
}

async function onHandedOffChoice(
  hub: SessionRow,
  event: InboundEvent,
  operator: WhatsAppOperator,
): Promise<void> {
  const choice = (event.text ?? "").trim().toLowerCase();
  const ctx = (hub.context ?? {}) as Ctx;

  if (
    (choice === "opf_takeback" || /^(take ?back|takeback|1)$/.test(choice)) &&
    ctx.op?.openApplicationId
  ) {
    await db
      .update(dealerOnboardingApplications)
      .set({ onboarding_channel: "operator", updated_at: new Date() })
      .where(eq(dealerOnboardingApplications.id, ctx.op.openApplicationId));
    await setSession(hub.id, { current_state: "OP_FILE_ACTIVE" });
    return await reply(
      await loadSession(hub.id),
      "↩️ File is back with you. Send the documents here.",
    );
  }

  return await showOperatorMenu(hub, operator);
}

// ── Open-files picker ───────────────────────────────────────────────────────

async function showOpenFiles(
  hub: SessionRow,
  operator: WhatsAppOperator,
  page: number,
): Promise<void> {
  const files = await listOpenFiles(operator.id, page);
  if (files.length === 0) {
    await reply(
      hub,
      page === 0
        ? "No open dealer files yet. Tap *New Dealer* to start one."
        : "That's all of them.",
    );
    return await showOperatorMenu(hub, operator);
  }

  const rows: ListRow[] = files.map((f) => ({
    id: `opfile_${f.sessionId}`,
    title: truncate(f.label, 24),
    description: truncate(
      `${f.dealerPhone ?? "—"} · ${stateLabel(f.state)}`,
      72,
    ),
  }));
  if (files.length === PICK_PAGE_SIZE) {
    rows.push({ id: "opfile_more", title: "➡️ More", description: "Next page" });
  }

  await mergeContext(hub, (ctx) => {
    ctx.op = { ...(ctx.op ?? {}), operatorId: operator.id };
    ctx.op.pickPage = page;
  });
  await setSession(hub.id, { current_state: "OP_PICK_DEALER" });
  await replyList(
    await loadSession(hub.id),
    "📂 *Your open dealer files*",
    "Pick a dealer",
    rows,
  );
}

async function onPickDealer(
  hub: SessionRow,
  event: InboundEvent,
  operator: WhatsAppOperator,
): Promise<void> {
  const choice = (event.text ?? "").trim();
  const ctx = (hub.context ?? {}) as Ctx;

  if (choice === "opfile_more") {
    return await showOpenFiles(hub, operator, (ctx.op?.pickPage ?? 0) + 1);
  }
  if (!choice.startsWith("opfile_")) {
    return await showOpenFiles(hub, operator, ctx.op?.pickPage ?? 0);
  }

  const sessionId = choice.slice("opfile_".length);
  const fileSession = await loadSession(sessionId);
  // Ownership check: never resume another operator's file from a guessed id.
  if (
    !fileSession ||
    fileSession.operator_id !== operator.id ||
    fileSession.session_kind !== "operator_file"
  ) {
    await reply(hub, "That file isn't available.");
    return await showOperatorMenu(hub, operator);
  }

  const application = await loadApplication(fileSession.application_id);
  if (!application) {
    await reply(hub, "That file's application is missing.");
    return await showOperatorMenu(hub, operator);
  }

  await activateFile(hub, fileSession, application, { resume: true });
}

// ── Queries ─────────────────────────────────────────────────────────────────

type OpenFile = {
  sessionId: string;
  applicationId: string;
  label: string;
  dealerPhone: string | null;
  state: string;
};

async function listOpenFiles(
  operatorId: string,
  page: number,
): Promise<OpenFile[]> {
  const rows = await db
    .select({
      sessionId: whatsappOnboardingSessions.id,
      state: whatsappOnboardingSessions.current_state,
      applicationId: dealerOnboardingApplications.id,
      companyName: dealerOnboardingApplications.company_name,
      ownerName: dealerOnboardingApplications.owner_name,
      dealerPhone: dealerOnboardingApplications.wa_phone,
    })
    .from(whatsappOnboardingSessions)
    .innerJoin(
      dealerOnboardingApplications,
      eq(
        dealerOnboardingApplications.id,
        whatsappOnboardingSessions.application_id,
      ),
    )
    .where(
      and(
        eq(whatsappOnboardingSessions.operator_id, operatorId),
        eq(whatsappOnboardingSessions.session_kind, "operator_file"),
        notTerminal(),
      ),
    )
    .orderBy(desc(whatsappOnboardingSessions.updated_at))
    .limit(PICK_PAGE_SIZE)
    .offset(page * PICK_PAGE_SIZE);

  return rows.map((r) => ({
    sessionId: r.sessionId,
    applicationId: r.applicationId,
    label: r.companyName || r.ownerName || r.dealerPhone || "Unnamed dealer",
    dealerPhone: r.dealerPhone,
    state: r.state,
  }));
}

/** Files the operator can still work on — i.e. not already submitted/rejected. */
function notTerminal() {
  return notInArray(whatsappOnboardingSessions.current_state, [
    ...TERMINAL_FILE_STATES,
  ]);
}

async function countOpenFiles(operatorId: string): Promise<number> {
  const rows = await db
    .select({ id: whatsappOnboardingSessions.id })
    .from(whatsappOnboardingSessions)
    .where(
      and(
        eq(whatsappOnboardingSessions.operator_id, operatorId),
        eq(whatsappOnboardingSessions.session_kind, "operator_file"),
        notTerminal(),
      ),
    );
  return rows.length;
}

async function countSubmittedFiles(operatorId: string): Promise<number> {
  const rows = await db
    .select({ id: dealerOnboardingApplications.id })
    .from(dealerOnboardingApplications)
    .where(
      and(
        eq(dealerOnboardingApplications.onboarding_operator_id, operatorId),
        inArray(dealerOnboardingApplications.onboarding_status, [
          "submitted",
          "approved",
        ]),
      ),
    );
  return rows.length;
}

async function findOpenFileForPhone(
  operatorId: string,
  dealerWaPhone: string,
): Promise<{
  session: SessionRow;
  application: {
    id: string;
    company_name: string | null;
    wa_phone: string | null;
  };
} | null> {
  const [row] = await db
    .select({
      session: whatsappOnboardingSessions,
      applicationId: dealerOnboardingApplications.id,
      companyName: dealerOnboardingApplications.company_name,
      appPhone: dealerOnboardingApplications.wa_phone,
    })
    .from(whatsappOnboardingSessions)
    .innerJoin(
      dealerOnboardingApplications,
      eq(
        dealerOnboardingApplications.id,
        whatsappOnboardingSessions.application_id,
      ),
    )
    .where(
      and(
        eq(whatsappOnboardingSessions.operator_id, operatorId),
        eq(whatsappOnboardingSessions.session_kind, "operator_file"),
        eq(dealerOnboardingApplications.wa_phone, dealerWaPhone),
        notTerminal(),
      ),
    )
    .orderBy(desc(whatsappOnboardingSessions.created_at))
    .limit(1);

  if (!row) return null;
  return {
    session: row.session,
    application: {
      id: row.applicationId,
      company_name: row.companyName,
      wa_phone: row.appPhone,
    },
  };
}

/**
 * The operator's OWN dealer account, when their number happens to be an approved
 * dealer too. Without this they'd be locked out of their shop by the operator
 * gate, which returns before the dealer-console gates in runTurn.
 *
 * Resolved from the PHONE only — deliberately never from hub.application_id.
 * That column is the "currently-open dealer FILE" pointer, so reading it here
 * would drop the operator into someone else's console the moment a dealer they
 * onboarded got approved, and let them create leads against a dealer they don't
 * own. Same trap the gate placement in runTurn guards against.
 */
async function resolveOwnDealer(hub: SessionRow, waPhone: string) {
  const own = await resolveWhatsAppDealer(waPhone).catch(() => null);
  if (!own?.dealerUserId) return null;
  return {
    dealerCode: own.dealerCode,
    uploaderId: own.dealerUserId,
    dealerName: own.dealerName || hub.wa_contact_name || "there",
    financeEnabled: own.financeEnabled,
  };
}

/** The operator's own dealership, when it is the one this lead belongs to. */
async function ownDealerOfLead(hub: SessionRow, waPhone: string, leadId: string) {
  const own = await resolveOwnDealer(hub, waPhone);
  if (!own) return null;
  const [lead] = await db.select({ dealerId: leads.dealer_id }).from(leads).where(eq(leads.id, leadId)).limit(1);
  return lead?.dealerId === own.dealerCode ? own : null;
}

/** Buttons that are answered on the spot and open no step. */
const ANSWER_ONLY: ReadonlySet<LeadActionKey> = new Set<LeadActionKey>(["cb_later", "pay_ok", "pay_no"]);

/**
 * Where the chat stands after a button on a customer's file. A step that opened
 * on a file of their own dealership runs in their dealer console, so each answer
 * uses that dealer's stock, lenders and wallet. When no step opened, the chat
 * goes back to the file it was on: the next photo must not land on this one.
 */
async function settleAfterFileTap(hub: SessionRow, action: LeadActionKey, before: Ctx, ownFileOperatorId: string | null): Promise<void> {
  const state = (await loadSession(hub.id)).current_state;
  const noStep =
    ANSWER_ONLY.has(action) || (state === hub.current_state && !leadStateHandler(state));
  if (noStep) {
    return await mergeContext(hub, (c) => {
      c.flow = before.flow;
      c.lead = before.lead;
    });
  }
  if (!ownFileOperatorId || state.startsWith("OP_")) return;
  await mergeContext(hub, (c) => {
    c.flow = undefined;
    c.op = { ...(c.op ?? {}), operatorId: ownFileOperatorId, inDealerConsole: true };
  });
}

// ── Misc ────────────────────────────────────────────────────────────────────

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function stateLabel(state: string): string {
  switch (state) {
    case "GREETING":
    case "CHOOSE_FLOW":
      return "not started";
    case "ASK_COMPANY_TYPE":
      return "company type";
    case "ASK_UPLOAD_MODE":
    case "COLLECTING_DOC":
      return "collecting documents";
    case "ASK_FINANCE":
    case "ASK_FIELD":
      return "answering questions";
    case "CONFIRM_SIGNER":
    case "ASK_SIGNER_CHOICE":
    case "ASK_SIGNER_FIELD":
      return "confirming signer";
    case "AWAIT_CONFIRM":
      return "awaiting confirmation";
    case "CORRECTION":
      return "corrections requested";
    default:
      return state.toLowerCase().replace(/_/g, " ");
  }
}
