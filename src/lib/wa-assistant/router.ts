// The Assistant's deterministic message router (BRD §8.3; plan D1).
//
// The webhook has already verified the signature, dropped foreign
// phone_number_ids, deduped the message into assistant_wa_messages and
// answered 200. This runs in after(), one message at a time, and the FIRST
// matching step ends the turn:
//
//   1. "LINK 123456"   → link handler. Works from unlinked numbers. No model.
//   2. Identity        → no active binding, inactive user, or a role other than
//                        asm / inside_sales_rep → the fixed UC-13 reply. No model,
//                        no data.
//   3. Kill switch     → ASSISTANT_DISABLED → one fixed reply. No model, no data.
//   4. Button / list tap (interactive replyId) — never the model:
//                        ast:c:<id>    → the action executor (the only write path)
//                        ast:x:<id>    → cancel
//                        ast:lead:<id> → that lead's card via get_lead_details
//                        ast:more:<token> → the next page of a list (the same
//                                      tool re-run, its schema + scope again)
//                        ast:ptype:<type> → the catalogue's products of that type
//                        ast:prod:<type>:<id> → that product chosen: noted in
//                                      memory for the quote; writes nothing
//                        anything else → logged and ignored.
//      Flow submitted (nfm_reply, E-396) → a done visit's camera photo:
//                        visitPhoto saves it and shows the card with Confirm.
//   5. Location pin while a done visit waits for one (E-396) → visitPin:
//                        refused when over 100 m from the shop, else the
//                        camera Flow. No visit waiting → the media path below.
//      Voice note      → downloaded and transcribed (no lease, no agent yet),
//                        the rep is shown what was heard, and the transcript
//                        continues into step 6 exactly as if it had been typed.
//                        Nothing heard / too long / failed → a fixed reply.
//                        WA_ASSIST_VOICE_DISABLED → the UC-14 reply instead.
//      Photo / PDF / location pin (E-311) → stored at once (Meta's media URLs
//                        expire), then a short quiet wait: when ANY newer
//                        message from the same sender is already recorded (an
//                        album, several shop photos, the text typed after the
//                        photo) this one ends as media_batched and only the
//                        LAST message runs the agent,
//                        which sees every unused attachment of the last 15
//                        minutes. The caption continues into step 6 as the text.
//                        Too big / wrong type / failed → a fixed reply.
//                        WA_ASSIST_MEDIA_DISABLED → the UC-14 reply instead.
//      Other non-text  → the fixed UC-14 reply, counted by `type`.
//   6. Text            → a bare "yes / haan / confirm" while a preview is
//                        waiting AND is the last message we sent gets the fixed
//                        "tap Confirm" reply (typing — or saying — never saves);
//                        anything else → per-user lease → agent → reply.
//   Taps are noted in the conversation memory after their reply (noteTap).
//
// Every message ends with a `handling` value on its row. Any unexpected error
// is logged with the provider message id and answered with one generic
// "nothing was changed" reply.

import type { InboundMessage } from "./parse";
import type { Handling } from "./messages";
import type { LinkOutcome } from "./link";
import type { SenderResolution } from "./identity";
import type { AssistantUser, ProductSummary } from "@/lib/assistant/types";
import { parseLinkCommand } from "./link";
import { REPLY, heardReply, linkedReply, linkLockedReply } from "./replies";
import { renderProductPicked, type WaPayload } from "./render";

type ProductType = ProductSummary["asset_type"];
import type { TranscribeOutcome } from "./voice/transcribe";

/** What running one text turn produced — the channel only needs the reply. */
export type TextTurnOutcome =
    | { kind: "ok"; payload: WaPayload; modelCalls: number; toolCalls: number }
    | { kind: "busy" }
    | { kind: "not_configured" };

export type RouterDeps = {
    verifyLink: (args: { waPhone: string; code: string; messageRowId: string }) => Promise<LinkOutcome>;
    resolveSender: (waPhone: string) => Promise<SenderResolution>;
    markHandled: (
        rowId: string,
        handling: Handling,
        extra?: { userId?: string | null; actionId?: string | null; error?: string | null; text?: string | null },
    ) => Promise<void>;
    /** Send a plain text reply and log it. Never throws. */
    replyText: (waPhone: string, text: string, userId: string | null) => Promise<void>;
    /** Send a rendered reply (text or list) and log it. Never throws. */
    sendPayload: (waPhone: string, payload: WaPayload, userId: string | null) => Promise<void>;
    /** A tapped list row (ast:lead:<id>): the lead card, scope-checked, no model. */
    openLead: (user: AssistantUser, leadId: string, messageRowId: string) => Promise<WaPayload>;
    /** "Next 10" (ast:more:<token>): the next page, or null when the token is not one of ours. */
    pageList: (user: AssistantUser, token: string, messageRowId: string) => Promise<{ payload: WaPayload; title: string } | null>;
    /** A product type button (ast:ptype:<type>): that type's catalogue list. */
    listProductType: (user: AssistantUser, assetType: ProductType, messageRowId: string) => Promise<WaPayload>;
    /** A tapped product (ast:prod:<type>:<id>): re-read from the catalogue; null when no longer active. */
    pickProduct: (user: AssistantUser, assetType: ProductType, productId: string) => Promise<ProductSummary | null>;
    /** Confirm tap (ast:c:<id>) → the executor. The ONLY way anything is written. */
    confirmAction: (user: AssistantUser, actionId: string, messageRowId: string) => Promise<WaPayload>;
    /**
     * "Send invite" tap (ast:inv:<leadId>, offered after a conversion) → a
     * PREVIEW of the dealer invite. Proposes only; its own Confirm sends.
     */
    proposeInvite: (user: AssistantUser, leadId: string, messageRowId: string) => Promise<WaPayload>;
    /** Edit tap (ast:e:<id>): remember the card; the next message revises it. Writes nothing. */
    editAction: (user: AssistantUser, actionId: string) => Promise<WaPayload>;
    /**
     * E-396: a location pin while a done visit waits for one → the next proof
     * step (or why the pin was refused). null = no visit waiting: the pin goes
     * the ordinary media way. Optional so a host without it skips the step.
     */
    visitPin?: (user: AssistantUser, msg: InboundMessage, messageRowId: string) => Promise<WaPayload | null>;
    /** E-396: the camera Flow submitted → the visit card with Confirm, or why not. */
    visitPhoto?: (
        user: AssistantUser,
        reply: NonNullable<InboundMessage["flowReply"]>,
        messageRowId: string,
    ) => Promise<{ payload: WaPayload; actionId: string | null }>;
    /**
     * E-401: a PJP tap (ast:pjp:<verb>…) → the plan / a day / a stop card / a
     * pick list, or a write PREVIEW (its Confirm is the ordinary ast:c:). No
     * model. null = not one of the PJP tokens (→ tap_ignored). Optional so a
     * host without PJP skips it.
     */
    pjpTap?: (user: AssistantUser, token: string, messageRowId: string) => Promise<{ payload: WaPayload; note?: { human: string; ai: string } } | null>;
    /** E-401: the typed "PJP" / "mera plan" → this week's plan card, no model. */
    pjpOpen?: (user: AssistantUser, messageRowId: string, text?: string) => Promise<{ payload: WaPayload; note?: { human: string; ai: string } }>;
    /** Cancel tap (ast:x:<id>). */
    cancelAction: (user: AssistantUser, actionId: string) => Promise<WaPayload>;
    /** The old AI number only: "We have moved" for a person now on the Onboarding number, else null. */
    movedReply?: (waPhone: string) => Promise<string | null>;
    /** ASSISTANT_DISABLED, read per message. */
    isDisabled: () => boolean;
    /**
     * A change card is waiting AND it is the last thing we sent — only then is
     * a bare "haan" an attempt to confirm it (otherwise it answers whatever we
     * sent last, and goes to the agent).
     */
    hasPendingAction: (userId: string) => Promise<boolean>;
    /** WA_ASSIST_VOICE_DISABLED, read per message: voice notes get the UC-14 reply. */
    isVoiceDisabled: () => boolean;
    /** Download a voice note and turn it into text. Never throws. */
    transcribeVoice: (user: AssistantUser, audio: { id: string; mimeType: string | null }) => Promise<TranscribeOutcome>;
    /** WA_ASSIST_MEDIA_DISABLED, read per message: photos / PDFs / pins get the UC-14 reply. */
    isMediaDisabled: () => boolean;
    /** Download (photo / PDF) or record (pin) one attachment for this user. Never throws. */
    storeMedia: (user: AssistantUser, msg: InboundMessage, messageRowId: string) => Promise<StoreMediaOutcome>;
    /** Is ANY message from this sender recorded AFTER this row? (album batching, photo-then-text) */
    hasNewerMedia: (waPhone: string, messageRowId: string) => Promise<boolean>;
    sleep: (ms: number) => Promise<void>;
    /** Lease → agent → memory, for one text message. */
    runTextTurn: (user: AssistantUser, text: string, messageRowId: string) => Promise<TextTurnOutcome>;
    /**
     * After a tap is answered: a short human / AI pair in the conversation
     * memory ("[tapped lead …]" + what was shown), so the model knows about it
     * next turn. Never throws; optional so a host without memory can skip it.
     */
    noteTap?: (user: AssistantUser, note: { human: string; ai: string }) => Promise<void>;
    log: (level: "info" | "warn" | "error", msg: string, meta: Record<string, unknown>) => void;
};

export type StoreMediaOutcome =
    | { kind: "stored"; ref: string }
    | { kind: "too_large" }
    | { kind: "unsupported"; mimeType: string | null }
    | { kind: "failed"; error: string };

/** Photos of one album arrive within a second or two; answer once, after they stop. */
export const ALBUM_QUIET_MS = 4000;

const ATTACHMENT_TYPES = new Set(["image", "document", "location"]);

const TAP_RE = /^ast:(c|x|e|lead|inv|more|ptype|prod|pjp):(.+)$/;
const PRODUCT_TYPE_RE = /^(battery|charger|paraphernalia)$/;
const PRODUCT_TAP_RE = /^(battery|charger|paraphernalia):([^:]{1,64})$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A message that is nothing but an attempt to confirm by typing. Only answered
 * deterministically when a preview is actually waiting; otherwise it is an
 * ordinary message for the agent.
 */
const TYPED_CONFIRM_RE =
    /^\s*(yes|yess+|y|yeah|yup|ok|okay|confirm|confirmed|done|haan|haa|han|ha|hanji|haan ji|ji|theek hai|thik hai|thik h|kar do|save|save it|go ahead)\s*[.!👍✅]*\s*$/i;

export function isTypedConfirm(text: string | null | undefined): boolean {
    return TYPED_CONFIRM_RE.test(text ?? "");
}

/**
 * E-401: a message that is nothing but "PJP" / "mera plan" — the plan card,
 * no model. A longer message (a day-wise plan) goes to the agent as usual.
 */
// E-403: "PJP submit" / "week submit" / "plan submit karo" → the week goes to the manager for review (openPjp routes it).
const PJP_ENTRY_RE = /^\s*(pjp|pjp plan|plan|mera plan|aaj ka plan|kal ka plan|week plan|weekly plan|is hafte ka plan|(?:pjp|week|plan|hafta)\s+submit(?:\s+karo|\s+kar\s+do)?|submit\s+(?:pjp|week|plan))\s*[.!?]*\s*$/i;

export function isPjpEntry(text: string | null | undefined): boolean {
    return PJP_ENTRY_RE.test(text ?? "");
}

const NOTE_MAX = 300;

/** A sent reply as one line for memory: lines joined, *bold* stripped, capped. */
function oneLine(body: string): string {
    const s = body.replace(/\*/g, "").split("\n").map((l) => l.trim()).filter(Boolean).join(" · ");
    const chars = [...s];
    return chars.length <= NOTE_MAX ? s : chars.slice(0, NOTE_MAX - 1).join("") + "…";
}

/**
 * The memory note for a tap: what the user did, and what they were shown. The
 * model never ran for it, so without this "save hua?" or "iska number" next
 * turn has nothing to refer to. Pure.
 */
export function tapNote(tap: "c" | "x" | "e" | "lead", rawId: string, payload: WaPayload): { human: string; ai: string } {
    const id = rawId.slice(0, 64);
    const shown = oneLine(payload.body);
    if (tap === "lead") {
        const shop = payload.body.split("\n")[0]?.replace(/\*/g, "").trim() ?? "";
        return { human: `[tapped lead ${id}${shop ? ` "${shop}"` : ""}]`, ai: shown };
    }
    const what = tap === "c" ? "Confirm" : tap === "x" ? "Cancel" : "Edit";
    return { human: `[tapped ${what} on card ${id}]`, ai: shown };
}

/** The memory note for a "Next" tap — the model learns which page the rep is on. Pure. */
export function pageNote(title: string, payload: WaPayload): { human: string; ai: string } {
    return { human: `[tapped Next on "${title.slice(0, 60)}"]`, ai: oneLine(payload.body) };
}

/**
 * The memory note for a tapped product: its exact product_id, so the model's
 * next turn passes THAT to create_quote instead of searching by name. Pure.
 */
export function productNote(p: ProductSummary | null, payload: WaPayload): { human: string; ai: string } {
    const human = p
        ? `[picked product "${p.product_name}" product_id=${p.product_id} asset_type=${p.asset_type} model=${p.model_id}]`
        : "[picked a product that is no longer in the catalogue]";
    return { human: human.slice(0, NOTE_MAX), ai: oneLine(payload.body) };
}

/** Mask a phone for logs: +9198•••••210. */
export function maskPhone(waPhone: string): string {
    return waPhone.length > 7 ? `${waPhone.slice(0, 5)}•••••${waPhone.slice(-3)}` : "•••";
}

export async function routeMessage(msg: InboundMessage, rowId: string, deps: RouterDeps): Promise<void> {
    const started = Date.now();
    const meta = { waMessageId: msg.providerMessageId, phone: maskPhone(msg.waPhone), type: msg.type };
    let userId: string | null = null;
    try {
        // 1. LINK — before identity, so an unlinked number can link.
        const code = msg.type === "text" ? parseLinkCommand(msg.text) : null;
        if (code) {
            const outcome = await deps.verifyLink({ waPhone: msg.waPhone, code, messageRowId: rowId });
            // verifyLink records the handling itself, inside its lock.
            const text =
                outcome.kind === "linked"
                    ? linkedReply(outcome.user.name, outcome.user.role)
                    : outcome.kind === "locked"
                      ? linkLockedReply(outcome.until)
                      : outcome.kind === "ineligible"
                        ? REPLY.unlinked
                        : REPLY.linkInvalid;
            await deps.replyText(msg.waPhone, text, outcome.kind === "linked" ? outcome.user.id : null);
            deps.log("info", "[wa-assist] link attempt", { ...meta, outcome: outcome.kind, latencyMs: Date.now() - started });
            return;
        }

        // 2. Identity — re-resolved on every message.
        const sender = await deps.resolveSender(msg.waPhone);
        if (sender.kind !== "ok") {
            await deps.markHandled(rowId, "unlinked", {
                userId: sender.kind === "revoked" ? sender.userId : null,
            });
            await deps.replyText(msg.waPhone, REPLY.unlinked, null);
            deps.log("info", "[wa-assist] unlinked sender", {
                ...meta,
                resolution: sender.kind === "revoked" ? `revoked:${sender.reason}` : "unlinked",
            });
            return;
        }
        const user = sender.user;
        userId = user.id;

        // 3. Kill switch.
        if (deps.isDisabled()) {
            await deps.markHandled(rowId, "disabled", { userId });
            await deps.replyText(msg.waPhone, REPLY.disabled, userId);
            return;
        }

        const moved = (await deps.movedReply?.(msg.waPhone)) ?? null;
        if (moved) {
            await deps.markHandled(rowId, "moved", { userId });
            await deps.replyText(msg.waPhone, moved, userId);
            return;
        }

        // 4. Taps — never the model.
        // E-396: the camera Flow's submission (a done visit's shop photo).
        if (msg.type === "interactive" && msg.flowReply && deps.visitPhoto) {
            const r = await deps.visitPhoto(user, msg.flowReply, rowId);
            await deps.markHandled(rowId, "visit_photo", { userId, actionId: r.actionId });
            await deps.sendPayload(msg.waPhone, r.payload, userId);
            deps.log("info", "[wa-assist] visit photo", { ...meta, userId, actionId: r.actionId, reply: r.payload.kind, latencyMs: Date.now() - started });
            return;
        }
        if (msg.type === "interactive") {
            const tap = TAP_RE.exec(msg.replyId ?? "");
            // After the reply is out: the tap goes into memory (best effort).
            const remember = async (n: { human: string; ai: string }) => {
                try {
                    await deps.noteTap?.(user, n);
                } catch (err) {
                    deps.log("warn", "[wa-assist] tap note failed", { ...meta, userId, error: err instanceof Error ? err.message : String(err) });
                }
            };
            const note = (kind: "c" | "x" | "e" | "lead", id: string, payload: WaPayload) => remember(tapNote(kind, id, payload));
            if (tap?.[1] === "c" || tap?.[1] === "x") {
                const actionId = UUID_RE.test(tap[2]) ? tap[2] : null;
                const payload =
                    tap[1] === "c"
                        ? await deps.confirmAction(user, tap[2], rowId)
                        : await deps.cancelAction(user, tap[2]);
                await deps.markHandled(rowId, tap[1] === "c" ? "tap_confirm" : "tap_cancel", { userId, actionId });
                await deps.sendPayload(msg.waPhone, payload, userId);
                deps.log("info", "[wa-assist] action tap", { ...meta, userId, actionId, tap: tap[1], latencyMs: Date.now() - started });
                await note(tap[1], tap[2], payload);
                return;
            }
            if (tap?.[1] === "e") {
                const payload = await deps.editAction(user, tap[2]);
                await deps.markHandled(rowId, "tap_edit", { userId, actionId: UUID_RE.test(tap[2]) ? tap[2] : null });
                await deps.sendPayload(msg.waPhone, payload, userId);
                await note("e", tap[2], payload);
                return;
            }
            if (tap?.[1] === "inv") {
                const payload = await deps.proposeInvite(user, tap[2], rowId);
                await deps.markHandled(rowId, "tap_invite", { userId });
                await deps.sendPayload(msg.waPhone, payload, userId);
                return;
            }
            if (tap?.[1] === "lead") {
                const payload = await deps.openLead(user, tap[2], rowId);
                await deps.markHandled(rowId, "tap_lead", { userId });
                await deps.sendPayload(msg.waPhone, payload, userId);
                await note("lead", tap[2], payload);
                return;
            }
            if (tap?.[1] === "more") {
                const page = await deps.pageList(user, tap[2], rowId);
                if (page) {
                    await deps.markHandled(rowId, "tap_more", { userId });
                    await deps.sendPayload(msg.waPhone, page.payload, userId);
                    await remember(pageNote(page.title, page.payload));
                    return;
                }
            }
            if (tap?.[1] === "ptype" && PRODUCT_TYPE_RE.test(tap[2])) {
                const payload = await deps.listProductType(user, tap[2] as ProductType, rowId);
                await deps.markHandled(rowId, "tap_product_type", { userId });
                await deps.sendPayload(msg.waPhone, payload, userId);
                await remember({ human: `[tapped product type ${tap[2]}]`, ai: payload.body.split("\n")[0] ?? "" });
                return;
            }
            const prod = tap?.[1] === "prod" ? PRODUCT_TAP_RE.exec(tap[2]) : null;
            if (prod) {
                const product = await deps.pickProduct(user, prod[1] as ProductType, prod[2]);
                const payload = renderProductPicked(product);
                await deps.markHandled(rowId, "tap_product", { userId });
                await deps.sendPayload(msg.waPhone, payload, userId);
                await remember(productNote(product, payload));
                return;
            }
            // E-401: PJP taps — deterministic; a write ends in a card with Confirm.
            if (tap?.[1] === "pjp" && deps.pjpTap) {
                const r = await deps.pjpTap(user, tap[2], rowId);
                if (r) {
                    await deps.markHandled(rowId, "tap_pjp", { userId });
                    await deps.sendPayload(msg.waPhone, r.payload, userId);
                    deps.log("info", "[wa-assist] pjp tap", { ...meta, userId, tap: tap[2].split(":")[0], reply: r.payload.kind, latencyMs: Date.now() - started });
                    if (r.note) await remember(r.note);
                    return;
                }
            }
            await deps.markHandled(rowId, "tap_ignored", { userId });
            deps.log("info", "[wa-assist] tap ignored", { ...meta, userId, tap: tap?.[1] ?? "unknown" });
            return;
        }

        // 5. Voice notes → text; anything else that is not typed text → UC-14.
        let text: string;
        let transcript: string | undefined;
        let viaMedia = false;
        /** Is the waiting change card the last thing we sent? (a spoken "haan" decides early) */
        let cardIsLatest: boolean | undefined;
        // E-396: a pin answering a done visit's "Send location".
        if (msg.type === "location" && msg.location && deps.visitPin) {
            const payload = await deps.visitPin(user, msg, rowId);
            if (payload) {
                await deps.markHandled(rowId, "visit_pin", { userId });
                await deps.sendPayload(msg.waPhone, payload, userId);
                deps.log("info", "[wa-assist] visit pin", { ...meta, userId, reply: payload.kind, latencyMs: Date.now() - started });
                return;
            }
        }
        if (ATTACHMENT_TYPES.has(msg.type) && !deps.isMediaDisabled()) {
            const stored = await deps.storeMedia(user, msg, rowId);
            if (stored.kind !== "stored") {
                const [handling, reply] =
                    stored.kind === "too_large"
                        ? (["media_too_large", REPLY.mediaTooLarge] as const)
                        : stored.kind === "unsupported"
                          ? (["media_unsupported", REPLY.mediaWrongType] as const)
                          : (["media_failed", REPLY.mediaFailed] as const);
                const error =
                    stored.kind === "failed" ? stored.error : stored.kind === "unsupported" ? `unsupported ${stored.mimeType}` : null;
                await deps.markHandled(rowId, handling, { userId, ...(error ? { error } : {}) });
                await deps.replyText(msg.waPhone, reply, userId);
                deps.log(stored.kind === "failed" ? "warn" : "info", "[wa-assist] media not stored", { ...meta, userId, outcome: stored.kind, error });
                return;
            }
            await deps.sleep(ALBUM_QUIET_MS);
            if (await deps.hasNewerMedia(msg.waPhone, rowId)) {
                // A later message — another photo, or the text typed right
                // after this one — will answer for all of them.
                await deps.markHandled(rowId, "media_batched", { userId });
                deps.log("info", "[wa-assist] media batched", { ...meta, userId, ref: stored.ref });
                return;
            }
            viaMedia = true;
            text = msg.media?.caption ?? "";
        } else if (msg.type === "audio" && !deps.isVoiceDisabled()) {
            const sttStarted = Date.now();
            const heard: TranscribeOutcome = msg.audio
                ? await deps.transcribeVoice(user, msg.audio)
                : { kind: "failed", error: "audio message without a media id" };
            if (heard.kind !== "ok") {
                const [handling, reply] =
                    heard.kind === "no_speech"
                        ? (["voice_no_speech", REPLY.voiceNoSpeech] as const)
                        : heard.kind === "too_long"
                          ? (["voice_too_long", REPLY.voiceTooLong] as const)
                          : heard.kind === "unsupported"
                            ? (["voice_unsupported", REPLY.voiceFailed] as const)
                            : (["voice_failed", REPLY.voiceFailed] as const);
                const error =
                    heard.kind === "failed" ? heard.error : heard.kind === "unsupported" ? `unsupported ${heard.mimeType}` : null;
                await deps.markHandled(rowId, handling, { userId, ...(error ? { error } : {}) });
                await deps.replyText(msg.waPhone, reply, userId);
                deps.log(heard.kind === "failed" ? "warn" : "info", "[wa-assist] voice not usable", {
                    ...meta,
                    userId,
                    outcome: heard.kind,
                    error,
                    sttMs: Date.now() - sttStarted,
                });
                return;
            }
            transcript = heard.text;
            text = heard.text;
            // Decided BEFORE the "heard" echo goes out — the echo becomes our
            // latest message and would hide the card the "haan" was meant for.
            if (isTypedConfirm(text)) cardIsLatest = await deps.hasPendingAction(userId);
            // Shown on its own, before the answer: a preview body is never squeezed.
            await deps.replyText(msg.waPhone, heardReply(heard.text), userId);
            deps.log("info", "[wa-assist] voice transcribed", {
                ...meta,
                userId,
                chars: heard.text.length,
                sttMs: Date.now() - sttStarted,
            });
        } else if (msg.type !== "text") {
            await deps.markHandled(rowId, "media", { userId });
            await deps.replyText(
                msg.waPhone,
                deps.isVoiceDisabled() ? REPLY.media : deps.isMediaDisabled() ? REPLY.mediaNotVoice : REPLY.mediaUnsupportedKind,
                userId,
            );
            deps.log("info", "[wa-assist] media", { ...meta, userId });
            return;
        } else {
            text = msg.text ?? "";
        }

        // 6. Text — typed, or a voice note's transcript (stored on the row for review).
        const logged = transcript !== undefined ? { userId, text: transcript } : { userId };
        // Only when the card is our latest message: after a list or an answer,
        // "haan / ok" answers THAT, and goes to the agent.
        if (!viaMedia && isTypedConfirm(text) && (cardIsLatest ?? (await deps.hasPendingAction(userId)))) {
            await deps.markHandled(rowId, "typed_confirm", logged);
            await deps.replyText(msg.waPhone, REPLY.tapConfirm, userId);
            return;
        }

        // E-401: "PJP" / "mera plan" on its own → the plan card, no model.
        if (!viaMedia && deps.pjpOpen && isPjpEntry(text)) {
            const r = await deps.pjpOpen(user, rowId, text ?? undefined);
            await deps.markHandled(rowId, "pjp_text", logged);
            await deps.sendPayload(msg.waPhone, r.payload, userId);
            deps.log("info", "[wa-assist] pjp entry", { ...meta, userId, reply: r.payload.kind, latencyMs: Date.now() - started });
            if (r.note) {
                try {
                    await deps.noteTap?.(user, r.note);
                } catch (err) {
                    deps.log("warn", "[wa-assist] tap note failed", { ...meta, userId, error: err instanceof Error ? err.message : String(err) });
                }
            }
            return;
        }

        const outcome = await deps.runTextTurn(user, text, rowId);
        if (outcome.kind === "busy") {
            await deps.markHandled(rowId, "text_busy", logged);
            await deps.replyText(msg.waPhone, REPLY.busy, userId);
        } else if (outcome.kind === "not_configured") {
            await deps.markHandled(rowId, "text_not_configured", logged);
            await deps.replyText(msg.waPhone, REPLY.notReady, userId);
            deps.log("error", "[wa-assist] agent not configured (WA_ASSIST_GEMINI_API_KEY)", meta);
        } else {
            await deps.markHandled(rowId, viaMedia ? "media_agent" : "text_agent", logged);
            await deps.sendPayload(msg.waPhone, outcome.payload, userId);
            deps.log("info", "[wa-assist] turn", {
                ...meta,
                userId,
                voice: transcript !== undefined,
                media: viaMedia,
                modelCalls: outcome.modelCalls,
                toolCalls: outcome.toolCalls,
                latencyMs: Date.now() - started,
            });
        }
    } catch (err) {
        deps.log("error", "[wa-assist] turn failed", {
            ...meta,
            userId,
            error: err instanceof Error ? err.message : String(err),
        });
        try {
            await deps.markHandled(rowId, "error", {
                userId,
                error: err instanceof Error ? err.message : String(err),
            });
        } catch {
            // The log line above is the record of last resort.
        }
        await deps.replyText(msg.waPhone, REPLY.genericError, userId);
    }
}
