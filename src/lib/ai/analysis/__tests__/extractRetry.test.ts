import { describe, expect, it } from "vitest";
import { failureReason, isRetryable, parseRetryAfter, retryDelayMs } from "../extractRetry";

describe("extractRetry", () => {
    it("keeps the stored reason strings the finalizers and scripts already read", () => {
        expect(failureReason({ kind: "http", status: 429 })).toBe("openai_http_429");
        expect(failureReason({ kind: "no_credits" })).toBe("openai_no_credits");
        expect(failureReason({ kind: "json_parse_error" })).toBe("json_parse_error");
    });

    it("retries transient failures and bad replies, not dead keys or bad requests", () => {
        expect(isRetryable({ kind: "http", status: 429 })).toBe(true);
        expect(isRetryable({ kind: "http", status: 503 })).toBe(true);
        expect(isRetryable({ kind: "network_error" })).toBe(true);
        // These used to fail the call on the first bad reply.
        expect(isRetryable({ kind: "no_json" })).toBe(true);
        expect(isRetryable({ kind: "json_parse_error" })).toBe(true);
        expect(isRetryable({ kind: "empty_response" })).toBe(true);

        expect(isRetryable({ kind: "no_credits" })).toBe(false);
        expect(isRetryable({ kind: "no_api_key" })).toBe(false);
        expect(isRetryable({ kind: "http", status: 401 })).toBe(false);
        expect(isRetryable({ kind: "http", status: 400 })).toBe(false);
    });

    it("reads Retry-After as seconds or a date", () => {
        const now = Date.parse("2026-12-04T10:00:00Z");
        expect(parseRetryAfter("7", now)).toBe(7000);
        expect(parseRetryAfter("Fri, 04 Dec 2026 10:00:20 GMT", now)).toBe(20_000);
        expect(parseRetryAfter("garbage", now)).toBeNull();
        expect(parseRetryAfter(null, now)).toBeNull();
    });

    it("backs off on 429 (capped), honouring the server's hint", () => {
        const now = 0;
        expect(retryDelayMs(1, { kind: "http", status: 429 }, now)).toBe(10_000);
        expect(retryDelayMs(3, { kind: "http", status: 429 }, now)).toBe(30_000);
        expect(retryDelayMs(1, { kind: "http", status: 429, retryAfter: "3" }, now)).toBe(3000);
        expect(retryDelayMs(1, { kind: "http", status: 429, retryAfter: "600" }, now)).toBe(45_000);
        expect(retryDelayMs(2, { kind: "http", status: 502 }, now)).toBe(10_000);
        expect(retryDelayMs(1, { kind: "no_json" }, now)).toBe(1000);
    });
});
