/**
 * E-264 — reaching the chat that belongs to a lead, from outside a turn.
 *
 * This generalises pushSignedConsentToWhatsApp, which found its session with a
 * jsonb match on context->'lead'->>'leadId' AND a HARD-CODED
 * `current_state = 'DC_LEAD_CONSENT_WAIT'`. That was correct for exactly one
 * caller and blocks every other one: a co-borrower request, an offer, a sanction
 * and a dispatch-ready notice each park the conversation somewhere different.
 *
 * WHO THE MESSAGE IS FOR.
 *
 * A lead that a DEALER created in their WhatsApp console is the dealer's file to
 * run. The customer in that flow never typed a word to us — the dealer sat with
 * them, photographed their documents and sent them in. Pushing "we need a
 * co-borrower" to that customer's own number reaches somebody who has no chat
 * with iTarang, no context and no way to act, while the dealer who is holding
 * the file hears nothing. So resolveLeadTarget() looks for the owning dealer's
 * chat FIRST, and falls back to the customer only when there isn't one — a
 * customer who self-onboarded through the house dealer, or a web-onboarded
 * dealer who has never used WhatsApp.
 *
 * Callers pass a FUNCTION of the resolved target wherever the wording differs:
 * a dealer must be told "your customer needs a co-borrower", not "you need a
 * co-borrower". Nothing downstream changes — authorizeLeadAction() already
 * admits the owning dealer's number on every journey button.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO.
 *
 * It does not assume the session is "on" the lead being pushed. A dealer runs
 * many leads through one WhatsApp number and ctx.lead holds exactly one pointer,
 * so a push for lead A arriving while they are mid-capture on lead B must not
 * hijack the conversation. That is why every prompt this sends carries an
 * id-bearing button (see ./leadActionButton) rather than moving the state
 * machine: the customer or dealer chooses when to switch leads, and the tap
 * re-hydrates the right one.
 */

import { and, desc, eq, gte, inArray, isNotNull, ne, sql } from "drizzle-orm";

import { phoneLookupVariants } from "@/lib/ai/phone";
import { db } from "@/lib/db/index";
import {
  dealerExtraNumbers,
  dealerOnboardingApplications,
  dealers,
  dealerSalespersons,
  leadDealerReviews,
  leads,
  users,
  whatsappMessages,
  whatsappOnboardingSessions,
  whatsappOperators,
} from "@/lib/db/schema";

import { resolveHouseDealer } from "./customer-lead";
import { getAdapter } from "./index";
import { logOutbound } from "./notifications";
import { sendOrPark, type NudgeSpec, type ParkedPrompt } from "./outbound";
import type { SessionRow } from "./session-store";
import type { Told, ToldState } from "@/lib/kyc/request-resend-rules";
import { assertParamCount, quickReplyPayloads, resolveTemplate } from "./templates";
import { oneLine } from "./window";
import { primaryAlsoHears, sameChannel, workTarget } from "./work-target";

/**
 * States in which a chat is genuinely sitting and waiting for something we are
 * about to deliver. Used only to PREFER such a session when several exist for
 * one lead — never to filter one out, because the id-bearing button works from
 * any state.
 */
export const LEAD_WAIT_STATES = [
  "DC_LEAD_CONSENT_WAIT",
  "DC_LEAD_CONSENT_OTP_WAIT",
  "DC_DOCREQ_WAIT",
  "DC_CB_WAIT",
  "DC_CB_LINK_WAIT",
  "DC_S4_GATE",
  "DC_S4_WAIT",
  "DC_S4_LINK_WAIT",
  "DC_OF_WAIT",
  "DC_SN_WAIT",
  "DC_DP_PRODUCT",
  "DC_DP_CHARGER",
  "DC_DP_MARGIN",
  "DC_DP_MARGIN_VAL",
  "DC_DP_SEND",
  "DC_DP_OTP",
  "DC_DP_WAIT",
] as const;

const leadIdExpr = sql`${whatsappOnboardingSessions.context} -> 'lead' ->> 'leadId'`;

/**
 * Find the conversation driving this lead.
 *
 * Backed by the expression index E-264 adds on the same jsonb path — without it
 * this is a sequential scan of every session row, which was tolerable at one
 * Digio-webhook call site and is not at five journey events per lead.
 */
export async function findLeadSession(
  leadId: string,
  opts?: { states?: readonly string[] },
): Promise<SessionRow | null> {
  const base = opts?.states?.length
    ? and(
        sql`${leadIdExpr} = ${leadId}`,
        inArray(whatsappOnboardingSessions.current_state, [...opts.states]),
      )
    : sql`${leadIdExpr} = ${leadId}`;

  const [row] = await db
    .select()
    .from(whatsappOnboardingSessions)
    .where(base)
    .orderBy(desc(whatsappOnboardingSessions.updated_at))
    .limit(1);
  return row ?? null;
}

/**
 * The chat to talk to about this lead.
 *
 * The jsonb pointer is only the FIRST place to look, and on a submitted lead it
 * is usually empty: finalizeLead() clears ctx.lead when the lead goes to the
 * admin queue, and showDealerMenu clears it again. So a WhatsApp-originated lead
 * that has been submitted — precisely the lead an admin is most likely to ask
 * documents for — has no session pointing at it at all.
 *
 * Hence the fallback to the phone numbers on the lead itself. A phone match is
 * weaker evidence (the person may be mid-conversation about something else) but
 * it is the difference between reaching the customer and silence.
 */
async function bestLeadSession(leadId: string): Promise<SessionRow | null> {
  const byPointer =
    (await findLeadSession(leadId, { states: LEAD_WAIT_STATES })) ??
    (await findLeadSession(leadId));
  if (byPointer) return byPointer;
  return await findSessionByLeadPhone(leadId);
}

/**
 * Find the customer's own chat from the phone number on the lead.
 *
 * `operator_file` rows are EXCLUDED: that kind carries an internal operator's
 * number while pointing at a dealer's application, so a reply lands with staff
 * and the message is not addressed to them.
 *
 * `operator_hub` rows are NOT excluded, only ranked below `dealer`. A number
 * that was once allowlisted keeps its hub row forever, and if the allowlist
 * entry is later deactivated that same row goes back to serving an ordinary
 * conversation — which is the customer's real chat, mislabelled by history.
 * Filtering on the label would silently skip it.
 */
export async function findSessionByLeadPhone(
  leadId: string,
): Promise<SessionRow | null> {
  const [lead] = await db
    .select({
      mobile: leads.mobile,
      phone: leads.phone,
      owner_contact: leads.owner_contact,
    })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);
  if (!lead) return null;

  const candidates = [lead.mobile, lead.phone, lead.owner_contact]
    .map((v) => toWaPhone(v))
    .filter((v): v is string => Boolean(v));

  return await newestSessionForPhones(candidates);
}

/** Newest usable chat on any of these Meta addresses, dealer rows ranked first. */
async function newestSessionForPhones(
  waPhones: string[],
): Promise<SessionRow | null> {
  const unique = [...new Set(waPhones)].filter(Boolean);
  if (unique.length === 0) return null;

  const [row] = await db
    .select()
    .from(whatsappOnboardingSessions)
    .where(
      and(
        inArray(whatsappOnboardingSessions.wa_phone, unique),
        ne(whatsappOnboardingSessions.session_kind, "operator_file"),
      ),
    )
    .orderBy(
      // 'dealer' first, then whatever else, newest inbound within each.
      sql`CASE WHEN ${whatsappOnboardingSessions.session_kind} = 'dealer' THEN 0 ELSE 1 END`,
      desc(whatsappOnboardingSessions.last_inbound_at),
    )
    .limit(1);
  return row ?? null;
}

// ---------------------------------------------------------------------------
// Who the message is addressed to
// ---------------------------------------------------------------------------

export type LeadAudience = "dealer" | "customer";

export interface LeadPushTarget {
  leadId: string;
  /** "dealer" when the owning dealer is running this file over WhatsApp. */
  audience: LeadAudience;
  /** The name the prompt should greet — the dealer's, or the customer's. */
  greetName: string;
  /** The customer this lead is about, whoever is being written to. */
  customerName: string;
  referenceId: string;
  /** The chat to send into, or null when nobody has one yet (cold push). */
  session: SessionRow | null;
  /** Meta address for the cold template. */
  waPhone: string | null;
  /** E-277 — set when the "dealer" audience is actually the SALESPERSON who
   *  owns this lead, chatting from their own number. pushToLeadBoth uses it to
   *  copy milestone messages to the dealer's own chat as well. */
  viaSalesperson?: boolean;
  /** The iTarang salesperson who started the file (resolveWorkTarget). */
  viaInitiator?: boolean;
}

/**
 * The house dealer owns every SELF-onboarded customer lead, so its leads must
 * keep going to the customer. Resolved once — it is a fixed account — and only
 * a successful lookup is cached, so a transient failure cannot pin `null` for
 * the life of the process and silently reroute self-onboarded customers.
 */
let houseDealerCodeCache: string | null = null;
async function houseDealerCode(): Promise<string | null> {
  if (houseDealerCodeCache) return houseDealerCodeCache;
  try {
    const house = await resolveHouseDealer();
    if (house?.dealerCode) houseDealerCodeCache = house.dealerCode;
    return houseDealerCodeCache;
  } catch {
    return null;
  }
}

interface DealerChannel {
  waPhones: string[];
  name: string | null;
}

/**
 * Every Meta address the dealer who owns this lead might be chatting from.
 *
 * All routes in are covered, exactly as resolveWhatsAppDealer() covers them for
 * the inbound direction: `dealer_onboarding_applications.wa_phone` for a dealer
 * who onboarded over WhatsApp, `dealers.owner_phone` for one who onboarded on
 * the web, and — E-279 — every active `dealer_extra_numbers` row (admin-added
 * extra main numbers). Returns null for the house dealer — its leads are
 * customers acting for themselves, and there is no dealer sitting behind them.
 */
async function dealerChannelForLead(
  dealerCode: string | null | undefined,
): Promise<DealerChannel | null> {
  if (!dealerCode) return null;
  if (dealerCode === (await houseDealerCode())) return null;

  // ALL of them, not the first. One dealer_code can carry several approved
  // applications — a re-application, or an operator who filed for a dealer who
  // had also filed themselves — and in live data the newest of those is the one
  // whose wa_phone is null. Taking one row silently loses the dealer's number.
  const apps = await db
    .select({
      waPhone: dealerOnboardingApplications.wa_phone,
      ownerName: dealerOnboardingApplications.owner_name,
      companyName: dealerOnboardingApplications.company_name,
    })
    .from(dealerOnboardingApplications)
    .where(
      and(
        eq(dealerOnboardingApplications.dealer_code, dealerCode),
        eq(dealerOnboardingApplications.onboarding_status, "approved"),
        eq(dealerOnboardingApplications.dealer_account_status, "active"),
      ),
    )
    .orderBy(desc(dealerOnboardingApplications.created_at));
  const app = apps.find((a) => a.waPhone) ?? apps[0];

  const [row] = await db
    .select({
      ownerPhone: dealers.owner_phone,
      ownerName: dealers.owner_name,
      companyName: dealers.company_name,
    })
    .from(dealers)
    .where(
      and(
        eq(dealers.dealer_id, dealerCode),
        eq(dealers.onboarding_status, "active"),
      ),
    )
    .limit(1);

  // E-279 — extra main numbers registered by admin. Guarded: an environment
  // without the table degrades to the two primary channels.
  let extraPhones: (string | null)[] = [];
  try {
    const extras = await db
      .select({ waPhone: dealerExtraNumbers.wa_phone })
      .from(dealerExtraNumbers)
      .where(
        and(
          eq(dealerExtraNumbers.dealer_code, dealerCode),
          eq(dealerExtraNumbers.is_active, true),
        ),
      );
    extraPhones = extras.map((e) => e.waPhone);
  } catch (err) {
    console.error(
      "[WhatsApp/lead-push] extra-number lookup failed (is E-279 applied?):",
      err,
    );
  }

  const waPhones = [...apps.map((a) => a.waPhone), row?.ownerPhone, ...extraPhones]
    .flatMap((p) => (p ? [p, ...phoneLookupVariants(p)] : []))
    .map((p) => toWaPhone(p))
    .filter((p): p is string => Boolean(p));
  if (waPhones.length === 0) return null;

  // `dealers.owner_name` first: it is stamped at approval and names the DEALER.
  // An application's owner_name can be whoever filed it — an operator onboarding
  // a dealer on their behalf files under their own name (E-214), and greeting
  // the dealer by that name is greeting them as somebody else.
  return {
    waPhones: [...new Set(waPhones)],
    name:
      row?.ownerName ||
      app?.ownerName ||
      row?.companyName ||
      app?.companyName ||
      null,
  };
}

/** The dealer's own chat (or just the number, when they have no chat yet), without a lead. */
export async function resolveDealerChat(dealerCode: string): Promise<{ session: SessionRow | null; waPhone: string | null } | null> {
  const channel = await dealerChannelForLead(dealerCode);
  if (!channel) return null;
  const session = await newestSessionForPhones(channel.waPhones);
  return { session, waPhone: session?.wa_phone || channel.waPhones[0] || null };
}

/** The newest chat on one number, whoever it belongs to (test sends). */
export async function chatForPhone(phone: string): Promise<{ session: SessionRow | null; waPhone: string | null }> {
  const waPhone = toWaPhone(phone);
  return { session: waPhone ? await newestSessionForPhones([waPhone]) : null, waPhone };
}

/**
 * E-277 — the Meta addresses of the ACTIVE salesperson who created this lead.
 * Null when the lead has none, or the member has since been deactivated —
 * routing then falls back to the dealer channel, so no push is ever lost.
 * Guarded like resolveSalesperson: an unapplied E-277 degrades to "no
 * salesperson" instead of breaking every push.
 */
async function salespersonChannelForLead(
  salespersonId: string | null | undefined,
): Promise<DealerChannel | null> {
  if (!salespersonId) return null;
  try {
    const [row] = await db
      .select({
        waPhone: dealerSalespersons.wa_phone,
        displayName: dealerSalespersons.display_name,
      })
      .from(dealerSalespersons)
      .where(
        and(
          eq(dealerSalespersons.id, salespersonId),
          eq(dealerSalespersons.is_active, true),
        ),
      )
      .limit(1);
    if (!row?.waPhone) return null;
    const waPhones = [row.waPhone, ...phoneLookupVariants(row.waPhone)]
      .map((p) => toWaPhone(p))
      .filter((p): p is string => Boolean(p));
    if (waPhones.length === 0) return null;
    return { waPhones: [...new Set(waPhones)], name: row.displayName };
  } catch (err) {
    console.error(
      "[WhatsApp/lead-push] salesperson channel lookup failed (is E-277 applied?):",
      err,
    );
    return null;
  }
}

/**
 * Decide who hears about this lead, and in which chat.
 *
 * The dealer wins only when they actually have a WhatsApp chat with us. A
 * web-onboarded dealer who has never messaged the bot has a phone number but no
 * conversation, and cold-templating them would be a doorbell rung at somebody
 * who does not use this channel — so those leads keep the customer-first
 * resolution they have always had.
 *
 * E-277 — a lead created by a SALESPERSON goes to that salesperson's chat
 * first: they are the person driving the file day to day. Deactivated (or
 * chat-less) salespersons fall back to the dealer channel.
 */
export async function resolveLeadTarget(
  leadId: string,
): Promise<LeadPushTarget | null> {
  const [lead] = await db
    .select({
      reference_id: leads.reference_id,
      full_name: leads.full_name,
      owner_name: leads.owner_name,
      dealer_id: leads.dealer_id,
      salesperson_id: leads.salesperson_id,
      mobile: leads.mobile,
      phone: leads.phone,
      owner_contact: leads.owner_contact,
      dealer_assigned_at: leads.dealer_assigned_at,
    })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);
  if (!lead) return null;

  const customerName = lead.full_name || lead.owner_name || "there";
  const referenceId = lead.reference_id || leadId;

  const spChannel = await salespersonChannelForLead(lead.salesperson_id);
  if (spChannel) {
    const spSession = await newestSessionForPhones(spChannel.waPhones);
    if (spSession) {
      return {
        leadId,
        audience: "dealer",
        greetName: spChannel.name || "there",
        customerName,
        referenceId,
        session: spSession,
        waPhone: spSession.wa_phone || spChannel.waPhones[0] || null,
        viaSalesperson: true,
      };
    }
  }

  const channel = await dealerChannelForLead(lead.dealer_id);
  if (channel) {
    const dealerSession = await newestSessionForPhones(channel.waPhones);
    if (dealerSession) {
      return {
        leadId,
        audience: "dealer",
        greetName: channel.name || "there",
        customerName,
        referenceId,
        session: dealerSession,
        waPhone: dealerSession.wa_phone || channel.waPhones[0] || null,
      };
    }
  }

  // No dealer chat — the original resolution. It can still land in a dealer's
  // chat (via the jsonb pointer, mid-capture), so classify by whose number the
  // session belongs to rather than by how we found it.
  const session = await bestLeadSession(leadId);
  const isDealerChat = Boolean(
    session?.wa_phone && channel?.waPhones.includes(session.wa_phone),
  );
  // 14 Oct: a file iTarang pushed to a dealer is the dealer's to work. With no
  // dealer chat, never fall back to a cold message on the CUSTOMER's number —
  // they never chatted with us and the action is the dealer's. A customer who
  // is chatting with us themselves (a session of their own) still hears.
  if (lead.dealer_assigned_at && !session) return null;
  return {
    leadId,
    audience: isDealerChat ? "dealer" : "customer",
    greetName: isDealerChat ? channel?.name || "there" : customerName,
    customerName,
    referenceId,
    session,
    waPhone:
      session?.wa_phone ||
      toWaPhone(lead.phone || lead.mobile || lead.owner_contact),
  };
}

export type PushResult = "session" | "cold" | "none";

export interface LeadMessage {
  prompt: ParkedPrompt;
  nudge: NudgeSpec;
}

/**
 * A message, or a way to word one once we know who is receiving it. Pass the
 * function form wherever dealer-facing and customer-facing copy differ.
 */
export type LeadMessageSpec =
  | LeadMessage
  | ((target: LeadPushTarget) => LeadMessage);

/**
 * Deliver a journey prompt to whoever is driving this lead.
 *
 *   "session" — a chat exists; the prompt was sent, or parked behind a nudge
 *   "cold"    — no chat exists, so only the template went out. The reply creates
 *               the session, and the button in the template (or their "hi")
 *               picks the journey up from there.
 *   "none"    — unreachable: no session, no usable phone, or no approved
 *               template. Caller should fall back to email/SMS/the dealer.
 *
 * Best-effort by contract. Callers hang this off the side of an already-
 * committed action (`void pushX(...).catch(() => {})`), so it must never throw
 * and must never be the reason a sanction or a doc request fails.
 */
export async function pushToLead(
  leadId: string,
  msg: LeadMessageSpec,
): Promise<PushResult> {
  try {
    const target = await resolveLeadTarget(leadId);
    if (!target) return "none";
    return await deliverTo(target, msg);
  } catch (err) {
    console.error(`[WhatsApp/lead-push] push for ${leadId} failed:`, err);
    return "none";
  }
}

/**
 * ID 33 / 183 — a message for the DEALER of a file and nobody else: their chat
 * when they have one, else the approved template to the dealer's own number
 * (a dealer with no chat with iTarang still hears). Never falls back to the
 * customer. `dealerCode` names another dealer than the file's — the dealer a
 * file was just moved AWAY from. Same best-effort contract as `pushToLead`.
 */
export async function pushToLeadDealer(
  leadId: string,
  msg: LeadMessageSpec,
  opts: { dealerCode?: string | null } = {},
): Promise<PushResult> {
  try {
    const [lead] = await db
      .select({
        reference_id: leads.reference_id,
        full_name: leads.full_name,
        owner_name: leads.owner_name,
        dealer_id: leads.dealer_id,
      })
      .from(leads)
      .where(eq(leads.id, leadId))
      .limit(1);
    if (!lead) return "none";
    const channel = await dealerChannelForLead(opts.dealerCode ?? lead.dealer_id);
    if (!channel) return "none";
    const session = await newestSessionForPhones(channel.waPhones);
    return await deliverTo(
      {
        leadId,
        audience: "dealer",
        greetName: channel.name || "there",
        customerName: lead.full_name || lead.owner_name || "a customer",
        referenceId: lead.reference_id || leadId,
        session,
        waPhone: session?.wa_phone || channel.waPhones[0] || null,
      },
      msg,
    );
  } catch (err) {
    console.error(`[WhatsApp/lead-push] dealer push for ${leadId} failed:`, err);
    return "none";
  }
}

/** E-399 — send to a target the caller already resolved (post-sanction fan-out). */
export async function pushToTarget(target: LeadPushTarget, msg: LeadMessageSpec): Promise<PushResult> {
  try {
    return await deliverTo(target, msg);
  } catch (err) {
    console.error(`[WhatsApp/lead-push] push for ${target.leadId} failed:`, err);
    return "none";
  }
}

/** Word the message for this target and send it. Shared by all three arms. */
async function deliverTo(
  target: LeadPushTarget,
  msg: LeadMessageSpec,
): Promise<PushResult> {
  return (await deliverDetailed(target, msg)).result;
}

/** deliverTo, and what really happened to the message. */
export async function deliverDetailed(
  target: LeadPushTarget,
  msg: LeadMessageSpec,
): Promise<{ result: PushResult; state: ToldState }> {
  const built = typeof msg === "function" ? msg(target) : msg;
  if (target.session) {
    const startedAt = new Date();
    const state = await sendOrPark(target.session, built.prompt, built.nudge);
    if (state !== "sent") return { result: "session", state };
    // reply() does not return a refusal by Meta; the message log has it.
    const [last] = await db
      .select({ status: whatsappMessages.delivery_status })
      .from(whatsappMessages)
      .where(
        and(
          eq(whatsappMessages.session_id, target.session.id),
          eq(whatsappMessages.direction, "outbound"),
          gte(whatsappMessages.created_at, new Date(startedAt.getTime() - 5_000)),
        ),
      )
      .orderBy(desc(whatsappMessages.created_at))
      .limit(1);
    return { result: "session", state: last?.status === "failed" ? "failed" : "sent" };
  }
  const result = await pushCold(target, built.nudge);
  return { result, state: result === "cold" ? "nudged" : "failed" };
}

/**
 * The CUSTOMER's own chat, ignoring the dealer-first rule.
 *
 * `resolveLeadTarget` deliberately prefers the dealer, because a dealer-run lead
 * is the dealer's file and most journey prompts are asking THEM to do something.
 * This is the other case: a message that is addressed to the customer by
 * definition — the order the dealer just quoted them, the dispatch that has just
 * happened. Sending those to the dealer's chat instead would leave the customer
 * with no record of what they agreed to.
 *
 * There is no dealer fallback on purpose. If the customer has no chat and no
 * usable number this returns "none", and the caller decides — silently routing a
 * customer-addressed message to the dealer would tell the dealer something and
 * the customer nothing, which is exactly the failure this exists to avoid.
 */
export async function resolveCustomerTarget(
  leadId: string,
): Promise<LeadPushTarget | null> {
  const [lead] = await db
    .select({
      reference_id: leads.reference_id,
      full_name: leads.full_name,
      owner_name: leads.owner_name,
      mobile: leads.mobile,
      phone: leads.phone,
      owner_contact: leads.owner_contact,
    })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);
  if (!lead) return null;

  const customerName = lead.full_name || lead.owner_name || "there";
  const session = await findSessionByLeadPhone(leadId);
  return {
    leadId,
    audience: "customer",
    greetName: customerName,
    customerName,
    referenceId: lead.reference_id || leadId,
    session,
    waPhone:
      session?.wa_phone ||
      toWaPhone(lead.phone || lead.mobile || lead.owner_contact),
  };
}

/** Deliver to the customer's own chat. Same contract as `pushToLead`. */
export async function pushToLeadCustomer(
  leadId: string,
  msg: LeadMessageSpec,
): Promise<PushResult> {
  try {
    const target = await resolveCustomerTarget(leadId);
    if (!target) return "none";
    return await deliverTo(target, msg);
  } catch (err) {
    console.error(`[WhatsApp/lead-push] customer push for ${leadId} failed:`, err);
    return "none";
  }
}

export interface LeadFanOut {
  dealer: PushResult;
  customer: PushResult;
  /** E-277 — result of the extra copy to the DEALER's own chat when the primary
   *  "dealer" arm actually went to the owning salesperson. Absent otherwise. */
  dealerCopy?: PushResult;
}

/**
 * E-277 — the dealer's OWN chat for a lead, ignoring the salesperson-first
 * preference. Used by pushToLeadBoth to keep the dealer in the loop on
 * milestones for team-created leads.
 */
async function resolveDealerCopyTarget(
  leadId: string,
): Promise<LeadPushTarget | null> {
  const [lead] = await db
    .select({
      reference_id: leads.reference_id,
      full_name: leads.full_name,
      owner_name: leads.owner_name,
      dealer_id: leads.dealer_id,
    })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);
  if (!lead) return null;
  const channel = await dealerChannelForLead(lead.dealer_id);
  if (!channel) return null;
  const session = await newestSessionForPhones(channel.waPhones);
  if (!session) return null;
  return {
    leadId,
    audience: "dealer",
    greetName: channel.name || "there",
    customerName: lead.full_name || lead.owner_name || "there",
    referenceId: lead.reference_id || leadId,
    session,
    waPhone: session.wa_phone || channel.waPhones[0] || null,
  };
}

/**
 * Tell BOTH sides — for the handful of events that are news to each of them
 * (the dispatch that just completed, most obviously).
 *
 * The two arms are deduplicated, because they collapse onto one chat more often
 * than you would expect: a self-onboarded customer has no dealer chat at all,
 * and in a demo the dealer's number and the customer's number are frequently the
 * same one. Sending twice into the same conversation reads as a bug.
 *
 * `msg` is called once per arm, so the dealer sees "your customer's battery" and
 * the customer sees "your battery" from the one call site.
 */
export async function pushToLeadBoth(
  leadId: string,
  msg: LeadMessageSpec,
): Promise<LeadFanOut> {
  try {
    const primary = await resolveLeadTarget(leadId);
    if (!primary) {
      // A pushed file with no dealer chat (resolveLeadTarget): the dealer
      // arm has nobody, but this message is meant for the customer as well.
      const customerOnly = await resolveCustomerTarget(leadId);
      return { dealer: "none", customer: customerOnly ? await deliverTo(customerOnly, msg) : "none" };
    }

    const first = await deliverTo(primary, msg);
    // Already the customer's chat — there is no dealer chat to tell as well.
    if (primary.audience === "customer") {
      return { dealer: "none", customer: first };
    }

    // E-277 — the primary "dealer" arm went to the owning SALESPERSON's chat;
    // the dealer still hears about every milestone in their own chat. Deduped:
    // a salesperson demo'd on the dealer's own number collapses to one send.
    let dealerCopy: PushResult | undefined;
    if (primary.viaSalesperson) {
      const copyTarget = await resolveDealerCopyTarget(leadId);
      dealerCopy =
        copyTarget && !sameChannel(primary, copyTarget)
          ? await deliverTo(copyTarget, msg)
          : "none";
    }

    const customer = await resolveCustomerTarget(leadId);
    if (!customer || sameChannel(primary, customer)) {
      return { dealer: first, customer: "none", dealerCopy };
    }
    return {
      dealer: first,
      customer: await deliverTo(customer, msg),
      dealerCopy,
    };
  } catch (err) {
    console.error(`[WhatsApp/lead-push] fan-out for ${leadId} failed:`, err);
    return { dealer: "none", customer: "none" };
  }
}

/**
 * 23 Nov 2026 (Battery Pool) — the iTarang SALESPERSON who sent this file in
 * (lead_dealer_reviews.initiator_wa_phone, else the initiating login's
 * WhatsApp-operator number / users.phone). Their own chat: the operator hub
 * first, else any non-operator_file chat on that number, else cold.
 */
export async function resolveInitiatorTarget(
  leadId: string,
): Promise<LeadPushTarget | null> {
  const [lead] = await db
    .select({
      reference_id: leads.reference_id,
      full_name: leads.full_name,
      owner_name: leads.owner_name,
    })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);
  if (!lead) return null;
  const [review] = await db
    .select({
      phone: leadDealerReviews.initiator_wa_phone,
      userId: leadDealerReviews.initiated_by_user_id,
    })
    .from(leadDealerReviews)
    .where(eq(leadDealerReviews.lead_id, leadId))
    .orderBy(desc(leadDealerReviews.created_at))
    .limit(1);

  let name: string | null = null;
  const raw: (string | null)[] = [];
  if (!review) {
    // 22 Dec 2026 — a Trontek executive's file sent with no dealer has no
    // review row; partner_leads still says whose it is.
    const { executiveWaPhonesForLead } = await import("@/lib/trontek/direct");
    const exec = await executiveWaPhonesForLead(leadId);
    name = exec.name;
    raw.push(...exec.phones);
    if (exec.phones.length === 0) {
      // 29 Dec 2026 — nor has a file an iTarang salesperson kept with House.
      const { operatorWhoStartedLead } = await import("./operator-leads");
      const op = await operatorWhoStartedLead(leadId);
      if (!op) return null;
      name = op.name;
      raw.push(op.phone);
    }
  }

  // The number that actually sent the file wins; the login's operator / user
  // phone is only a fallback (one login can own several operator numbers).
  const sentFrom = toWaPhone(review?.phone ?? null);
  if (review) raw.push(review.phone);
  if (review?.userId) {
    const ops = await db
      .select({ phone: whatsappOperators.wa_phone, name: whatsappOperators.display_name })
      .from(whatsappOperators)
      .where(and(eq(whatsappOperators.user_id, review.userId), eq(whatsappOperators.is_active, true)));
    const [u] = await db
      .select({ phone: users.phone, name: users.name })
      .from(users)
      .where(eq(users.id, review.userId))
      .limit(1);
    const op = sentFrom
      ? (ops.find((o) => toWaPhone(o.phone) === sentFrom) ?? null)
      : (ops[0] ?? null);
    if (!sentFrom) raw.push(op?.phone ?? null, u?.phone ?? null);
    name = op?.name ?? u?.name ?? null;
  }
  const waPhones = [...new Set(raw.map((p) => toWaPhone(p)).filter((p): p is string => !!p))];
  if (waPhones.length === 0) return null;

  const [hub] = await db
    .select()
    .from(whatsappOnboardingSessions)
    .where(
      and(
        inArray(whatsappOnboardingSessions.wa_phone, waPhones),
        eq(whatsappOnboardingSessions.session_kind, "operator_hub"),
      ),
    )
    .orderBy(desc(whatsappOnboardingSessions.last_inbound_at))
    .limit(1);
  const session = hub ?? (await newestSessionForPhones(waPhones));
  return {
    leadId,
    audience: "dealer",
    greetName: name || "there",
    customerName: lead.full_name || lead.owner_name || "the customer",
    referenceId: lead.reference_id || leadId,
    session,
    waPhone: session?.wa_phone || waPhones[0],
  };
}

/**
 * Send to the file's iTarang salesperson as well as its dealer. 29 Dec 2026
 * (user): the CUSTOMER is left out when the file has a salesperson. The
 * usual push is skipped when it would land in the SAME chat (an operator hub
 * still pointing at the lead) — the salesperson copy replaces it there.
 * Same best-effort contract as `pushToLead`.
 */
export async function pushToLeadAndInitiator(
  leadId: string,
  msg: LeadMessageSpec,
  initiatorMsg: LeadMessageSpec,
): Promise<{ lead: PushResult; initiator: PushResult; told: Told[] }> {
  const told: Told[] = [];
  let initiator: LeadPushTarget | null = null;
  try {
    initiator = await resolveInitiatorTarget(leadId);
  } catch (err) {
    console.error(`[WhatsApp/lead-push] initiator lookup for ${leadId} failed:`, err);
  }
  let leadRes: PushResult = "none";
  try {
    const primary = await resolveLeadTarget(leadId);
    if (primary && primaryAlsoHears(primary, initiator)) {
      const d = await deliverDetailed(primary, msg);
      leadRes = d.result;
      told.push({ name: primary.greetName, state: d.state });
    }
  } catch (err) {
    console.error(`[WhatsApp/lead-push] push for ${leadId} failed:`, err);
  }
  let initRes: PushResult = "none";
  if (initiator) {
    try {
      const d = await deliverDetailed(initiator, initiatorMsg);
      initRes = d.result;
      told.push({ name: initiator.greetName, state: d.state });
    } catch (err) {
      console.error(`[WhatsApp/lead-push] initiator push for ${leadId} failed:`, err);
      told.push({ name: initiator.greetName, state: "failed" });
    }
  }
  return { lead: leadRes, initiator: initRes, told };
}

/**
 * 29 Dec 2026 — the one person a work update on this file goes to: its dealer,
 * else the iTarang salesperson who started it, else (nobody else has it) the
 * customer.
 */
export async function resolveWorkTarget(leadId: string): Promise<LeadPushTarget | null> {
  const primary = await resolveLeadTarget(leadId);
  if (primary?.audience === "dealer") return primary;
  let salesperson: LeadPushTarget | null = null;
  try {
    salesperson = await resolveInitiatorTarget(leadId);
  } catch (err) {
    console.error(`[WhatsApp/lead-push] initiator lookup for ${leadId} failed:`, err);
  }
  return workTarget(primary, salesperson && { ...salesperson, viaInitiator: true });
}

/** Deliver a work update (resolveWorkTarget). Same best-effort contract as `pushToLead`. */
export async function pushToLeadWorker(leadId: string, msg: LeadMessageSpec): Promise<PushResult> {
  try {
    const target = await resolveWorkTarget(leadId);
    return target ? await deliverTo(target, msg) : "none";
  } catch (err) {
    console.error(`[WhatsApp/lead-push] work push for ${leadId} failed:`, err);
    return "none";
  }
}

/**
 * No conversation exists yet — template only, logged with a null session_id.
 *
 * There is nothing to park against, so the prompt is dropped and the template
 * has to stand alone. That is the one case where the doorbell must say enough
 * on its own to be worth answering.
 */
async function pushCold(
  target: LeadPushTarget,
  nudge: NudgeSpec,
): Promise<PushResult> {
  if (!target.waPhone) return "none";

  const tpl = resolveTemplate(nudge.template);
  if (!tpl) return "none";

  assertParamCount(nudge.template, nudge.params);
  const params = nudge.params.map((p) => oneLine(p));
  const res = await getAdapter().sendTemplate(
    target.waPhone,
    tpl.name,
    tpl.lang,
    params,
    quickReplyPayloads(nudge.template, nudge.buttons),
  );
  await logOutbound(null, res, {
    messageType: "template",
    textBody: params.join(" | "),
    templateName: tpl.name,
  });
  return res.ok ? "cold" : "none";
}

/**
 * Meta addresses are E.164 without the leading '+'. Lead phones in this database
 * are stored inconsistently — '+91XXXXXXXXXX' from the WhatsApp path, bare ten
 * digits from the web form — so normalise both, and refuse anything that is
 * neither rather than sending to a malformed address.
 */
export function toWaPhone(input: string | null | undefined): string | null {
  const digits = (input ?? "").replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 12 && digits.startsWith("91")) return digits;
  return null;
}

/** Every session that mentions this lead — for admin views and diagnostics. */
export async function findAllLeadSessions(
  leadId: string,
): Promise<SessionRow[]> {
  return await db
    .select()
    .from(whatsappOnboardingSessions)
    .where(
      and(sql`${leadIdExpr} = ${leadId}`, isNotNull(whatsappOnboardingSessions.wa_phone)),
    )
    .orderBy(desc(whatsappOnboardingSessions.updated_at));
}
