import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  own: { session: { id: "own" }, waPhone: "919000000001" } as unknown,
  open: true,
  sendEmail: vi.fn(async (_m: unknown) => ({ messageId: "m" }) as { messageId: string; rejected?: string[] }),
  sendText: vi.fn(async (_to: string, _body: string) => ({ ok: true, providerMessageId: "w1" }) as { ok: boolean; providerMessageId: string | null; error?: string }),
  sendDoc: vi.fn(async (..._a: unknown[]) => ({ ok: true, providerMessageId: "w2" }) as { ok: boolean; providerMessageId: string | null; error?: string }),
  sendDocTemplate: vi.fn(async (..._a: unknown[]) => ({ ok: true, providerMessageId: "w4" })),
  sendTemplate: vi.fn(async (..._a: unknown[]) => ({ ok: true, providerMessageId: "w3" })),
  chatForPhone: vi.fn(async (p: string) => ({ session: null, waPhone: `91${p}` })),
  writes: vi.fn(),
}));
vi.mock("@/lib/db", () => {
  const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve([{ company: "Sample Motors", phone: "9000000001", email: "dealer@example.com" }]).then(ok) };
  for (const m of ["from", "where", "orderBy", "limit", "leftJoin"]) q[m] = () => q;
  return { db: { select: () => q, insert: h.writes, update: h.writes, transaction: h.writes } };
});
vi.mock("@/lib/pdf/render-html", () => ({ renderPdfFromHtml: async () => Buffer.from("%PDF") }));
vi.mock("@/lib/email/mailer", () => ({ sendEmail: h.sendEmail }));
vi.mock("../settings", () => ({ getDealerConfig: async () => ({}), getOtherFinancePrices: async () => ({ gst_pct: 18 }) }));
vi.mock("@/lib/whatsapp", () => ({ getAdapter: () => ({ sendText: h.sendText, sendDocumentBytes: h.sendDoc, sendTemplate: h.sendTemplate, sendTemplateWithImageHeader: h.sendDocTemplate }) }));
vi.mock("@/lib/whatsapp/notifications", () => ({ logOutbound: async () => {} }));
vi.mock("@/lib/whatsapp/lead-push", () => ({ resolveDealerChat: async () => h.own, chatForPhone: h.chatForPhone }));
vi.mock("@/lib/whatsapp/window", () => ({ inServiceWindow: () => h.open, oneLine: (v: string) => v }));

import { allowTest, sendTestReceipt, TESTS_PER_HOUR } from "../receipt-test";

describe("test receipt", () => {
  it("ten tests an hour for each dealer", () => {
    for (let i = 0; i < TESTS_PER_HOUR; i++) expect(allowTest("L-1", 1000 + i)).toBe(true);
    expect(allowTest("L-1", 2000)).toBe(false);
    expect(allowTest("L-2", 2000)).toBe(true);
    expect(allowTest("L-1", 1000 + 3600_000)).toBe(true);
  });
  beforeEach(() => { vi.clearAllMocks(); h.open = true; vi.stubEnv("WA_TEMPLATES_APPROVED", "of_payment_receipt"); });

  it("WhatsApp says TEST, returns the message id, and writes no wallet line or receipt", async () => {
    expect(await sendTestReceipt("D-1", "whatsapp", "9000000001")).toEqual({ status: "sent", error: null, messageId: "w2" });
    expect(h.sendDoc.mock.calls[0][4]).toMatch(/TEST receipt[\s\S]*No payment was made/);
    expect(h.sendDoc).toHaveBeenCalledTimes(1);
    expect(h.writes).not.toHaveBeenCalled();
  });
  it("another number gets it, not the dealer; without a chat it is the template", async () => {
    const r = await sendTestReceipt("D-1", "whatsapp", "9111111111");
    expect(r).toMatchObject({ status: "sent", viaTemplate: true, messageId: "w4" });
    expect(h.sendDocTemplate).toHaveBeenCalledWith("919111111111", "itarang_of_payment_receipt", "en", ["₹1", "TEST, no payment made", expect.stringMatching(/^TEST-/), "₹0"], expect.objectContaining({ mimeType: "application/pdf" }));
    expect(h.sendText).not.toHaveBeenCalled();
  });
  it("email goes to the typed address, marked TEST, with the PDF", async () => {
    expect(await sendTestReceipt("D-1", "email", "me@example.com")).toMatchObject({ status: "sent" });
    expect(h.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "me@example.com", subject: expect.stringContaining("TEST"), html: expect.stringContaining("No payment was made"), attachments: [expect.anything()] }));
  });
  it("a server that does not really send never says sent", async () => {
    h.sendDoc.mockResolvedValueOnce({ ok: true, providerMessageId: null });
    expect(await sendTestReceipt("D-1", "whatsapp", "9000000001")).toMatchObject({ status: "skipped" });
  });
  it("a refusal is reported as failed, and bad input is refused", async () => {
    h.sendDoc.mockResolvedValueOnce({ ok: false, providerMessageId: null, error: "not on WhatsApp" });
    h.sendText.mockResolvedValueOnce({ ok: false, providerMessageId: null, error: "not on WhatsApp" });
    expect(await sendTestReceipt("D-1", "whatsapp", "9000000001")).toEqual({ status: "failed", error: "not on WhatsApp" });
    h.sendEmail.mockRejectedValueOnce(new Error("mail down"));
    expect(await sendTestReceipt("D-1", "email", "me@example.com")).toEqual({ status: "failed", error: "mail down" });
    await expect(sendTestReceipt("D-1", "whatsapp", "12345")).rejects.toThrow(/10-digit/);
    await expect(sendTestReceipt("D-1", "email", "nope@")).rejects.toThrow(/valid email/);
  });
});
