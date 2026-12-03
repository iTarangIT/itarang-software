// AI-written "Key issues" and "Recommended actions" for the daily campaign
// snapshot (campaignSnapshot.ts).
//
// The model gets ONLY the snapshot's facts (snapshotFacts) and must answer in
// JSON. It never decides the verdict — that is computed from the numbers —
// and any line quoting a figure that is not in the facts is dropped
// (onlyKnownFigures), so it cannot invent a statistic. Same models as the
// LinkedIn agent and the WhatsApp assistant (Gemini, OpenRouter backup): no
// new keys. Never throws; null = "AI summary unavailable" in the email.

import { askJson, llmConfigured } from "@/lib/linkedin/agent/llm";
import { factNumbers, parseInsights, snapshotFacts, type CampaignSnapshot, type SnapshotInsights } from "./campaignSnapshot";

const SYSTEM = `You review one AI voice-dialer sales campaign for iTarang (EV battery dealers in India).
You get its numbers as JSON: the last 24 hours, the 24 hours before (the previous report), the campaign total, retry status and the AI agent's call-quality KPIs.

Write for the sales head. Plain English, short sentences, no jargon.

Rules:
- Use ONLY the numbers in the JSON. Never invent a figure, a cause you cannot see in the numbers, a dealer name or a date.
- The verdict is already decided (field "verdict"); do not contradict it.
- "issues": up to 4 problems that need attention, worst first. Quote the number that shows each one.
- "actions": up to 4 concrete next steps, each tied to an issue (for example: check the caller id when pickup collapses, review the latest agent change when "gone in 15 s" rises, add leads when few are left to dial, call the qualified leads back today).
- "headline": one sentence saying how the campaign is doing.
- If the numbers are too small to judge, say so instead of guessing.

Answer with JSON only:
{"headline": string, "issues": string[], "actions": string[]}`;

/** Numbers the model may use without them being in the facts: windows, targets, thresholds. */
const ALWAYS_OK = ["24", "48", "100", "15", "2", "1", "0"];

export async function snapshotInsights(
    s: CampaignSnapshot,
    meta: { version: string; changeTested: string },
): Promise<SnapshotInsights | null> {
    if (!llmConfigured()) return null;
    try {
        const facts = snapshotFacts(s, meta);
        const user = JSON.stringify(facts, null, 1);
        // Gemini answers 503 "high demand" in spikes; one more go after a pause
        // costs nothing in a once-a-day job.
        let raw = await askJson(SYSTEM, user, 45_000);
        if (raw === null) {
            await new Promise((r) => setTimeout(r, 15_000));
            raw = await askJson(SYSTEM, user, 45_000);
        }
        const known = factNumbers(facts);
        for (const n of ALWAYS_OK) known.add(n);
        return parseInsights(raw, known);
    } catch (err) {
        console.warn("[campaignSnapshot] AI insights failed:", err instanceof Error ? err.message : err);
        return null;
    }
}
