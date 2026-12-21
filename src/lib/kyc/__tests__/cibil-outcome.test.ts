import { describe, expect, it } from "vitest";
import { humanizeCibilError } from "../cibil-friendly-errors";
import { keepsStoredResult, storedSummary } from "../cibil-outcome";

const row = (o: object = {}) => ({
  status: "success", match_score: null, api_request: { pan: "abcde1234f" }, api_response: { data: { summary: { activeLoans: "2" } } }, ...o,
});

describe("credit result already on file", () => {
  it("survives a failed retry for the same PAN", () => {
    expect(keepsStoredResult(row(), "ABCDE1234F")).toBe(true);
    expect(keepsStoredResult(row({ api_response: null, match_score: "700" }), "ABCDE1234F")).toBe(true);
    expect(storedSummary(row(), "ABCDE1234F")).toEqual({ activeLoans: "2" });
  });
  it("is replaced when the PAN changed, or there was nothing in it", () => {
    expect(keepsStoredResult(row(), "ZZZZZ9999Z")).toBe(false);
    expect(keepsStoredResult(row({ api_request: null }), "")).toBe(false);
    expect(keepsStoredResult(row({ api_response: null }), "ABCDE1234F")).toBe(false); // accepted by the SLA sweep, no bureau call
    expect(keepsStoredResult(row({ status: "failed" }), "ABCDE1234F")).toBe(false);
    expect(keepsStoredResult(undefined, "ABCDE1234F")).toBe(false);
  });
});

it("a bureau outage is worded as one", () => {
  const e = humanizeCibilError({ endpoint: "report", responseKey: "error_provider_error", rawMessage: "Unexpected response received from the underlying data source / repository. It may be having a downtime." });
  expect(e.code).toBe("network");
  expect(e.message).toContain("not responding");
});

it("a refused server is told where to run it", () => {
  const e = humanizeCibilError({ endpoint: "report", rawMessage: "IP address not allowed: 10.0.0.1" });
  expect(e.code).toBe("tier_unauthorized");
  expect(e.suggestion).toContain("crm.itarang.com");
});
