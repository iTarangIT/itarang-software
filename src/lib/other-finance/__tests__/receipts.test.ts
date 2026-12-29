import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  ledger: [] as unknown[],
  claimed: false,
  saved: {} as Record<string, unknown>,
  windowOpen: true,
  pdfOk: true,
  sendDocTemplate: vi.fn(async () => ({ ok: true, providerMessageId: "w4" }) as { ok: boolean; providerMessageId: string | null; error?: string }),
  sendEmail: vi.fn(async () => ({ messageId: "m1" }) as { messageId: string; rejected?: string[] }),
  sendText: vi.fn(async () => ({ ok: true, providerMessageId: "w1" })),
  sendDoc: vi.fn(async () => ({ ok: true, providerMessageId: "w2" })),
  sendTemplate: vi.fn(async () => ({ ok: true, providerMessageId: "w3" })),
  sendFlow: vi.fn(async () => ({ success: true, messageId: "s1", error: null })),
}));

vi.mock("@/lib/db", async () => {
  const s = await import("@/lib/db/schema-other-finance");
  const { getTableName } = await import("drizzle-orm");
  const rows = (t: never): unknown[] => {
    if (t === s.dealerWalletLedger) return h.ledger;
    if (getTableName(t) === "dealers") return [{ company: "Sample Motors", owner: null, gst: null, phone: "9000000001", email: "dealer@example.com" }];
    return [];
  };
  const select = () => {
    let table: never;
    const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve(rows(table)).then(ok) };
    for (const m of ["leftJoin", "where", "orderBy", "limit"]) q[m] = () => q;
    q.from = (t: never) => ((table = t), q);
    return q;
  };
  return {
    db: {
      select,
      insert: () => ({ values: () => ({ onConflictDoNothing: () => ({ returning: async () => {
        if (h.claimed) return [];
        h.claimed = true;
        return [{ id: "r1", email_status: "pending", whatsapp_status: "pending", sms_status: "pending", attempts: 1 }];
      } }) }) }),
      update: () => ({ set: (v: object) => ({ where: async () => void Object.assign(h.saved, v) }) }),
    },
  };
});
vi.mock("@/lib/pdf/render-html", () => ({ renderPdfFromHtml: async () => { if (!h.pdfOk) throw new Error("no browser"); return Buffer.from("%PDF"); } }));
vi.mock("@/lib/email/mailer", () => ({ sendEmail: h.sendEmail }));
vi.mock("@/lib/msg91", () => ({ sendMsg91Flow: h.sendFlow }));
vi.mock("../settings", () => ({ getDealerConfig: async () => ({}), getOtherFinancePrices: async () => ({ gst_pct: 18 }) }));
vi.mock("@/lib/whatsapp", () => ({ getAdapter: () => ({ sendText: h.sendText, sendDocumentBytes: h.sendDoc, sendTemplate: h.sendTemplate, sendTemplateWithImageHeader: h.sendDocTemplate }) }));
vi.mock("@/lib/whatsapp/notifications", () => ({ logOutbound: async () => {} }));
vi.mock("@/lib/whatsapp/lead-push", () => ({ resolveDealerChat: async () => ({ session: { id: "s" }, waPhone: "919000000001" }) }));
vi.mock("@/lib/whatsapp/window", () => ({ inServiceWindow: () => h.windowOpen, oneLine: (v: string) => v }));

import { queueReceipt } from "../receipts";

const LINE = { id: "1a2b3c4d-5e6f-4a1b-8c2d-000000000000", dealer_code: "D-1", kind: "topup", charge_type: null, reason: null, description: "Wallet recharge", amount: "500", balance_after: "700", plan_id: null, provider_event_id: "pay_1", created_at: new Date("2026-12-29T06:00:00Z") };
const settle = () => vi.waitFor(() => expect(Object.keys(h.saved)).toEqual(expect.arrayContaining(["email_status", "whatsapp_status", "sms_status"])));

describe("sending a receipt", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.clearAllMocks();
    Object.assign(h, { ledger: [LINE], claimed: false, saved: {}, windowOpen: true, pdfOk: true });
    vi.stubEnv("OTHER_FINANCE_RECEIPT_SMS_FLOW_ID", "flow1");
    vi.stubEnv("WA_TEMPLATES_APPROVED", "of_payment_receipt");
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  it("goes by email with the PDF, WhatsApp with the PDF, and SMS", async () => {
    queueReceipt(LINE.id);
    await vi.advanceTimersByTimeAsync(1_500);
    await settle();
    expect(h.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "dealer@example.com", attachments: [expect.objectContaining({ contentType: "application/pdf" })] }));
    // One message: the PDF, captioned with the receipt.
    expect(h.sendDoc).toHaveBeenCalledWith("919000000001", expect.anything(), "application/pdf", expect.stringMatching(/^OFR-.*\.pdf$/), expect.stringContaining("Payment received: ₹500"));
    expect(h.sendText).not.toHaveBeenCalled();
    expect(h.sendFlow).toHaveBeenCalledTimes(1);
    expect(h.saved).toMatchObject({ email_status: "sent", whatsapp_status: "sent", sms_status: "sent" });
  });
  it("outside the 24-hour window the template carries the PDF", async () => {
    h.windowOpen = false;
    queueReceipt(LINE.id);
    await vi.advanceTimersByTimeAsync(1_500);
    await settle();
    expect(h.sendDocTemplate).toHaveBeenCalledWith("919000000001", "itarang_of_payment_receipt", "en", expect.any(Array), expect.objectContaining({ mimeType: "application/pdf" }));
    expect(h.sendTemplate).not.toHaveBeenCalled();
    expect(h.saved).toMatchObject({ whatsapp_status: "sent", whatsapp_error: null });
  });
  it("without a PDF nothing goes yet: the cron tries again", async () => {
    h.pdfOk = false;
    queueReceipt(LINE.id);
    await vi.advanceTimersByTimeAsync(1_500);
    await settle();
    expect(h.sendEmail).not.toHaveBeenCalled();
    expect(h.sendText).not.toHaveBeenCalled();
    expect(h.saved).toMatchObject({ email_status: "failed", whatsapp_status: "failed", sms_status: "sent" });
  });
  it("sends the plain template when Meta refuses the PDF header", async () => {
    h.windowOpen = false;
    h.sendDocTemplate.mockResolvedValueOnce({ ok: false, providerMessageId: null, error: "132012" });
    queueReceipt(LINE.id);
    await vi.advanceTimersByTimeAsync(1_500);
    await settle();
    expect(h.sendText).not.toHaveBeenCalled();
    expect(h.sendTemplate).toHaveBeenCalledWith("919000000001", "itarang_of_payment_receipt", "en", ["₹500", "Wallet recharge", expect.stringMatching(/^OFR-/), "₹700"]);
  });
  it("waits for the payment to commit, and never sends for one that rolled back", async () => {
    h.ledger = [];
    queueReceipt(LINE.id);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(h.claimed).toBe(false);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(h.claimed).toBe(false);
    expect(h.sendEmail).not.toHaveBeenCalled();
  });
  it("sends once even when queued twice", async () => {
    queueReceipt(LINE.id);
    queueReceipt(LINE.id);
    await vi.advanceTimersByTimeAsync(1_500);
    await settle();
    expect(h.sendEmail).toHaveBeenCalledTimes(1);
  });
  it("one channel failing does not stop the others", async () => {
    h.sendEmail.mockRejectedValueOnce(new Error("mail down"));
    queueReceipt(LINE.id);
    await vi.advanceTimersByTimeAsync(1_500);
    await settle();
    expect(h.saved).toMatchObject({ email_status: "failed", email_error: "mail down", whatsapp_status: "sent", sms_status: "sent" });
  });
});
