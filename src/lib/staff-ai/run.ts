// One WhatsApp number — runs the AI Assistant's own router for messages that
// arrive on the Onboarding number, and sends from that number.
//
// The ONLY bridge between src/lib/whatsapp and src/lib/wa-assistant. The
// Assistant is not changed for it: it gets the same settings with the Onboarding
// number's id and token, so replies, media downloads and cards all use the
// number the person wrote to. The LINK secret stays the Assistant's, so a code
// works on either number.

import { and, desc, eq } from "drizzle-orm";

import { db } from "@/lib/db";
import { whatsappOnboardingSessions } from "@/lib/db/schema";
import { WaAssistClient, type SendResult } from "@/lib/wa-assistant/client";
import { readWaAssistEnv, type WaAssistEnv } from "@/lib/wa-assistant/env";
import { applyStatus, insertInbound } from "@/lib/wa-assistant/messages";
import { parseLinkCommand } from "@/lib/wa-assistant/link";
import { parseWebhook, type InboundMessage } from "@/lib/wa-assistant/parse";
import type { WaPayload } from "@/lib/wa-assistant/render";
import { REPLY } from "@/lib/wa-assistant/replies";
import { routeMessage } from "@/lib/wa-assistant/router";
import { defaultRouterDeps, sendTracked } from "@/lib/wa-assistant/runtime";
import { DEFAULT_ONBOARDING_WABA_NUMBER } from "@/lib/whatsapp/chat-link";
import type { InboundEvent } from "@/lib/whatsapp/types";
import { inServiceWindow } from "@/lib/whatsapp/window";
import { log } from "@/lib/log";

export const NOT_FOR_YOU =
  "The AI Assistant is only for iTarang's ISR and ASM team. Check CRM → Settings → Link WhatsApp.";

/** The Assistant's settings, pointed at the Onboarding number. Null when either half is not configured. */
export function onboardingAssistantEnv(source: NodeJS.ProcessEnv = process.env): WaAssistEnv | null {
  const cfg = readWaAssistEnv(source);
  const id = source.META_WA_PHONE_NUMBER_ID;
  const token = source.META_WA_ACCESS_TOKEN;
  if (!cfg.ok || !id || !token) return null;
  return { ...cfg.env, WA_ASSIST_PHONE_NUMBER_ID: id, WA_ASSIST_ACCESS_TOKEN: token };
}

/** "+918796339460" — what staff are told to write to. */
export function onboardingDisplayNumber(): string {
  return `+${(process.env.WHATSAPP_ONBOARDING_NUMBER || DEFAULT_ONBOARDING_WABA_NUMBER).replace(/\D/g, "")}`;
}

/**
 * The Assistant's view of an Onboarding event, read again from Meta's original
 * message: the Onboarding parser drops locations and the visit photo form. Null
 * when it is not a message Meta could have sent.
 */
export function toAssistantMessage(event: InboundEvent, phoneNumberId: string): InboundMessage | null {
  const parsed = parseWebhook(
    JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ changes: [{ value: { metadata: { phone_number_id: phoneNumberId }, messages: [event.raw] } }] }],
    }),
  );
  const msg = parsed.ok ? parsed.events[0] : undefined;
  if (msg?.kind !== "message" || msg.providerMessageId !== event.providerMessageId) return null;
  return msg;
}

/** One AI turn on the Onboarding number. True when the Assistant took the message. */
export async function runAssistantTurn(event: InboundEvent): Promise<boolean> {
  const env = onboardingAssistantEnv();
  if (!env) return false;
  const msg = toAssistantMessage(event, env.WA_ASSIST_PHONE_NUMBER_ID);
  if (!msg) return false;
  const rowId = await insertInbound(msg);
  if (rowId === null) return true; // Already handled (a repeated delivery).
  const deps = defaultRouterDeps(env);
  await routeMessage(msg, rowId, {
    ...deps,
    // "This number is for iTarang staff" is wrong here: dealers use it too.
    replyText: (to, text, userId) => deps.replyText(to, text === REPLY.unlinked ? NOT_FOR_YOU : text, userId),
  });
  return true;
}

/**
 * "LINK 123456" sent to the Onboarding number. Taken before any chat is opened:
 * a staff member's new phone would otherwise start a dealer application.
 */
export async function handleLinkMessage(event: InboundEvent): Promise<boolean> {
  if (event.type !== "text" || !parseLinkCommand(event.text)) return false;
  return runAssistantTurn(event);
}

/** A delivery tick for a message the AI sent from the Onboarding number. */
export async function applyAssistantStatus(wamid: string, status: string): Promise<void> {
  await applyStatus(wamid, status);
}

let client: WaAssistClient | null = null;

/** A reminder from the Onboarding number, logged with the Assistant's other messages. */
export async function sendFromOnboardingNumber(
  waPhone: string,
  payload: WaPayload,
  userId: string | null,
): Promise<SendResult> {
  const env = onboardingAssistantEnv();
  if (!env) return { ok: false, error: "the Onboarding number is not configured" };
  client ??= new WaAssistClient(env);
  return sendTracked(client, waPhone, payload, userId, (level, msg, meta) => log[level](msg, meta));
}

/**
 * May we write freely to this person from the Onboarding number? Every message
 * they send there, to the AI or not, updates the same chat row.
 */
export async function onboardingWindowOpen(waPhone: string): Promise<boolean> {
  const [hub] = await db
    .select({ last_inbound_at: whatsappOnboardingSessions.last_inbound_at })
    .from(whatsappOnboardingSessions)
    .where(
      and(
        eq(whatsappOnboardingSessions.wa_phone, waPhone.replace(/^\+/, "")),
        eq(whatsappOnboardingSessions.session_kind, "operator_hub"),
      ),
    )
    .orderBy(desc(whatsappOnboardingSessions.created_at))
    .limit(1);
  return hub ? inServiceWindow(hub) : false;
}

/** WA_ASSIST_MOVED=true: the old AI number only says where to go (for people switched on). */
export function movedNotice(source: NodeJS.ProcessEnv = process.env): string | null {
  if ((source.WA_ASSIST_MOVED ?? "").trim().toLowerCase() !== "true") return null;
  return `We have moved. Please use this number: ${onboardingDisplayNumber()}\nhttps://wa.me/${onboardingDisplayNumber().slice(1)}`;
}
