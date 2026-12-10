import { beforeEach, describe, expect, it, vi } from "vitest";

const sendTemplate = vi.fn();
const resolveTemplate = vi.fn();
const sendKycSms = vi.fn();

vi.mock("@/lib/whatsapp/staff-notify", () => ({
  normaliseIndianMobile: (raw: string) => {
    const d = String(raw ?? "").replace(/\D/g, "").slice(-10);
    return /^[6-9]\d{9}$/.test(d) ? d : null;
  },
}));
vi.mock("@/lib/whatsapp", () => ({ getAdapter: () => ({ sendTemplate, sendText: vi.fn() }) }));
vi.mock("@/lib/whatsapp/notifications", () => ({ logOutbound: vi.fn() }));
vi.mock("@/lib/whatsapp/language-settings", () => ({ getWhatsAppLanguage: async () => "hindi" }));
vi.mock("@/lib/whatsapp/templates", () => ({
  resolveTemplate: (k: string, lang?: string) => resolveTemplate(k, lang),
}));
vi.mock("@/lib/whatsapp/window", () => ({
  oneLine: (v: string, max = 220) => v.replace(/\s+/g, " ").trim().slice(0, max),
}));
vi.mock("@/lib/sms", () => ({ sendKycSms: (p: unknown) => sendKycSms(p) }));
vi.mock("@/lib/email/sendVkycLinkEmail", () => ({ sendVkycLinkEmail: vi.fn() }));

import { sendVkycLinkWhatsApp } from "../vkyc-whatsapp";
import { dispatchVkycLink } from "../vkyc-dispatch";

const input = {
  phone: "9211221988",
  customerName: "Ramesh  Kumar",
  url: "https://crm.itarang.com/vkyc/abc",
  expiresAt: new Date("2026-12-11T06:30:00Z"),
};

describe("sendVkycLinkWhatsApp", () => {
  beforeEach(() => {
    sendTemplate.mockReset().mockResolvedValue({ ok: true, providerMessageId: "m1" });
    resolveTemplate.mockReset();
    sendKycSms.mockReset().mockResolvedValue({ success: true });
  });

  it("sends the vkyc template (customer, link, expiry) in the CRM language", async () => {
    resolveTemplate.mockImplementation((k: string) => (k === "vkyc_link" ? { name: "itarang_vkyc_link", lang: "hi" } : null));
    const r = await sendVkycLinkWhatsApp(input);
    expect(r).toMatchObject({ ok: true, via: "vkyc_template" });
    expect(resolveTemplate).toHaveBeenCalledWith("vkyc_link", "hindi");
    const [to, name, lang, params] = sendTemplate.mock.calls[0];
    expect(to).toBe("919211221988");
    expect(name).toBe("itarang_vkyc_link");
    expect(lang).toBe("hi");
    expect(params).toEqual(["Ramesh Kumar", input.url, expect.any(String)]);
  });

  it("falls back to the lead_action doorbell carrying the link", async () => {
    resolveTemplate.mockImplementation((k: string) => (k === "lead_action" ? { name: "itarang_lead_action_required", lang: "en" } : null));
    const r = await sendVkycLinkWhatsApp(input);
    expect(r).toMatchObject({ ok: true, via: "lead_action_template" });
    const params = sendTemplate.mock.calls[0][3] as string[];
    expect(params).toHaveLength(3);
    expect(params[2]).toContain(input.url);
  });

  it("reports via none (nothing sent) when no template is approved", async () => {
    resolveTemplate.mockReturnValue(null);
    expect(await sendVkycLinkWhatsApp(input)).toEqual({ ok: false, via: "none" });
    expect(sendTemplate).not.toHaveBeenCalled();
  });

  it("dispatch: Meta template when approved — Gupshup not touched", async () => {
    resolveTemplate.mockImplementation((k: string) => (k === "vkyc_link" ? { name: "itarang_vkyc_link", lang: "hi" } : null));
    const r = await dispatchVkycLink({ channel: "whatsapp", email: null, ...input });
    expect(r).toEqual({ ok: true, channel: "whatsapp" });
    expect(sendKycSms).not.toHaveBeenCalled();
  });

  it("dispatch: no Meta template → old Gupshup WhatsApp route", async () => {
    resolveTemplate.mockReturnValue(null);
    const r = await dispatchVkycLink({ channel: "whatsapp", email: null, ...input });
    expect(r.ok).toBe(true);
    expect(sendKycSms).toHaveBeenCalledWith(expect.objectContaining({ channel: "whatsapp" }));
  });

  it("dispatch: a Meta rejection is a failure, not a silent Gupshup retry", async () => {
    resolveTemplate.mockImplementation((k: string) => (k === "vkyc_link" ? { name: "x", lang: "hi" } : null));
    sendTemplate.mockResolvedValue({ ok: false, providerMessageId: null, error: "132001 template not found" });
    const r = await dispatchVkycLink({ channel: "whatsapp", email: null, ...input });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("132001");
    expect(sendKycSms).not.toHaveBeenCalled();
  });

  it("dispatch: SMS still goes straight to Gupshup", async () => {
    await dispatchVkycLink({ channel: "sms", email: null, ...input });
    expect(sendTemplate).not.toHaveBeenCalled();
    expect(sendKycSms).toHaveBeenCalledWith(expect.objectContaining({ channel: "sms" }));
  });
});
