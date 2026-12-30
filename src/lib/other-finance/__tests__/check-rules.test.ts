import { describe, expect, it } from "vitest";
import { bankAccountIsValid, bankHolderName } from "@/lib/kyc/bank-outcome";
import { hasInput, isTransientAnswer, missingReason, nextStep, panDetailsOf, panFileOf, panRoute, RETRY_AFTER_MS, STALE_RUN_MS, type CheckRow } from "../check-rules";

const now = new Date("2026-12-30T12:00:00Z");
const row = (status: string, o: Partial<CheckRow> = {}, ageMs = 60_000): CheckRow => ({ status, retry_count: 1, updated_at: new Date(now.getTime() - ageMs), ...o });

describe("bank answer", () => {
  it("reads accountStatus, which is all the v2 call returns", () => {
    expect(bankAccountIsValid({ status: "Success", accountStatus: "Valid", beneficiaryName: "A" })).toBe(true);
    expect(bankAccountIsValid({ status: "Success", accountStatus: "Invalid" })).toBe(false);
    expect(bankAccountIsValid({ responseStatus: "SUCCESS", accountStatus: "Inconclusive" })).toBe(false);
  });
  it("still reads the older shapes", () => {
    expect(bankAccountIsValid({ api_status: "Success" })).toBe(true);
    expect(bankAccountIsValid({ response_key: "success" })).toBe(true);
    expect(bankAccountIsValid({ status: "Failure" })).toBe(false);
    expect(bankAccountIsValid(null)).toBe(false);
  });
  it("cleans the name, and says when there is none", () => {
    expect(bankHolderName(" Ram & Sons (Pvt) ")).toBe("Ram Sons Pvt");
    expect(bankHolderName("  ")).toBeNull();
    expect(bankHolderName(null)).toBeNull();
  });
});

describe("nextStep", () => {
  it("starts a check with no row or a Submit placeholder", () => {
    expect(nextStep("rc", null, now)).toBe("run");
    expect(nextStep("rc", row("initiating"), now)).toBe("run");
  });
  it("leaves results and people's decisions alone", () => {
    expect(nextStep("pan", row("success"), now)).toBe("done");
    expect(nextStep("pan", row("failed", { api_response: { message: "PAN is not valid" } }), now)).toBe("done");
    expect(nextStep("pan", row("initiating", { admin_action: "accepted" }), now)).toBe("done");
  });
  it("waits for a run, and restarts one that died", () => {
    expect(nextStep("pan", row("in_progress", {}, STALE_RUN_MS - 1), now)).toBe("wait");
    expect(nextStep("pan", row("in_progress", {}, STALE_RUN_MS + 1), now)).toBe("run");
  });
  it("tries again when the provider did not answer, three times at most", () => {
    const api_response = { transient: true };
    expect(nextStep("rc", row("failed", { api_response }, RETRY_AFTER_MS - 1), now)).toBe("wait");
    expect(nextStep("rc", row("failed", { api_response }), now)).toBe("run");
    expect(nextStep("rc", row("failed", { api_response, retry_count: 3 }), now)).toBe("done");
  });
  it("runs a bank check again that failed because of the missing name", () => {
    expect(nextStep("bank", row("failed", { api_request: { perform_name_match: true } }), now)).toBe("run");
    expect(nextStep("bank", row("failed", { api_request: { perform_name_match: true, name_sent: true } }), now)).toBe("done");
  });
  it("waits for the dealer when a number is missing", () => {
    expect(nextStep("rc", row("awaiting_action", { api_response: { missing_input: true } }), now)).toBe("needs_input");
    expect(nextStep("rc", row("awaiting_action"), now)).toBe("run");
  });
});

describe("inputs", () => {
  const none = { pan: null, account: null, ifsc: null, rc: null };
  it("needs both the account number and the IFSC", () => {
    expect(hasInput("bank", { ...none, account: "1" })).toBe(false);
    expect(hasInput("bank", { ...none, account: "1", ifsc: "X" })).toBe(true);
  });
  it("says what is missing", () => {
    expect(missingReason("bank", { ...none, account: "1" }, true)).toContain("IFSC");
    expect(missingReason("bank", none, false)).toContain("Upload a cancelled cheque");
  });
});

describe("provider answers", () => {
  it("tells 'did not answer' from an answer", () => {
    expect(isTransientAnswer({ responseKey: "error_provider_timeout" })).toBe(true);
    expect(isTransientAnswer({ message: "Please try again later" })).toBe(true);
    expect(isTransientAnswer({ message: "No response received from the underlying provider." })).toBe(true);
    expect(isTransientAnswer({ responseKey: "error_no_record_found", message: "No record found" })).toBe(false);
    expect(isTransientAnswer(null)).toBe(false);
  });
  it("finds the PAN card among the DigiLocker files", () => {
    const pan = { doctype: "PANCR", uri: "in.gov.pan-PANCR-ABCDE1234F" };
    const found = { uri: pan.uri, pan: "ABCDE1234F" };
    expect(panFileOf({ data: [{ doctype: "ADHAR", uri: "in.gov.uidai-ADHAR-x" }, pan] })).toEqual(found);
    expect(panFileOf({ data: { items: [pan] } })).toEqual(found);
    expect(panFileOf({ data: [{ doctype: "ADHAR", uri: "ABCDE1234F" }] })).toBeNull();
    expect(panFileOf({ status: "FAILURE" })).toBeNull();
  });
  it("reads the PAN details in the documented reply", () => {
    const res = { status: "SUCCESS", responseKey: "success_file_data", data: { data: { documentIssuer: "Income Tax Department", idNumber: "ABCDE1234F", userName: "MANISH GUPTA", userDateOfBirth: "01-01-1990", documentStatus: "Active" } } };
    const got = panDetailsOf(res, null);
    expect(got?.pan).toBe("ABCDE1234F");
    expect(got?.answer).toMatchObject({ status: "SUCCESS", kycResult: { fullName: "MANISH GUPTA", idStatus: "Active", dateOfBirth: "01-01-1990" } });
    const masked = { ...res, data: { data: { ...res.data.data, idNumber: "XXXXXX234F" } } };
    expect(panDetailsOf(masked, "ABCDE1234F")?.pan).toBe("ABCDE1234F");
    expect(panDetailsOf(masked, null)).toBeNull();
    expect(panDetailsOf({ status: "FAILURE", message: "x" }, "ABCDE1234F")).toBeNull();
  });
});

describe("panRoute", () => {
  const at = (ms: number) => new Date(now.getTime() + ms);
  const txn = (status: string, o = {}) => ({ status, expires_at: at(3_600_000), updated_at: at(-60_000), ...o });
  it("waits for an open link that asks for the PAN", () => expect(panRoute(txn("link_sent"), true, now)).toBe("waiting"));
  it("reads the PAN once allowed, for an hour", () => {
    expect(panRoute(txn("document_fetched"), true, now)).toBe("ready");
    expect(panRoute(txn("document_fetched", { updated_at: at(-3_700_000) }), true, now)).toBe("none");
  });
  it("spots a link made before the PAN was asked for", () => expect(panRoute(txn("link_sent"), undefined, now)).toBe("old"));
  it("checks the number when DigiLocker cannot give the PAN", () => {
    expect(panRoute(null, undefined, now)).toBe("none");
    expect(panRoute(txn("link_sent"), false, now)).toBe("none");
    expect(panRoute(txn("link_sent", { expires_at: at(-1) }), true, now)).toBe("none");
  });
});
