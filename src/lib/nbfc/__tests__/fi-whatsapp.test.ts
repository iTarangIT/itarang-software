import { beforeEach, describe, expect, it, vi } from "vitest";

const sendTemplate = vi.fn();
const sendText = vi.fn();
const resolveTemplate = vi.fn();

vi.mock("@/lib/whatsapp/staff-notify", () => ({
  normaliseIndianMobile: (raw: string) => {
    const d = String(raw ?? "").replace(/\D/g, "").slice(-10);
    return /^[6-9]\d{9}$/.test(d) ? d : null;
  },
}));
vi.mock("@/lib/whatsapp", () => ({ getAdapter: () => ({ sendTemplate, sendText }) }));
vi.mock("@/lib/whatsapp/notifications", () => ({ logOutbound: vi.fn() }));
vi.mock("@/lib/whatsapp/language-settings", () => ({ getWhatsAppLanguage: async () => "english" }));
vi.mock("@/lib/whatsapp/templates", () => ({ resolveTemplate: (k: string) => resolveTemplate(k) }));
vi.mock("@/lib/whatsapp/window", () => ({
  oneLine: (v: string, max = 220) => v.replace(/\s+/g, " ").trim().slice(0, max),
}));

import { sendFiLinkWhatsApp } from "../fi-whatsapp";

const input = {
  phone: "9211221988",
  agentName: "Akhilesh",
  customerName: "Ramesh Kumar",
  url: "https://crm.itarang.com/fi/abc",
  expiresAt: new Date("2026-12-11T06:30:00Z"),
};

describe("sendFiLinkWhatsApp", () => {
  beforeEach(() => {
    sendTemplate.mockReset().mockResolvedValue({ ok: true, providerMessageId: "m1" });
    sendText.mockReset().mockResolvedValue({ ok: true, providerMessageId: "m2" });
    resolveTemplate.mockReset();
  });

  it("uses the FI template when it is approved, with the link as {{3}}", async () => {
    resolveTemplate.mockImplementation((k: string) => (k === "fi_visit_link" ? { name: "itarang_fi_visit_link", lang: "en" } : null));
    const r = await sendFiLinkWhatsApp(input);
    expect(r).toMatchObject({ ok: true, via: "fi_template" });
    const [to, name, , params] = sendTemplate.mock.calls[0];
    expect(to).toBe("919211221988");
    expect(name).toBe("itarang_fi_visit_link");
    expect(params).toHaveLength(4);
    expect(params[2]).toBe(input.url);
    expect(sendText).not.toHaveBeenCalled();
  });

  it("falls back to the lead_action doorbell carrying the link", async () => {
    resolveTemplate.mockImplementation((k: string) => (k === "lead_action" ? { name: "itarang_lead_action_required", lang: "en" } : null));
    const r = await sendFiLinkWhatsApp(input);
    expect(r).toMatchObject({ ok: true, via: "lead_action_template" });
    const params = sendTemplate.mock.calls[0][3] as string[];
    expect(params).toHaveLength(3);
    expect(params[2]).toContain(input.url);
    expect(params.every((p) => !p.includes("\n"))).toBe(true);
  });

  it("sends free text with a warning when no template is approved", async () => {
    resolveTemplate.mockReturnValue(null);
    const r = await sendFiLinkWhatsApp(input);
    expect(r.ok).toBe(true);
    expect(r.via).toBe("text");
    expect(r.warning).toMatch(/24 hours/);
  });

  it("reports a Meta rejection as a failure, not a success", async () => {
    resolveTemplate.mockImplementation((k: string) => (k === "fi_visit_link" ? { name: "x", lang: "en" } : null));
    sendTemplate.mockResolvedValue({ ok: false, providerMessageId: null, error: "132001 template not found" });
    const r = await sendFiLinkWhatsApp(input);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("132001");
  });

  it("refuses a phone that is not an Indian mobile", async () => {
    const r = await sendFiLinkWhatsApp({ ...input, phone: "12345" });
    expect(r.ok).toBe(false);
    expect(sendTemplate).not.toHaveBeenCalled();
    expect(sendText).not.toHaveBeenCalled();
  });
});
