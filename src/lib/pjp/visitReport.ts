/**
 * E-403 (7 Dec) — the visit report: the ASM's voice note (WhatsApp, already
 * transcribed by the Assistant) or typed report (web) → what was discussed,
 * what was completed, what is pending, the next step, and whether the planned
 * purpose was achieved. Extracted with Gemini (same REST call as the voice
 * transcriber, injectable fetch); when there is no key or the model fails the
 * words are kept as they came — a report is never lost to the extraction.
 *
 * Pure parts (prompt, parse, fallback) are unit-tested; the network call is not.
 */
import { PURPOSE_LABEL, isAchieved, isPurpose, type Achieved, type PjpPurpose, type PjpSource, type VisitReport } from "./pjpRules";

export const GENAI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
export const MAX_REPORT_CHARS = 2000;
const MAX_ITEMS = 6;
const MAX_ITEM_CHARS = 160;

export type Extracted = {
    summary: string;
    discussed: string[];
    completed: string[];
    pending: string[];
    next_step: string | null;
    achieved: Achieved | null;
};

/** The words as stored: one line, capped. */
export function cleanReportText(raw: string): string {
    const t = raw.replace(/\s+/g, " ").trim();
    return [...t].slice(0, MAX_REPORT_CHARS).join("");
}

const list = (v: unknown): string[] =>
    Array.isArray(v)
        ? v
              .filter((x): x is string => typeof x === "string")
              .map((x) => x.replace(/\s+/g, " ").trim())
              .filter(Boolean)
              .map((x) => [...x].slice(0, MAX_ITEM_CHARS).join(""))
              .slice(0, MAX_ITEMS)
        : [];

/** A model reply (or a tool's arguments) → the fields, every one bounded. Null when it is not a report. */
export function parseExtracted(raw: unknown): Extracted | null {
    let j: unknown = raw;
    if (typeof raw === "string") {
        const body = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
        try {
            j = JSON.parse(body);
        } catch {
            return null;
        }
    }
    if (!j || typeof j !== "object") return null;
    const o = j as Record<string, unknown>;
    const summary = typeof o.summary === "string" ? cleanReportText(o.summary).slice(0, 300) : "";
    const next = typeof o.next_step === "string" && o.next_step.trim() ? cleanReportText(o.next_step).slice(0, MAX_ITEM_CHARS) : null;
    // Case-tolerant: a model without the response schema may answer "Yes" / "PARTIAL".
    const ach = typeof o.achieved === "string" ? o.achieved.trim().toLowerCase() : null;
    const achieved = isAchieved(ach) ? ach : null;
    const out: Extracted = { summary, discussed: list(o.discussed), completed: list(o.completed), pending: list(o.pending), next_step: next, achieved };
    if (!out.summary && out.discussed.length === 0 && out.completed.length === 0 && out.pending.length === 0 && !out.next_step) return null;
    return out;
}

/** The words as they came, when nothing could be extracted. */
export function fallbackExtracted(text: string): Extracted {
    const t = cleanReportText(text);
    return { summary: t.slice(0, 300), discussed: [], completed: [], pending: [], next_step: null, achieved: null };
}

export function buildExtractionPrompt(purpose: PjpPurpose | string, dealerName: string | null, text: string): string {
    const p = isPurpose(purpose) ? PURPOSE_LABEL[purpose] : String(purpose);
    return [
        "You read a field salesperson's report of ONE dealer visit (Hindi / Hinglish / English, often a voice-note transcript).",
        `Dealer: ${dealerName ?? "a dealer"}. Planned purpose of the visit: ${p}.`,
        "Return JSON only, with these keys:",
        '- "summary": one or two short sentences in simple English, what happened (max 300 chars).',
        '- "discussed": short bullet strings, the topics talked about (max 6).',
        '- "completed": what got DONE at the visit (documents collected, order taken, payment received, demo given…).',
        '- "pending": what is still open / promised / to follow up.',
        '- "next_step": the agreed next action with a date if said, else null.',
        '- "achieved": was the planned purpose achieved? "yes" | "partial" | "no" | null when the report does not say.',
        "Keep the salesperson's facts; never invent amounts, names or dates. Empty arrays are fine.",
        "",
        "REPORT:",
        text,
    ].join("\n");
}

type ExtractOpts = {
    text: string;
    purpose: PjpPurpose | string;
    dealerName: string | null;
    apiKey: string | null;
    model: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
};

export type ExtractOutcome = { extracted: Extracted; extracted_by: string };

/** Gemini extraction with the plain-words fallback. Never throws. */
export async function extractVisitReport(o: ExtractOpts): Promise<ExtractOutcome> {
    const text = cleanReportText(o.text);
    const fallback: ExtractOutcome = { extracted: fallbackExtracted(text), extracted_by: "none" };
    if (!o.apiKey || !text) return fallback;
    const fetchImpl = o.fetchImpl ?? fetch;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 12_000);
    try {
        const res = await fetchImpl(`${GENAI_BASE}/${encodeURIComponent(o.model)}:generateContent`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": o.apiKey },
            signal: ctrl.signal,
            body: JSON.stringify({
                contents: [{ role: "user", parts: [{ text: buildExtractionPrompt(o.purpose, o.dealerName, text) }] }],
                generationConfig: {
                    temperature: 0,
                    maxOutputTokens: 1024,
                    responseMimeType: "application/json",
                    responseSchema: {
                        type: "OBJECT",
                        properties: {
                            summary: { type: "STRING" },
                            discussed: { type: "ARRAY", items: { type: "STRING" } },
                            completed: { type: "ARRAY", items: { type: "STRING" } },
                            pending: { type: "ARRAY", items: { type: "STRING" } },
                            next_step: { type: "STRING", nullable: true },
                            achieved: { type: "STRING", nullable: true },
                        },
                        required: ["summary", "discussed", "completed", "pending"],
                    },
                    ...(/^gemini-3/i.test(o.model) ? { thinkingConfig: { thinkingLevel: "low" } } : {}),
                },
            }),
        });
        const data = (await res.json().catch(() => null)) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] } | null;
        if (!res.ok) return fallback;
        const out = (data?.candidates?.[0]?.content?.parts ?? [])
            .filter((p) => !p.thought && typeof p.text === "string")
            .map((p) => p.text)
            .join("");
        const parsed = parseExtracted(out);
        if (!parsed) return fallback;
        if (!parsed.summary) parsed.summary = fallbackExtracted(text).summary;
        return { extracted: parsed, extracted_by: `gemini:${o.model}` };
    } catch {
        return fallback;
    } finally {
        clearTimeout(timer);
    }
}

/** The stored shape from the words + the extraction. */
export function buildVisitReport(
    text: string,
    e: ExtractOutcome,
    meta: { source: "voice" | "text"; channel: PjpSource; now?: Date; achieved?: Achieved | null },
): VisitReport {
    return {
        transcript: cleanReportText(text),
        summary: e.extracted.summary,
        discussed: e.extracted.discussed,
        completed: e.extracted.completed,
        pending: e.extracted.pending,
        next_step: e.extracted.next_step,
        achieved: meta.achieved ?? e.extracted.achieved ?? null,
        source: meta.source,
        channel: meta.channel,
        recorded_at: (meta.now ?? new Date()).toISOString(),
        extracted_by: e.extracted_by,
    };
}

/** Read a stored visit_report jsonb defensively (older or hand-written rows). */
export function readVisitReport(v: unknown): VisitReport | null {
    if (!v || typeof v !== "object") return null;
    const o = v as Record<string, unknown>;
    const e = parseExtracted(o) ?? (typeof o.transcript === "string" ? fallbackExtracted(o.transcript) : null);
    if (!e) return null;
    return {
        transcript: typeof o.transcript === "string" ? o.transcript : e.summary,
        summary: e.summary,
        discussed: e.discussed,
        completed: e.completed,
        pending: e.pending,
        next_step: e.next_step,
        achieved: isAchieved(o.achieved) ? o.achieved : e.achieved,
        source: o.source === "voice" ? "voice" : "text",
        channel: o.channel === "whatsapp" ? "whatsapp" : o.channel === "auto" ? "auto" : "crm",
        recorded_at: typeof o.recorded_at === "string" ? o.recorded_at : "",
        extracted_by: typeof o.extracted_by === "string" ? o.extracted_by : "none",
    };
}
