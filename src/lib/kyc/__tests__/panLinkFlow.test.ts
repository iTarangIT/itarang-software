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

import { receivePanCallback, sendPanLink, startPanSession } from "../pan-link";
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

  it("asks Decentro as in their docs, and gives the callback its own signature", async () => {
    const fetcher = vi.fn(async (...args: [string, RequestInit]) => (void args, new Response(JSON.stringify({ decentroTxnId: "T2", status: "SUCCESS", data: { url: "https://digi/session" } }))));
    vi.stubGlobal("fetch", fetcher);
    expect(await startPanSession(t, "TOKEN", "https://crm.example")).toEqual({ url: "https://digi/session" });
    const [url, init] = fetcher.mock.calls[0];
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
