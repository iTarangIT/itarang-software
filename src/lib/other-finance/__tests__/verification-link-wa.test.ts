import { beforeEach, describe, expect, it, vi } from "vitest";

const sendText = vi.fn();
const sendTemplate = vi.fn();
const resolveTemplate = vi.fn();
const logOutbound = vi.fn();
const logCustomerMessage = vi.fn();
const chatForPhone = vi.fn();
let phone: string | null = "9876543210";

vi.mock("../customer-messages", () => ({ customerPhone: async () => ({ name: "Asha", phone }), logCustomerMessage: (r: unknown) => logCustomerMessage(r) }));
vi.mock("@/lib/whatsapp", () => ({ getAdapter: () => ({ sendText, sendTemplate }) }));
vi.mock("@/lib/whatsapp/notifications", () => ({ logOutbound: (...a: unknown[]) => logOutbound(...a) }));
vi.mock("@/lib/whatsapp/templates", () => ({ resolveTemplate: (k: string) => resolveTemplate(k) }));
vi.mock("@/lib/whatsapp/window", () => ({ oneLine: (v: string) => v, inServiceWindow: (s: { open: boolean }) => s.open }));
vi.mock("@/lib/whatsapp/lead-push", () => ({ toWaPhone: (p: string | null) => (p ? `91${p}` : null), chatForPhone: () => chatForPhone() }));
vi.mock("@/lib/nbfc/fi-whatsapp", () => ({ crmWhatsAppLanguage: async () => undefined, formatFiExpiry: () => "2 Jan, 3 pm" }));

import { sendLinkOnWhatsApp } from "../verification-link-wa";

const plan = { id: "p1", lead_id: "L1", dealer_code: "D1", file_no: "OF-1" };
const link = { url: "https://digi.test/secret", docs: "Aadhaar and PAN" as const, expiresAt: new Date() };
const ok = { ok: true, providerMessageId: "wamid.1", raw: null };

beforeEach(() => {
  vi.clearAllMocks();
  phone = "9876543210";
  sendText.mockResolvedValue(ok);
  sendTemplate.mockResolvedValue(ok);
  resolveTemplate.mockReturnValue(null);
  chatForPhone.mockResolvedValue({ session: null, waPhone: null });
});

describe("the customer's link on WhatsApp", () => {
  it("goes as a normal message while the chat is open", async () => {
    chatForPhone.mockResolvedValue({ session: { id: "s1", open: true }, waPhone: "919876543210" });
    expect(await sendLinkOnWhatsApp(plan, link)).toBe("sent");
    expect(sendText).toHaveBeenCalledWith("919876543210", expect.stringContaining(link.url));
    expect(sendTemplate).not.toHaveBeenCalled();
  });
  it("uses the Aadhaar template for Aadhaar, also with the PAN, and the PAN template for the PAN alone", async () => {
    chatForPhone.mockResolvedValue({ session: { id: "s1", open: false }, waPhone: "919876543210" });
    resolveTemplate.mockImplementation((k: string) => (k === "aadhaar_link" || k === "pan_link" ? { name: k, lang: "hi" } : null));
    for (const docs of ["Aadhaar and PAN", "Aadhaar", "PAN"] as const) expect(await sendLinkOnWhatsApp(plan, { ...link, docs })).toBe("sent");
    expect(sendTemplate.mock.calls.map((c) => c[1])).toEqual(["aadhaar_link", "aadhaar_link", "pan_link"]);
    expect(sendTemplate).toHaveBeenLastCalledWith("919876543210", "pan_link", "hi", ["Asha", link.url, "2 Jan, 3 pm"]);
  });
  it("puts the link in the general template until its own is approved", async () => {
    resolveTemplate.mockImplementation((k: string) => (k === "lead_action" ? { name: "general", lang: "en" } : null));
    expect(await sendLinkOnWhatsApp(plan, link)).toBe("sent");
    const params = sendTemplate.mock.calls[0][3] as string[];
    expect(params).toHaveLength(3);
    expect(params[2]).toContain(link.url);
  });
  it("says it was not sent: no template, no phone, dry run, refusal", async () => {
    expect(await sendLinkOnWhatsApp(plan, link)).toBe("skipped");
    resolveTemplate.mockReturnValue({ name: "t", lang: "en" });
    sendTemplate.mockResolvedValue({ ...ok, providerMessageId: "dryrun-1-1" });
    expect(await sendLinkOnWhatsApp(plan, link)).toBe("skipped");
    sendTemplate.mockResolvedValue({ ok: false, providerMessageId: null, error: "131047" });
    expect(await sendLinkOnWhatsApp(plan, link)).toBe("failed");
    phone = null;
    expect(await sendLinkOnWhatsApp(plan, link)).toBe("skipped");
  });
  it("never writes the live link to the logs", async () => {
    resolveTemplate.mockReturnValue({ name: "t", lang: "en" });
    await sendLinkOnWhatsApp(plan, link);
    expect(JSON.stringify([logOutbound.mock.calls, logCustomerMessage.mock.calls])).not.toContain("secret");
  });
});
