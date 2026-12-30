import { beforeAll, describe, expect, it } from "vitest";

import { panLinkLive, panLinkOf, readPanCallback } from "../pan-link-rules";
import { mintPanLinkToken, readPanLinkToken } from "../pan-link-token";

const item = { documentIssuer: "Income Tax Department", documentType: "PANCR", idNumber: "AAAAA1111A", userName: "JOHN DOE", userDateOfBirth: "01-01-1990", userGender: "MALE", documentStatus: "Active" };
const callback = (over: object) => ({ initialDecentroTxnId: "6B14", status: "SUCCESS", message: "All documents have been fetched successfully.", responseKey: "success_uistream_documents_fetch", ...over });

describe("Decentro's PAN answer (samples from their docs)", () => {
  it("reads the PAN certificate", () => {
    const r = readPanCallback(callback({ data: { DIGILOCKER_PAN_CERTIFICATE: { AAAAA1111A: item } } }));
    expect(r).toMatchObject({ kind: "pan", pan: "AAAAA1111A", answer: { status: "SUCCESS", kycResult: { fullName: "JOHN DOE", idStatus: "Active" } } });
  });
  it("takes the full number from the key when the field is masked", () => {
    expect(readPanCallback(callback({ data: { DIGILOCKER_PAN_CERTIFICATE: { AAAAA1111A: { ...item, idNumber: "*****1111A" } } } }))).toMatchObject({ pan: "AAAAA1111A" });
  });
  it("does not call a partial answer a PAN", () => {
    const r = readPanCallback(callback({ responseKey: "success_uistream_partial_documents_fetch", data: { DIGILOCKER_PAN_CERTIFICATE: { "*****1111A": { idNumber: "*****1111A", message: "The underlying provider is down." } } } }));
    expect(r).toMatchObject({ kind: "problem", problem: expect.stringContaining("provider is down") });
  });
  it("only notes the start of a session", () => {
    expect(readPanCallback({ responseKey: "event_uistream_session_initiated", data: null })).toEqual({ kind: "event" });
  });
  it("finds the real reason inside the message", () => {
    const r = readPanCallback({ initialDecentroTxnId: "X", status: "FAILURE", responseKey: "error_uistream_digilocker_data_fetch", message: 'The PAN DOB does not match. Response: {"responseKey":"error_pan_dob_mismatch"}.', data: null });
    expect(r).toMatchObject({ kind: "problem", txn: "X", problem: expect.stringContaining("date of birth") });
  });
  it("survives rubbish", () => {
    for (const b of [null, 1, "x", [], { data: { PAN: 5, DIGILOCKER_PAN_CERTIFICATE: "x" } }]) expect(readPanCallback(b).kind).toBe("problem");
  });
});

describe("the signed links", () => {
  beforeAll(() => { process.env.PAN_LINK_TOKEN_SECRET = "test-secret"; });
  const t = { leadId: "LEAD-20261229-1:x", applicant: "co_borrower" as const, expiresAt: new Date("2027-01-01T00:00:00Z") };
  const now = new Date("2026-12-31T00:00:00Z");
  it("comes back whole", () => {
    expect(readPanLinkToken("open", mintPanLinkToken("open", t), now)).toEqual(t);
  });
  it("the customer's link cannot be used to post a result", () => {
    expect(readPanLinkToken("callback", mintPanLinkToken("open", t), now)).toBeNull();
  });
  it("refuses an old or changed token", () => {
    const token = mintPanLinkToken("open", t);
    expect(readPanLinkToken("open", token, new Date("2027-01-02T00:00:00Z"))).toBeNull();
    const other = Buffer.from("pan1:callback:primary:1798761600:LEAD-2").toString("base64url");
    expect(readPanLinkToken("callback", `${other}.${token.split(".")[1]}`, now)).toBeNull();
    expect(readPanLinkToken("open", "nonsense", now)).toBeNull();
  });
});

it("a link is live until it runs out", () => {
  const l = panLinkOf({ pan_link: { url: "u", expires_at: "2026-12-31T00:00:00Z" } });
  expect(panLinkLive(l, new Date("2026-12-30T00:00:00Z"))).toBe(true);
  expect(panLinkLive(l, new Date("2027-01-01T00:00:00Z"))).toBe(false);
  expect(panLinkOf({ pan_number: "x" })).toBeNull();
});
