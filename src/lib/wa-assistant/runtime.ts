// Production wiring for the router: real DB, real Graph client, the real
// agent, the log. Kept apart from router.ts so the router's decisions are
// tested with fakes.

import { log } from "@/lib/log";
import { assistantConfig } from "@/lib/assistant/config";
import { setActionMessageId } from "@/lib/assistant/actions";
import { cancelAction, executeAction } from "@/lib/assistant/executor";
import { beginEdit } from "@/lib/assistant/edit";
import { agentTurn, runToolDirect } from "@/lib/assistant/turn";
import { appendHistory } from "@/lib/assistant/memory";
import { waAssistEnv, type WaAssistEnv } from "./env";
import { WaAssistClient, type SendResult } from "./client";
import { resolveSender } from "./identity";
import { verifyLinkCode } from "./link";
import { withUserLease } from "./lock";
import { hasNewerInbound, markHandled, pendingCardIsLatest, recordOutbound } from "./messages";
import { isAcceptedMime, MAX_MEDIA_BYTES, normalizeMediaMime, storeLocation, storeMediaFile } from "@/lib/assistant/media";
import { decodeMore, renderLeadCard, renderPreview, renderTapOutcome, renderTurn, type WaPayload } from "./render";
import { loadCatalogue } from "@/lib/assistant/tools/quotes";
import type { RouterDeps } from "./router";
import type { AssistantUser } from "@/lib/assistant/types";
import {
    hedgeTranscription,
    MAX_VOICE_BYTES,
    transcribeVoice,
    transcribeWithOpenRouter,
    type Transcriber,
} from "./voice/transcribe";
import { loadVoiceVocab } from "./voice/vocab";
import { voiceConfig } from "./voice/config";
import { acceptVisitPhoto, acceptVisitPin } from "./visitProof";
import { handlePjpTap, openPjp } from "./pjpTaps";
import { REPLY } from "./replies";

const LEAD_NOT_FOUND = "I couldn't find that lead.";

/** An Edit tap: the card stays as it is until the rep says what to change. */
export async function editActionPayload(user: AssistantUser, actionId: string): Promise<WaPayload> {
    const o = await beginEdit(actionId, user);
    if (o.kind === "editing") {
        return {
            kind: "text",
            body: `✏️ Kya badalna hai? Bas change likhiye — jaise "follow-up parso 4 baje" ya "temperature hot". (${o.title})`,
        };
    }
    return renderTapOutcome(o);
}

/** A "Send invite" tap: run invite_dealer_onboarding directly (no model) → its preview, or why not. */
export async function proposeInvitePayload(user: AssistantUser, leadId: string, messageRowId: string): Promise<WaPayload> {
    const r = await runToolDirect(user, "invite_dealer_onboarding", { lead_id: leadId }, { messageId: messageRowId });
    if (r.kind === "preview") return renderPreview(r.preview, r.action_id, { edit: false });
    if (r.kind === "declined") return { kind: "text", body: r.reason };
    return { kind: "text", body: LEAD_NOT_FOUND };
}

/**
 * A "Next 10" tap: the same list tool, next page, through runToolDirect (the
 * tool's schema and the user's scope again — the token grants nothing). Null
 * for a token that doesn't decode.
 */
export async function pageListPayload(
    user: AssistantUser,
    token: string,
    messageRowId: string,
): Promise<{ payload: WaPayload; title: string } | null> {
    const next = decodeMore(token);
    if (!next) return null;
    const result = await runToolDirect(user, next.tool, { ...next.args, page: next.page }, { messageId: messageRowId });
    const title = "title" in result && typeof result.title === "string" ? result.title : next.tool.replace(/_/g, " ");
    return { payload: renderTurn({ text: "", results: [{ tool: next.tool, result }] }), title: `${title} page ${next.page}` };
}

/**
 * One outbound message: send, log the row, bind a preview's wamid to its
 * action. Shared by the router's replies and the PJP pushes (E-401). Never
 * throws; the result says whether Meta accepted it.
 */
export async function sendTracked(
    client: WaAssistClient,
    waPhone: string,
    payload: WaPayload,
    userId: string | null,
    logFn: RouterDeps["log"],
): Promise<SendResult> {
    try {
        const res =
            payload.kind === "list"
                ? await client.sendList(waPhone, {
                      body: payload.body,
                      button: payload.button,
                      header: payload.header,
                      rows: payload.rows,
                  })
                : payload.kind === "buttons"
                  ? await client.sendButtons(waPhone, payload.body, payload.buttons)
                  : payload.kind === "location_request"
                    ? await client.sendLocationRequest(waPhone, payload.body)
                    : payload.kind === "flow"
                      ? await client.sendFlow(waPhone, payload)
                      : payload.kind === "template"
                        ? await client.sendTemplate(waPhone, payload)
                        : await client.sendText(waPhone, payload.body);
        const actionId = payload.kind === "buttons" ? (payload.actionId ?? null) : null;
        await recordOutbound({
            waPhone,
            userId,
            type: payload.kind,
            text: payload.body,
            wamid: res.ok ? res.wamid : null,
            error: res.ok ? null : res.error,
            actionId,
            raw:
                payload.kind === "list"
                    ? { rows: payload.rows.map((r) => r.id) }
                    : payload.kind === "buttons"
                      ? { buttons: payload.buttons.map((b) => b.id) }
                      : payload.kind === "flow"
                        ? { flow_id: payload.flowId, flow_token: payload.token }
                        : payload.kind === "template"
                          ? { template: payload.name, buttons: payload.buttons.map((b) => b.payload) }
                          : null,
        });
        if (actionId && res.ok) await setActionMessageId(actionId, res.wamid);
        if (!res.ok) logFn("error", "[wa-assist] send failed", { status: res.status, error: res.error });
        return res;
    } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        logFn("error", "[wa-assist] reply failed", { error });
        return { ok: false, error };
    }
}

let assistantClient: WaAssistClient | null = null;

/** E-401: the PJP pushes' sender — the Assistant number, the same outbound log. Throws when WA_ASSIST_* is not set. */
export async function sendFromAssistant(waPhone: string, payload: WaPayload, userId: string | null): Promise<SendResult> {
    if (!assistantClient) assistantClient = new WaAssistClient(waAssistEnv());
    return sendTracked(assistantClient, waPhone, payload, userId, (level, msg, meta) => log[level](msg, meta));
}

export function defaultRouterDeps(env: WaAssistEnv): RouterDeps {
    const client = new WaAssistClient(env);
    const logFn: RouterDeps["log"] = (level, msg, meta) => log[level](msg, meta);

    // A list or report that isn't the last page carries a "Next 10" follow-up:
    // sent after it, in order (a failed first send still lets the button go out).
    const sendPayload: RouterDeps["sendPayload"] = async (waPhone, payload, userId) => {
        await sendOne(waPhone, payload, userId);
        if (payload.kind !== "buttons" && payload.followUp) await sendOne(waPhone, payload.followUp, userId);
    };

    const sendOne: RouterDeps["sendPayload"] = async (waPhone, payload, userId) => {
        await sendTracked(client, waPhone, payload, userId, logFn);
    };

    return {
        verifyLink: ({ waPhone, code, messageRowId }) =>
            verifyLinkCode({ waPhone, code, messageRowId, secret: env.WA_ASSIST_APP_SECRET }),
        resolveSender,
        markHandled,
        replyText: (waPhone, text, userId) => sendPayload(waPhone, { kind: "text", body: text }, userId),
        sendPayload,
        openLead: async (user, leadId, messageRowId): Promise<WaPayload> => {
            const result = await runToolDirect(user, "get_lead_details", { lead_id: leadId }, { messageId: messageRowId });
            return {
                kind: "text",
                body: result.kind === "lead" ? renderLeadCard(result.lead) : LEAD_NOT_FOUND,
            };
        },
        pageList: pageListPayload,
        listProductType: async (user, assetType, messageRowId) => {
            const result = await runToolDirect(user, "product_catalogue", { asset_type: assetType }, { messageId: messageRowId });
            return renderTurn({ text: "", results: [{ tool: "product_catalogue", result }] });
        },
        pickProduct: async (_user, assetType, productId) =>
            (await loadCatalogue()).find((p) => p.asset_type === assetType && p.product_id === productId) ?? null,
        proposeInvite: proposeInvitePayload,
        editAction: editActionPayload,
        confirmAction: async (user, actionId, messageRowId) =>
            renderTapOutcome(await executeAction(actionId, user, { messageId: messageRowId })),
        cancelAction: async (user, actionId) => renderTapOutcome(await cancelAction(actionId, user)),
        // E-396 — a done visit's proof. Under the user's lease: an agent turn
        // running at the same moment could supersede the card mid-step.
        visitPin: async (user, msg) => {
            if (!msg.location) return null;
            const pin = msg.location;
            const leased = await withUserLease(user.id, () => acceptVisitPin(user, pin));
            return leased.ok ? leased.value : { kind: "text", body: REPLY.busy };
        },
        visitPhoto: async (user, reply) => {
            const leased = await withUserLease(user.id, () =>
                acceptVisitPhoto(user, reply, (id, max) => client.downloadMedia(id, max)),
            );
            return leased.ok ? leased.value : { payload: { kind: "text", body: REPLY.busy }, actionId: null };
        },
        // E-401 — PJP taps and the typed "PJP": deterministic, under the user's
        // lease (a tap may create a card; an agent turn running at the same
        // moment would supersede it mid-step).
        pjpTap: async (user, token, messageRowId) => {
            const leased = await withUserLease(user.id, () => handlePjpTap(user, token, messageRowId));
            return leased.ok ? leased.value : { payload: { kind: "text", body: REPLY.busy } };
        },
        pjpOpen: async (user, messageRowId, text) => {
            const leased = await withUserLease(user.id, () => openPjp(user, messageRowId, new Date(), text));
            return leased.ok ? leased.value : { payload: { kind: "text", body: REPLY.busy } };
        },
        isDisabled: () => assistantConfig().disabled,
        isVoiceDisabled: () => voiceConfig().disabled,
        transcribeVoice: async (user, audio) => {
            // The spelling hints load while the audio downloads.
            const [media, vocab] = await Promise.all([
                client.downloadMedia(audio.id, MAX_VOICE_BYTES),
                loadVoiceVocab(user),
            ]);
            if (!media.ok) {
                return media.tooLarge ? { kind: "too_long" } : { kind: "failed", error: `download: ${media.error}` };
            }
            const cfg = voiceConfig();
            const mimeType = audio.mimeType ?? media.mimeType;
            const direct: Transcriber = (signal) =>
                transcribeVoice({
                    bytes: media.bytes,
                    mimeType,
                    apiKey: assistantConfig().apiKey,
                    model: cfg.model,
                    vocab,
                    signal,
                });
            // Paid OpenRouter first; the free key races it only when it is slow or fails.
            const paid = cfg.openRouter;
            const { outcome, via } = paid
                ? await hedgeTranscription(
                      (signal) => transcribeWithOpenRouter({ bytes: media.bytes, mimeType, ...paid, vocab, signal }),
                      direct,
                  )
                : await hedgeTranscription(direct, null);
            if (paid && via === "backup") {
                logFn("warn", "[wa-assist] voice transcribed by the free-key backup", { userId: user.id, outcome: outcome.kind });
            }
            return outcome;
        },
        // E-311 — photos / PDFs / location pins. WA_ASSIST_MEDIA_DISABLED=true → the UC-14 reply.
        isMediaDisabled: () => (process.env.WA_ASSIST_MEDIA_DISABLED ?? "").trim().toLowerCase() === "true",
        storeMedia: async (user, msg, messageRowId) => {
            try {
                if (msg.type === "location") {
                    if (!msg.location) return { kind: "failed", error: "location message without coordinates" };
                    const row = await storeLocation({
                        userId: user.id,
                        sourceMessageId: messageRowId,
                        latitude: msg.location.lat,
                        longitude: msg.location.lng,
                        name: msg.location.name,
                        address: msg.location.address,
                    });
                    return { kind: "stored", ref: row.ref };
                }
                const m = msg.media;
                if (!m) return { kind: "failed", error: `${msg.type} message without a media id` };
                // A Word / Excel file is refused before downloading it.
                if (m.mimeType && !isAcceptedMime(m.mimeType)) return { kind: "unsupported", mimeType: m.mimeType };
                const media = await client.downloadMedia(m.id, MAX_MEDIA_BYTES);
                if (!media.ok) return media.tooLarge ? { kind: "too_large" } : { kind: "failed", error: `download: ${media.error}` };
                const mime = normalizeMediaMime(m.mimeType ?? media.mimeType);
                if (!mime || !isAcceptedMime(mime)) return { kind: "unsupported", mimeType: mime };
                const row = await storeMediaFile({
                    userId: user.id,
                    sourceMessageId: messageRowId,
                    kind: m.kind,
                    bytes: media.bytes,
                    mimeType: mime,
                    fileName: m.fileName,
                    caption: m.caption,
                });
                return { kind: "stored", ref: row.ref };
            } catch (err) {
                return { kind: "failed", error: err instanceof Error ? err.message : String(err) };
            }
        },
        hasNewerMedia: hasNewerInbound,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        hasPendingAction: pendingCardIsLatest,
        runTextTurn: async (user, text, messageRowId) => {
            const leased = await withUserLease(user.id, () => agentTurn(user, text, { messageId: messageRowId }));
            if (!leased.ok) return { kind: "busy" };
            const r = leased.value;
            if (r.kind === "ok") {
                if (r.usedBackup) logFn("warn", "[wa-assist] agent turn used the OpenRouter backup", { userId: user.id });
                return {
                    kind: "ok",
                    payload: renderTurn(r),
                    modelCalls: r.modelCalls,
                    toolCalls: r.results.length,
                };
            }
            // no_tools cannot follow a resolved asm/ISR identity; treat as misconfiguration.
            return { kind: "not_configured" };
        },
        // Under the lease: a running agent turn saves the history it loaded,
        // so a note appended mid-turn would be overwritten. Waits for it instead.
        noteTap: async (user, note) => {
            try {
                const leased = await withUserLease(user.id, () => appendHistory(user.id, note));
                if (!leased.ok) logFn("warn", "[wa-assist] tap note skipped: conversation busy", { userId: user.id });
            } catch (err) {
                logFn("warn", "[wa-assist] tap note failed", { userId: user.id, error: err instanceof Error ? err.message : String(err) });
            }
        },
        log: logFn,
    };
}
