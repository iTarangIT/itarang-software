// When a transcript extraction attempt fails, what next? (4 Dec 2026)
//
// Every connected call whose extraction fails lands in the campaign's
// "Needs review" tile. The old loop gave up after ~30s of OpenAI 429s and did
// not retry a bad-JSON reply at all, so one short hiccup during a campaign sent
// every real conversation in that window to Needs review. These rules decide,
// per failed attempt, whether to try the same model again and how long to wait.
// (Once the primary gives up, parser.ts hands the call to the OpenRouter
// fallback whatever the reason — a dead key or no credits is exactly what a
// second provider is for.)
//
// Pure: no I/O, no clock — vitest covers it.

export type AttemptFailure =
    | { kind: "http"; status: number; retryAfter?: string | null }
    | { kind: "no_credits" }
    | { kind: "empty_response" }
    | { kind: "no_json" }
    | { kind: "json_parse_error" }
    | { kind: "schema_validation_error" }
    | { kind: "network_error" }
    | { kind: "no_api_key" };

/** Attempts against ONE model before moving on. */
export const MAX_EXTRACTION_ATTEMPTS = 4;

/** Longest single wait we accept — the finalizer runs inside a webhook/worker. */
const MAX_WAIT_MS = 45_000;

/** The reason string stored as `analysis_failed — <reason>`. */
export function failureReason(f: AttemptFailure): string {
    switch (f.kind) {
        case "http":
            return `openai_http_${f.status}`;
        case "no_credits":
            return "openai_no_credits";
        default:
            return f.kind;
    }
}

/**
 * Worth another attempt against the SAME model? No for things a retry cannot
 * fix: no credits, no key, a bad request / auth error.
 */
export function isRetryable(f: AttemptFailure): boolean {
    switch (f.kind) {
        case "no_credits":
        case "no_api_key":
            return false;
        case "http":
            return f.status === 408 || f.status === 409 || f.status === 429 || f.status >= 500;
        default:
            // empty / no_json / json_parse / schema / network — the model is
            // non-deterministic enough that a second read usually parses.
            return true;
    }
}

/** Parse a Retry-After header (seconds or an HTTP date) into ms; null if absent/bad. */
export function parseRetryAfter(value: string | null | undefined, nowMs: number): number | null {
    if (!value) return null;
    const secs = Number(value);
    if (Number.isFinite(secs) && secs >= 0) return secs * 1000;
    const at = Date.parse(value);
    if (!isNaN(at)) return Math.max(0, at - nowMs);
    return null;
}

/** How long to wait before attempt `attempt + 1` (attempt is 1-based). */
export function retryDelayMs(attempt: number, f: AttemptFailure, nowMs: number): number {
    if (f.kind === "http" && f.status === 429) {
        const hinted = parseRetryAfter(f.retryAfter, nowMs);
        // 10s, 20s, 30s (as before) unless the server said otherwise.
        return Math.min(hinted ?? attempt * 10_000, MAX_WAIT_MS);
    }
    if (f.kind === "http" || f.kind === "network_error") return Math.min(attempt * 5_000, MAX_WAIT_MS);
    // A bad reply — re-ask straight away (a short pause only).
    return 1_000;
}

