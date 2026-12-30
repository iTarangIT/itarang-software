// E-401 — one PJP push to one ASM from the Assistant number.
//
// Inside Meta's 24-hour customer-service window (the ASM wrote to the number
// in the last 24 h) an interactive message goes out as is. Outside it only an
// approved utility TEMPLATE may be sent: the kind's template from
// WA_ASSIST_PJP_TEMPLATES, with the same button payloads, so a tap lands in
// pjpTaps.ts either way. No template configured → skipped and logged; the ASM
// can always type "PJP". An ASM whose AI is switched on for the Onboarding number
// (staff-ai) gets it from there, against that number's own 24-hour window. Phone = the ACTIVE assistant binding only — an
// unlinked number could not tap back into the router.

import { log } from "@/lib/log";
import type { WaPayload } from "@/lib/wa-assistant/render";
import type { PushCard } from "@/lib/wa-assistant/renderPjp";
import { parsePjpTemplates, readWaAssistEnv, type PjpTemplate, type PjpTemplateKind } from "@/lib/wa-assistant/env";

export type PushOutcome = "sent" | "sent_template" | "skipped_no_template" | "skipped_no_phone" | "failed";

export type PushDeps = {
    within24h: (waPhone: string) => Promise<boolean>;
    send: (waPhone: string, payload: WaPayload, userId: string | null) => Promise<{ ok: boolean; error?: string }>;
    templates: Partial<Record<PjpTemplateKind, PjpTemplate>>;
};

export type PushTarget = { user_id: string; name: string; wa_phone: string | null };

/** The template message for a card: body params + quick-reply payloads, in order. Pure. */
export function templatePayload(card: PushCard, t: PjpTemplate): WaPayload {
    return {
        kind: "template",
        body: card.payload.body,
        name: t.name,
        language: t.language,
        bodyParams: card.template.bodyParams,
        buttons: card.template.buttons.slice(0, 3).map((payload, index) => ({ index, payload })),
    };
}

export async function pushTo(target: PushTarget, kind: PjpTemplateKind, card: PushCard, deps: PushDeps): Promise<PushOutcome> {
    if (!target.wa_phone) return "skipped_no_phone";
    const open = await deps.within24h(target.wa_phone);
    if (open) {
        const r = await deps.send(target.wa_phone, card.payload, target.user_id);
        return r.ok ? "sent" : "failed";
    }
    const t = deps.templates[kind];
    if (!t) {
        log.info("[pjp] push skipped: outside 24h and no template", { kind, userId: target.user_id });
        return "skipped_no_template";
    }
    const r = await deps.send(target.wa_phone, templatePayload(card, t), target.user_id);
    return r.ok ? "sent_template" : "failed";
}

let cached: PushDeps | null = null;

/** The real deps: the Assistant client + outbound log, the 24-h check, the env templates. Null when WA_ASSIST_* is not set. */
export async function defaultPushDeps(): Promise<PushDeps | null> {
    if (cached) return cached;
    const env = readWaAssistEnv();
    if (!env.ok) {
        log.warn("[pjp] pushes off: WhatsApp Assistant not configured", { problems: env.problems });
        return null;
    }
    const { sendFromAssistant } = await import("@/lib/wa-assistant/runtime");
    const { hasInboundWithin24h } = await import("@/lib/wa-assistant/messages");
    const { usesOneNumber } = await import("@/lib/staff-ai/access");
    const { onboardingWindowOpen, sendFromOnboardingNumber } = await import("@/lib/staff-ai/run");
    const assistantNumberId = env.env.WA_ASSIST_PHONE_NUMBER_ID;
    cached = {
        within24h: async (waPhone) =>
            (await usesOneNumber(waPhone)) ? onboardingWindowOpen(waPhone) : hasInboundWithin24h(waPhone, assistantNumberId),
        send: async (waPhone, payload, userId) => {
            const send = (await usesOneNumber(waPhone)) ? sendFromOnboardingNumber : sendFromAssistant;
            const r = await send(waPhone, payload, userId);
            return r.ok ? { ok: true } : { ok: false, error: r.error };
        },
        templates: parsePjpTemplates(env.env.WA_ASSIST_PJP_TEMPLATES),
    };
    return cached;
}

/** Tally outcomes for digest_runs counts. */
export function tally(outcomes: PushOutcome[]): Record<PushOutcome, number> {
    const t: Record<PushOutcome, number> = { sent: 0, sent_template: 0, skipped_no_template: 0, skipped_no_phone: 0, failed: 0 };
    for (const o of outcomes) t[o]++;
    return t;
}
