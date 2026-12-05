// (A) EXTRACTION — the LLM's ONLY job. It reads the transcript and returns
// FACTUAL yes/no SIGNALS WITH EVIDENCE (signals.ts). It must NOT score and must
// NOT band — the band lives in the deterministic engine (computeBand.ts). This
// keeps the band reproducible and auditable: change the prompt and the *signals*
// may shift, but the band → signal mapping stays fixed and inspectable.
// (Spec: docs/intent_docs/intent_score.pdf §2.)

import {
  QualificationSignalsSchema,
  type QualificationSignals,
  PRODUCT_LINES,
  DEALER_ROLES,
  DISQUALIFIERS,
  CALLBACK_TOPICS,
} from "@/lib/ai/scoring";
import { renderCalibrationExamples } from "./calibrationExamples";
import { loadActiveCalibrationExamples } from "./calibrationStore";
import { EXTRACTION_VERSION } from "@/lib/ai/scoring/version";
import {
  MAX_EXTRACTION_ATTEMPTS,
  failureReason,
  isRetryable,
  retryDelayMs,
  type AttemptFailure,
} from "./extractRetry";

export type ExtractionResult =
  | {
      status: "ok";
      signals: QualificationSignals;
      // WHICH prompt produced these signals. EXTRACTION_VERSION alone no longer
      // identifies it: since E-250 the calibration examples live in the DB and
      // can change without a deploy, so two calls can share a version and have
      // been read by different examples. The hash closes that gap and is
      // persisted on ai_call_logs so a past score stays reproducible.
      extractionVersion: string;
      calibrationSetHash: string;
    }
  | { status: "failed"; reason: string };

function cleanJSON(text: string) {
  const match = text.match(/\{[\s\S]*\}/);
  return match ? match[0] : "";
}

function buildPrompt(
  transcript: string,
  now: string,
  calibrationBlock: string,
): string {
  return `You are analysing a transcript of an outbound sales call between iTarang's
AI agent ("Priya") and a dealer. iTarang sells, to dealers across India:
e-rickshaw / e-auto batteries for L3 and L5 three-wheelers (51–72 V); electric
two-wheeler batteries (e-scooter, e-bike, "scooty"); lithium inverter
batteries; inverters; solar; ESS and BESS energy storage systems; and EMI
finance on Trontek lithium batteries through NBFC partners such as Bajaj
Finserv.

CURRENT TIME (Asia/Kolkata): ${now}

CONVERSATION (agent + dealer; Hindi / English / Hinglish, may contain
speech-to-text errors):
"""
${transcript}
"""

Extract ONLY what the dealer actually said or did. Do NOT infer intent, do NOT
score, do NOT band, do NOT be generous. If a signal is not clearly present, mark
it "no". Each signal must be a FACT the dealer stated, not an impression — mark
"yes" only on explicit disclosure, never infer from tone.

Output STRICT JSON ONLY — no preamble, no markdown, no code fences.

RULES for each field:
- lithium_dealer = "yes" if he confirms he sells / deals in / works with
  lithium or lithium-ion batteries. A short "haan / ji / जी / yes / हाँ" in
  direct reply to the agent asking whether he is a lithium battery dealer
  COUNTS as "yes". "no" if he says he does not (only lead-acid, or does not
  deal in batteries at all). "unknown" if the question never came up or he
  never clearly answered it. This is the most important field.
- relevant_dealer = "yes" if he makes, assembles, sells OR trades anything in
  one of OUR product lines below — lithium OR lead-acid both count. A shop
  that deals ONLY in car, truck or petrol-bike batteries (or no batteries,
  inverters or solar at all) is "no". A lead-acid e-rickshaw or inverter
  battery dealer is "yes".
- product_lines = every one of OUR lines he deals in, as a list (several
  allowed, [] if none was stated):
  "three_wheeler" (e-rickshaw / e-auto / toto batteries, L3 or L5, 51–72 V),
  "two_wheeler" (e-scooter / e-bike / "scooty" batteries), "inverter_battery"
  (lithium or lead-acid inverter batteries), "inverter", "solar", "ess_bess"
  (ESS / BESS / energy storage). Allowed: ${PRODUCT_LINES.join(" | ")}.
- dealer_role = ${DEALER_ROLES.join(" | ")} (oem if he makes/assembles the
  product, dealer if he resells it, both if applicable, else unknown; context
  only — no band impact).
- battery_spec_shared = "yes" if he states the battery capacity he works on
  (voltage / Ah, e.g. 48V/60V/72V, 100Ah, lithium / lead-acid).
- volume_shared = "yes" if he states a number for his monthly volume (units /
  sets / batteries per month, or monthly business volume).
- existing_financier_shared = "yes" if he names/confirms a financier or NBFC he
  works with (or explicitly states he uses none).
- financing_need_expressed = "yes" if he says he needs financing, or that rising
  battery prices make financing necessary.
- financing_value_acknowledged = "yes" if he agrees financing would grow /
  improve his business.
- emi_finance_interest = "yes" if he asks about or shows interest in EMI
  finance on Trontek lithium batteries through our NBFC partners (Bajaj
  Finserv etc.) — asks the EMI amount / tenure / down payment, says his
  customers want EMI, or asks "EMI pe de sakte ho?". Only NAMING the financier
  he already uses is existing_financier_shared, NOT this.
- pitch_heard = "yes" if he stayed on the line through the battery + finance
  pitch without cutting it off.
- callback_agreed = "yes" if he agreed to a follow-up call. IMPORTANT: a PASSIVE
  "ok / theek hai / haan" to an AGENT-OFFERED callback COUNTS as "yes". You do
  NOT need the dealer to actively request the callback — agreement, even passive,
  is enough.
- callback_when = the dealer's own words for WHEN to call back, verbatim (e.g.
  "kal shaam 5 baje", "2 ghante baad", "Monday"), or "" if he named no time.
- callback_at = callback_when read against CURRENT TIME as an ISO 8601
  timestamp in IST with offset (e.g. "2026-10-24T17:00:00+05:30"), or "" if he
  named no time or callback_agreed is "no". Never invent a time he did not say.
- callback_topic = what the follow-up is for:
  "pricing" (rate / price / margin / EMI amount), "negotiation" (discount,
  terms, a better deal), "dealership" (becoming a dealer / distributor /
  partnership), "purchase" (placing an order, stock, delivery, buying now),
  "general_info" (just wants details / a brochure / is busy now),
  "complaint" (he reports a problem with a battery or service he already has
  — even without asking for a callback), else "none". A complaint wins over
  every other topic; otherwise pick the most commercial one that applies.
- wants_human = "yes" only if HE HIMSELF asks to speak to a person — a manager,
  a senior, "someone from the company", a salesperson, a real human — else
  "no". The agent's script itself offers "our sales manager will call you";
  agreeing to that offer (giving a time, "ok", "theek hai") is callback_agreed,
  NOT wants_human.
- owner_name = the shop owner's / decision maker's name if anyone said it
  (e.g. "Sharma ji", "Rakesh"), else "".
- owner_mobile = the owner's own mobile number if the dealer gave it (typically
  when the person who answered is staff: "malik ka number likh lo …"), written
  as 10 digits even when spoken in words ("nau aath shunya …" → "980…"), else "".
- alternate_number = any OTHER number he asked us to call instead (a second
  shop line, "is number pe call karo"), 10 digits, else "". Never the number we
  dialled. If it is the owner's own number, put it in owner_mobile only.
- complaint_text = when callback_topic is "complaint", one short line of what
  is wrong in his words (e.g. "battery 3 mahine me kharab, service nahi mili"),
  else "".
- disqualifier = "dont_call" (asked not to be called again), "hostile" (abusive),
  "not_interested" (firm no after the pitch), "call_dropped" (the call ended
  before its natural close), else "none". Allowed: ${DISQUALIFIERS.join(" | ")}.

EVIDENCE: for each listed field, give a short verbatim or paraphrased quote from
the dealer (or "" if absent).

ALSO:
- language = hindi | english | hinglish | unknown.
- call_summary = one neutral sentence describing what happened.

OUTPUT EXACTLY THIS JSON SHAPE (fill every field):
{
  "lithium_dealer": "yes" | "no" | "unknown",
  "relevant_dealer": "yes" | "no",
  "product_lines": [${PRODUCT_LINES.map((l) => `"${l}"`).join(", ")}] (only those he deals in),
  "dealer_role": "oem" | "dealer" | "both" | "unknown",
  "battery_spec_shared": "yes" | "no",
  "volume_shared": "yes" | "no",
  "existing_financier_shared": "yes" | "no",
  "financing_need_expressed": "yes" | "no",
  "financing_value_acknowledged": "yes" | "no",
  "emi_finance_interest": "yes" | "no",
  "pitch_heard": "yes" | "no",
  "callback_agreed": "yes" | "no",
  "callback_when": "<his words for when, or empty>",
  "callback_at": "<ISO 8601 IST timestamp, or empty>",
  "callback_topic": ${CALLBACK_TOPICS.map((t) => `"${t}"`).join(" | ")},
  "wants_human": "yes" | "no",
  "owner_name": "<owner's name, or empty>",
  "owner_mobile": "<10 digits, or empty>",
  "alternate_number": "<10 digits, or empty>",
  "complaint_text": "<one line, or empty>",
  "disqualifier": "none" | "dont_call" | "hostile" | "not_interested" | "call_dropped",
  "evidence": {
    "lithium_dealer": "<his answer to the lithium-dealer question>",
    "relevant_dealer": "<short quote/paraphrase>",
    "battery_spec_shared": "<capacity / voltage / Ah / chemistry stated>",
    "volume_shared": "<units per month or business volume stated>",
    "existing_financier_shared": "<financier/NBFC named, or 'none'>",
    "financing_need_expressed": "<what he said about needing financing>",
    "financing_value_acknowledged": "<what he said about financing helping business>",
    "emi_finance_interest": "<what he asked / said about EMI finance on our batteries>",
    "callback_agreed": "<the line where they agreed>"
  },
  "language": "hindi" | "english" | "hinglish" | "unknown",
  "call_summary": "..."
}
${calibrationBlock}
Return ONLY the JSON object.`;
}

/** The model the prompt was tuned on. */
const PRIMARY_MODEL = "gpt-4o";
const OPENAI_URL = "https://api.openai.com/v1/chat/completions";
const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
/** Same model by default, through a second account — covers OpenAI outages, rate limits and billing. */
const DEFAULT_FALLBACK_MODEL = "openai/gpt-4o";

const SYSTEM_PROMPT =
  "You are a factual call-signal extraction engine. You report ONLY what the dealer explicitly said as yes/no facts. You NEVER score and NEVER band. Return ONLY valid JSON — no markdown, no explanation, no code fences.";

type Endpoint = { name: "openai" | "openrouter"; url: string; apiKey: string | undefined; model: string };

type AttemptResult = { ok: true; signals: QualificationSignals } | { ok: false; failure: AttemptFailure };

async function attemptOnce(ep: Endpoint, prompt: string): Promise<AttemptResult> {
  if (!ep.apiKey) return { ok: false, failure: { kind: "no_api_key" } };
  let res: Response;
  try {
    res = await fetch(ep.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ep.apiKey}` },
      body: JSON.stringify({
        model: ep.model,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: prompt },
        ],
        temperature: 0.1,
        response_format: { type: "json_object" },
      }),
    });
  } catch (err) {
    console.error(`[EXTRACT:${ep.name}] network error:`, err);
    return { ok: false, failure: { kind: "network_error" } };
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    // Out of credits is also a 429/402, but no wait fixes it — say so (it was
    // hiding as "exhausted_retries" after 60s, on every call, 21–22 Oct 2026).
    if ((res.status === 429 || res.status === 402) && /insufficient_quota|credit_balance_exhausted|no credits|insufficient credits/i.test(body)) {
      console.error(`[EXTRACT:${ep.name}] out of credits`);
      return { ok: false, failure: { kind: "no_credits" } };
    }
    console.error(`[EXTRACT:${ep.name}] HTTP ${res.status}: ${body.slice(0, 200)}`);
    return { ok: false, failure: { kind: "http", status: res.status, retryAfter: res.headers.get("retry-after") } };
  }

  let text: string | undefined;
  try {
    const data = await res.json();
    text = data?.choices?.[0]?.message?.content;
  } catch {
    return { ok: false, failure: { kind: "json_parse_error" } };
  }
  if (!text) return { ok: false, failure: { kind: "empty_response" } };

  const cleaned = cleanJSON(text);
  if (!cleaned) {
    console.error(`[EXTRACT:${ep.name}] no JSON in response:`, text.slice(0, 300));
    return { ok: false, failure: { kind: "no_json" } };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(cleaned);
  } catch {
    console.error(`[EXTRACT:${ep.name}] JSON parse failed:`, text.slice(0, 300));
    return { ok: false, failure: { kind: "json_parse_error" } };
  }
  const parsed = QualificationSignalsSchema.safeParse(raw);
  if (!parsed.success) {
    console.error(`[EXTRACT:${ep.name}] schema validation failed:`, parsed.error.message);
    return { ok: false, failure: { kind: "schema_validation_error" } };
  }
  return { ok: true, signals: parsed.data };
}

/** Up to MAX_EXTRACTION_ATTEMPTS against one endpoint; the last failure when all fail. */
async function runEndpoint(ep: Endpoint, prompt: string): Promise<AttemptResult> {
  let last: AttemptFailure = { kind: "network_error" };
  for (let attempt = 1; attempt <= MAX_EXTRACTION_ATTEMPTS; attempt++) {
    const r = await attemptOnce(ep, prompt);
    if (r.ok) return r;
    last = r.failure;
    if (!isRetryable(last) || attempt === MAX_EXTRACTION_ATTEMPTS) break;
    const wait = retryDelayMs(attempt, last, Date.now());
    console.warn(`[EXTRACT:${ep.name}] ${failureReason(last)} (attempt ${attempt}/${MAX_EXTRACTION_ATTEMPTS}), retrying in ${wait / 1000}s`);
    await new Promise((r2) => setTimeout(r2, wait));
  }
  return { ok: false, failure: last };
}

export async function extractSignals(
  transcript: string,
  // When the call happened — re-reading an old call must resolve "kal" against
  // the call's day, not today's (scripts/reprocess-campaign-outcomes.ts).
  opts: { now?: Date } = {},
): Promise<ExtractionResult> {
  const now = (opts.now ?? new Date()).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });

  // The active few-shot set: the built-in seed plus any admin-promoted
  // examples. Never throws — a DB problem degrades to the seed set rather than
  // failing the extraction.
  const calibration = await loadActiveCalibrationExamples();
  const prompt = buildPrompt(
    transcript,
    now,
    renderCalibrationExamples(calibration.examples),
  );

  const primary = await runEndpoint(
    { name: "openai", url: OPENAI_URL, apiKey: process.env.OPENAI_API_KEY, model: PRIMARY_MODEL },
    prompt,
  );
  if (primary.ok) {
    return { status: "ok", signals: primary.signals, extractionVersion: EXTRACTION_VERSION, calibrationSetHash: calibration.hash };
  }

  // The primary gave up. Every connected call that ends here lands in the
  // campaign's "Needs review" tile, so give a second provider a turn before
  // failing (4 Dec 2026). The version is suffixed so an audit can tell which
  // model read the call.
  const orKey = process.env.OPENROUTER_API_KEY?.trim();
  if (orKey) {
    console.warn(`[EXTRACT] OpenAI failed (${failureReason(primary.failure)}) — falling back to OpenRouter`);
    const fallback = await runEndpoint(
      {
        name: "openrouter",
        url: OPENROUTER_URL,
        apiKey: orKey,
        model: process.env.ANALYSIS_FALLBACK_MODEL?.trim() || DEFAULT_FALLBACK_MODEL,
      },
      prompt,
    );
    if (fallback.ok) {
      return { status: "ok", signals: fallback.signals, extractionVersion: `${EXTRACTION_VERSION}+or`, calibrationSetHash: calibration.hash };
    }
    console.error(`[EXTRACT] OpenRouter fallback failed too (${failureReason(fallback.failure)})`);
  }
  return { status: "failed", reason: failureReason(primary.failure) };
}
