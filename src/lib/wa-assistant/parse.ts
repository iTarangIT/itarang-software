// Meta WhatsApp Cloud API webhook payload → typed events, Zod-validated.
//
// Every event carries the phone_number_id it was addressed to (from the
// change's metadata), so the route can drop anything that is not the
// Assistant's number (BRD §8.6 "each webhook drops events for the other's").
//
// A button/list tap is ONLY ever `interactive` with a `replyId` taken from
// Meta's interactive.button_reply / list_reply object. Typed text that happens
// to look like "ast:c:…" stays `text` — the executor is reachable from a real
// tap and nothing else (Invariant 2).

import { z } from "zod";

const Phone = z.string().regex(/^\d{8,15}$/);

const InteractiveSchema = z.object({
    type: z.string(),
    button_reply: z.object({ id: z.string().max(256), title: z.string().optional() }).optional(),
    list_reply: z.object({ id: z.string().max(256), title: z.string().optional() }).optional(),
    /** E-396: a submitted WhatsApp Flow (the camera-only shop photo form). */
    nfm_reply: z.object({ response_json: z.string().max(20_000), name: z.string().optional() }).optional(),
});

const MessageSchema = z.object({
    id: z.string().min(1).max(256),
    from: Phone,
    timestamp: z.string().optional(),
    type: z.string().min(1),
    text: z.object({ body: z.string() }).optional(),
    interactive: InteractiveSchema.optional(),
    /** E-401: a quick-reply tap on a TEMPLATE message arrives as type "button", not "interactive". */
    button: z.object({ payload: z.string().max(256), text: z.string().max(256).optional() }).optional(),
    audio: z
        .object({ id: z.string().min(1).max(256), mime_type: z.string().max(100).optional(), voice: z.boolean().optional() })
        .optional(),
    image: z
        .object({ id: z.string().min(1).max(256), mime_type: z.string().max(100).optional(), caption: z.string().max(3000).optional() })
        .optional(),
    document: z
        .object({
            id: z.string().min(1).max(256),
            mime_type: z.string().max(100).optional(),
            filename: z.string().max(300).optional(),
            caption: z.string().max(3000).optional(),
        })
        .optional(),
    location: z
        .object({
            latitude: z.number().min(-90).max(90),
            longitude: z.number().min(-180).max(180),
            name: z.string().max(300).optional(),
            address: z.string().max(500).optional(),
        })
        .optional(),
});

const StatusSchema = z.object({
    id: z.string().min(1).max(256),
    status: z.string().min(1),
    recipient_id: z.string().optional(),
    errors: z.array(z.unknown()).optional(),
});

const ChangeSchema = z.object({
    field: z.string().optional(),
    value: z.object({
        metadata: z.object({ phone_number_id: z.string().min(1) }),
        messages: z.array(z.unknown()).optional(),
        statuses: z.array(z.unknown()).optional(),
    }),
});

const EnvelopeSchema = z.object({
    object: z.literal("whatsapp_business_account"),
    entry: z.array(z.object({ changes: z.array(z.unknown()).default([]) })),
});

/** Non-text kinds. audio (a voice note) is transcribed by the router; the rest get the fixed UC-14 reply. */
export const MEDIA_TYPES = ["audio", "image", "document", "sticker", "video", "location", "contacts"] as const;

export type InboundMessage = {
    kind: "message";
    phoneNumberId: string;
    providerMessageId: string;
    /** Sender in E.164 WITH the leading '+', from Meta — never from message text. */
    waPhone: string;
    /** Meta's type, or "unsupported" when the object failed validation. */
    type: string;
    /** Body for `text`; the tapped title for `interactive` (display/log only). */
    text: string | null;
    /** Only for a genuine interactive button/list reply. */
    replyId: string | null;
    /** Only for `audio` (a voice note or an audio file): Meta's media id, to download it. */
    audio?: { id: string; mimeType: string | null } | null;
    /** Only for `image` / `document`: Meta's media id to download, and the rep's caption. */
    media?: { kind: "image" | "document"; id: string; mimeType: string | null; fileName: string | null; caption: string | null } | null;
    /**
     * E-396: a submitted Flow (interactive nfm_reply) — its flow_token and the
     * photo(s) it carried, as Meta media ids (downloaded like any image).
     */
    flowReply?: { token: string | null; photos: { id: string; mimeType: string | null; sha256: string | null }[] } | null;
    /** Only for `location`: the pin as sent (a static pin — WhatsApp does not deliver live location to bots). */
    location?: { lat: number; lng: number; name: string | null; address: string | null } | null;
    raw: unknown;
};

export type StatusEvent = {
    kind: "status";
    phoneNumberId: string;
    /** The OUTBOUND message's wamid. */
    providerMessageId: string;
    status: string;
    raw: unknown;
};

export type WebhookEvent = InboundMessage | StatusEvent;

export type ParseResult =
    | { ok: true; events: WebhookEvent[]; skipped: number }
    | { ok: false; error: string };

export function toE164(metaPhone: string): string {
    return `+${metaPhone}`;
}

function parseMessage(phoneNumberId: string, raw: unknown): InboundMessage | null {
    const m = MessageSchema.safeParse(raw);
    if (!m.success) {
        // Keep the event if it has an id and sender — it is still an inbound
        // message that must be deduped, logged and answered — but treat its
        // content as unsupported rather than trusting any of it.
        const loose = z.object({ id: z.string().min(1).max(256), from: Phone }).safeParse(raw);
        if (!loose.success) return null;
        return {
            kind: "message",
            phoneNumberId,
            providerMessageId: loose.data.id,
            waPhone: toE164(loose.data.from),
            type: "unsupported",
            text: null,
            replyId: null,
            raw,
        };
    }
    const msg = m.data;
    let text: string | null = null;
    let replyId: string | null = null;
    if (msg.type === "text") {
        text = msg.text?.body ?? "";
    } else if (msg.type === "interactive") {
        const reply = msg.interactive?.button_reply ?? msg.interactive?.list_reply;
        replyId = reply?.id ?? null;
        text = reply?.title ?? null;
    } else if (msg.type === "button" && msg.button) {
        // E-401: a template's quick-reply button — a genuine tap, routed like an interactive reply.
        replyId = msg.button.payload;
        text = msg.button.text ?? null;
    }
    const flowReply = msg.type === "interactive" && msg.interactive?.nfm_reply ? parseFlowResponse(msg.interactive.nfm_reply.response_json) : null;
    const audio = msg.type === "audio" && msg.audio ? { id: msg.audio.id, mimeType: msg.audio.mime_type ?? null } : null;
    const file = msg.type === "image" ? msg.image : msg.type === "document" ? msg.document : undefined;
    const media = file
        ? {
              kind: msg.type as "image" | "document",
              id: file.id,
              mimeType: file.mime_type ?? null,
              fileName: msg.type === "document" ? (msg.document?.filename ?? null) : null,
              caption: file.caption?.trim() || null,
          }
        : null;
    // The caption is what the row's `text` shows in the log.
    if (media?.caption) text = media.caption;
    const location =
        msg.type === "location" && msg.location
            ? {
                  lat: msg.location.latitude,
                  lng: msg.location.longitude,
                  name: msg.location.name?.trim() || null,
                  address: msg.location.address?.trim() || null,
              }
            : null;
    return {
        kind: "message",
        phoneNumberId,
        providerMessageId: msg.id,
        waPhone: toE164(msg.from),
        type: msg.type === "button" && msg.button ? "interactive" : msg.type,
        text,
        replyId,
        audio,
        media,
        location,
        flowReply,
        raw,
    };
}

const FlowPhoto = z.object({
    id: z.string().min(1).max(256),
    mime_type: z.string().max(100).optional(),
    sha256: z.string().max(200).optional(),
});

/**
 * E-396: a Flow's response_json → its token and photos. Any array of
 * { id, mime_type } in it counts as photos (the form's one PhotoPicker).
 * Never throws: unreadable JSON is a reply with no token and no photos.
 */
export function parseFlowResponse(json: string): NonNullable<InboundMessage["flowReply"]> {
    let obj: unknown;
    try {
        obj = JSON.parse(json);
    } catch {
        return { token: null, photos: [] };
    }
    if (!obj || typeof obj !== "object") return { token: null, photos: [] };
    const rec = obj as Record<string, unknown>;
    const token = typeof rec.flow_token === "string" ? rec.flow_token.slice(0, 200) : null;
    const photos: NonNullable<InboundMessage["flowReply"]>["photos"] = [];
    for (const v of Object.values(rec)) {
        if (!Array.isArray(v)) continue;
        for (const item of v) {
            const p = FlowPhoto.safeParse(item);
            if (p.success) photos.push({ id: p.data.id, mimeType: p.data.mime_type ?? null, sha256: p.data.sha256 ?? null });
        }
    }
    return { token, photos };
}

export function parseWebhook(rawBody: string): ParseResult {
    let json: unknown;
    try {
        json = JSON.parse(rawBody);
    } catch {
        return { ok: false, error: "invalid JSON" };
    }
    const env = EnvelopeSchema.safeParse(json);
    if (!env.success) return { ok: false, error: "not a whatsapp_business_account payload" };

    const events: WebhookEvent[] = [];
    let skipped = 0;
    for (const entry of env.data.entry) {
        for (const rawChange of entry.changes) {
            const change = ChangeSchema.safeParse(rawChange);
            if (!change.success) {
                skipped++;
                continue;
            }
            const { metadata, messages = [], statuses = [] } = change.data.value;
            for (const rawStatus of statuses) {
                const s = StatusSchema.safeParse(rawStatus);
                if (!s.success) {
                    skipped++;
                    continue;
                }
                events.push({
                    kind: "status",
                    phoneNumberId: metadata.phone_number_id,
                    providerMessageId: s.data.id,
                    status: s.data.status,
                    raw: rawStatus,
                });
            }
            for (const rawMsg of messages) {
                const msg = parseMessage(metadata.phone_number_id, rawMsg);
                if (msg) events.push(msg);
                else skipped++;
            }
        }
    }
    return { ok: true, events, skipped };
}
