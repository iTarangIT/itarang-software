import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ row: null as Record<string, unknown> | null, saved: [] as Array<Record<string, unknown>>, primary: vi.fn(), co: vi.fn() }));
vi.mock("@/lib/db", () => {
  // Every read gives one row that serves as the PAN check, the lead and the co-borrower at once.
  const who = { full: "Asha Devi", name: "Asha Devi", phone: "+91 90000 00000", pan: "ABCDE1234F" };
  const read = () => {
    const c: Record<string, unknown> = {};
    for (const k of ["from", "where", "orderBy"]) c[k] = () => c;
    c.limit = async () => [{ ...who, ...h.row }];
    return c;
  };
  return { db: { select: read, update: () => ({ set: (v: Record<string, unknown>) => ({ where: async () => { h.saved.push(v); if (h.row && v.api_request) h.row.api_request = v.api_request; } }) }) } };
});
vi.mock("@/lib/sms", () => ({ sendKycSms: vi.fn(async () => ({ success: false, skipped: true, error: "off", messageId: null, raw: null })) }));
vi.mock("../pan-verification", () => ({ executePanVerification: h.primary }));
vi.mock("../coborrower-verification", () => ({ executeCoBorrowerPanVerification: h.co }));

import { finishPanSession, receivePanCallback, sendPanLink, startPanSession } from "../pan-link";
import { panLinkOf } from "../pan-link-rules";
import { readPanLinkToken } from "../pan-link-token";

const t = { leadId: "LEAD-1", applicant: "primary" as const, expiresAt: new Date(Date.now() + 3_600_000) };
const link = () => panLinkOf(h.row?.api_request);
const answer = { initialDecentroTxnId: "T2", responseKey: "success_uistream_documents_fetch", data: { DIGILOCKER_PAN_CERTIFICATE: { ABCDE1234F: { idNumber: "ABCDE1234F", userName: "ASHA DEVI", documentStatus: "Active" } } } };

beforeAll(() => { process.env.PAN_LINK_TOKEN_SECRET = "test-secret"; });
beforeEach(() => {
  h.row = { id: "V1", status: "failed", admin_action: null, api_request: { pan_number: "ABCDE1234F" } };
  h.saved = [];
  h.primary.mockReset().mockResolvedValue({ success: true });
  h.co.mockReset().mockResolvedValue({ success: true });
});
afterEach(() => vi.unstubAllGlobals());

describe("PAN link", () => {
  it("sends our own link and keeps what was on the check", async () => {
    const r = await sendPanLink("LEAD-1", "primary", "https://crm.example");
    expect(r).toMatchObject({ sms: "skipped" });
    expect(readPanLinkToken("open", link()!.url.split("/kyc/pan/")[1])).toMatchObject({ leadId: "LEAD-1", applicant: "primary" });
    expect(h.row!.api_request).toMatchObject({ pan_number: "ABCDE1234F" });
  });

  it("does not send one for a decided check", async () => {
    h.row!.status = "success";
    expect(await sendPanLink("LEAD-1", "primary", "https://crm.example")).toMatchObject({ status: 409 });
  });

  it("falls back to UIStream as in their docs, and gives the callback its own signature", async () => {
    const fetcher = vi.fn(async (...args: [string, RequestInit]) => new Response(JSON.stringify(args[0].endsWith("/uistream") ? { decentroTxnId: "T2", status: "SUCCESS", data: { url: "https://digi/session" } } : { status: "FAILURE" })));
    vi.stubGlobal("fetch", fetcher);
    expect(await startPanSession(t, "TOKEN", "https://crm.example")).toEqual({ url: "https://digi/session" });
    const [url, init] = fetcher.mock.calls[1];
    expect(url).toMatch(/\/v2\/kyc\/workflows\/uistream$/);
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ consent: true, uistream: "DIGILOCKER_PAN_CERTIFICATE", redirect_url: "https://crm.example/kyc/pan/TOKEN?back=1", additional_data: { mobile: "9000000000", name: "Asha Devi", pan: "ABCDE1234F" }, skip_survey: true, language: "en" });
    expect(body.purpose.length).toBeGreaterThan(20);
    const callback = String(body.callback_url).match(/^https:\/\/crm\.example\/api\/kyc\/pan-link\/(.+)\/callback$/)![1];
    expect(readPanLinkToken("callback", callback)).toMatchObject({ leadId: "LEAD-1" });
    expect(link()).toMatchObject({ txn: "T2", opens: 1 });
  });

  it("keeps Decentro's reason when it refuses, for the reviewer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ status: "FAILURE", message: "Not enabled", responseKey: "error_x" }))));
    expect(await startPanSession(t, "TOKEN", "https://crm.example")).toMatchObject({ status: 502 });
    expect(link()!.problem).toContain("Not enabled");
  });

  it("stops after ten openings", async () => {
    h.row!.api_request = { pan_link: { url: "u", expires_at: t.expiresAt.toISOString(), opens: 10 } };
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(await startPanSession(t, "TOKEN", "https://crm.example")).toMatchObject({ status: 429 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("saves the PAN for the right person", async () => {
    expect(await receivePanCallback(t, answer)).toBe("saved");
    expect(h.primary).toHaveBeenCalledWith("LEAD-1", expect.objectContaining({ panNumber: "ABCDE1234F" }));
    await receivePanCallback({ ...t, applicant: "co_borrower" }, answer);
    expect(h.co).toHaveBeenCalledTimes(1);
    expect(h.primary).toHaveBeenCalledTimes(1);
  });

  it("changes nothing once the check is decided", async () => {
    h.row!.admin_action = "accepted";
    expect(await receivePanCallback(t, answer)).toBe("ignored");
    expect(h.primary).not.toHaveBeenCalled();
  });

  it("ignores a time-out of an older session", async () => {
    h.row!.api_request = { pan_link: { url: "u", expires_at: t.expiresAt.toISOString(), txn: "T2" } };
    const late = { status: "FAILURE", responseKey: "error_uistream_digilocker_timeout", message: "timed out" };
    expect(await receivePanCallback(t, { ...late, initialDecentroTxnId: "T1" })).toBe("ignored");
    expect(await receivePanCallback(t, { ...late, initialDecentroTxnId: "T2" })).toBe("problem");
    expect(link()!.problem).toContain("in time");
  });
});

describe("a check accepted before any PAN details came", () => {
  beforeEach(() => { h.row = { id: "V1", status: "success", admin_action: "accepted", api_request: {}, api_response: { data: { pan_name: "" } } }; });

  it("can still be asked for through DigiLocker, and keeps the decision", async () => {
    expect(await sendPanLink("LEAD-1", "primary", "https://crm.example")).toMatchObject({ sms: "skipped" });
    expect(link()).toMatchObject({ after_decision: true });
    expect(await receivePanCallback(t, answer)).toBe("saved");
    expect(h.primary).toHaveBeenCalledTimes(1);
    expect(h.saved.at(-1)).toEqual({ status: "success" });
  });

  it("is not changed by a link sent before the decision", async () => {
    h.row!.api_request = { pan_link: { url: "u", expires_at: t.expiresAt.toISOString() } };
    expect(await receivePanCallback(t, answer)).toBe("ignored");
    expect(await startPanSession(t, "TOKEN", "https://crm.example")).toMatchObject({ status: 409 });
  });

  it("is not asked for again once the details are in", async () => {
    h.row!.api_response = { data: { pan_name: "ASHA DEVI" } };
    expect(await sendPanLink("LEAD-1", "primary", "https://crm.example")).toMatchObject({ status: 409 });
  });
});

describe("the PAN session without a callback address", () => {
  const files = { status: "SUCCESS", data: [{ doctype: "PANCR", uri: "in.gov.pan-PANCR-ABCDE1234F" }] };
  const details = { status: "SUCCESS", decentroTxnId: "T3", data: { data: { idNumber: "ABCDE1234F", userName: "ASHA DEVI", documentStatus: "Active" } } };
  const decentro = (over: Record<string, unknown> = {}) => {
    const answers: Record<string, unknown> = { initiate_session: { decentroTxnId: "T2", status: "SUCCESS", data: { authorizationUrl: "https://digi/redirect?state=T2" } }, issued_files: files, data: details, ...over };
    const fetcher = vi.fn(async (...args: [string, RequestInit]) => new Response(JSON.stringify(answers[args[0].split("/").pop()!] ?? { status: "FAILURE" })));
    vi.stubGlobal("fetch", fetcher);
    return fetcher;
  };
  const came = { status: "SUCCESS", txn: "T2" };

  it("opens DigiLocker for the PAN alone and reads it when the person is back", async () => {
    const fetcher = decentro();
    expect(await startPanSession(t, "TOKEN", "https://crm.example")).toEqual({ url: "https://digi/redirect?state=T2" });
    const body = JSON.parse(String(fetcher.mock.calls[0][1].body));
    expect(body).toMatchObject({ documents_for_consent: ["PANCR"], redirect_url: "https://crm.example/api/kyc/pan-link/TOKEN/return" });
    expect(body.notifications).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await finishPanSession(t, came)).toBe("saved");
    for (const [, init] of fetcher.mock.calls.slice(1)) expect(JSON.parse(String(init.body)).initial_decentro_transaction_id).toBe("T2");
    expect(JSON.parse(String(fetcher.mock.calls[2][1].body)).file_urn).toBe("in.gov.pan-PANCR-ABCDE1234F");
    expect(h.primary).toHaveBeenCalledWith("LEAD-1", expect.objectContaining({ panNumber: "ABCDE1234F", digilocker: expect.objectContaining({ status: "SUCCESS" }) }));
  });

  it("reads nothing for a refusal, or for a session that is not this link's", async () => {
    const fetcher = decentro();
    await startPanSession(t, "TOKEN", "https://crm.example");
    expect(await finishPanSession(t, { status: "SUCCESS", txn: "OTHER" })).toBe("problem");
    expect(await finishPanSession(t, { status: "FAILURE", txn: "T2" })).toBe("problem");
    expect(link()!.problem).toContain("did not allow");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(h.primary).not.toHaveBeenCalled();
  });

  it("says so when DigiLocker has no PAN card, or gives no details", async () => {
    decentro({ issued_files: { status: "SUCCESS", data: [{ doctype: "ADHAR", uri: "x" }] } });
    await startPanSession(t, "TOKEN", "https://crm.example");
    expect(await finishPanSession(t, came)).toBe("no_pan");
    expect(link()!.problem).toContain("no PAN card");
    decentro({ data: { status: "FAILURE", message: "Provider down" } });
    expect(await finishPanSession(t, came)).toBe("problem");
    expect(link()!.problem).toContain("Provider down");
    expect(h.primary).not.toHaveBeenCalled();
  });
});
