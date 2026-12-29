import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  tables: {} as Record<string, unknown[]>,
  keys: new Set<string>(),
  saved: null as null | Record<string, unknown>,
  cfg: {} as Record<string, unknown>,
  windowOpen: true,
  pdfOk: true,
  phone: "919000000002" as string | null,
  nudge: "nudged",
  sendDoc: vi.fn(async () => ({ ok: true, providerMessageId: "w1" })),
  sendText: vi.fn(async () => ({ ok: true, providerMessageId: "w2" })),
  sendDocTemplate: vi.fn(async () => ({ ok: true, providerMessageId: "w3" })),
  deliverDetailed: vi.fn(async () => ({ result: "session", state: h.nudge })),
}));

vi.mock("@/lib/db", async () => {
  const { getTableName } = await import("drizzle-orm");
  return {
    db: {
      select: () => {
        let table: never;
        const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve(h.tables[getTableName(table)] ?? []).then(ok) };
        for (const m of ["where", "orderBy", "limit"]) q[m] = () => q;
        q.from = (t: never) => ((table = t), q);
        return q;
      },
    },
  };
});
vi.mock("@/lib/pdf/render-html", () => ({ renderPdfFromHtml: async () => { if (!h.pdfOk) throw new Error("no browser"); return Buffer.from("%PDF"); } }));
vi.mock("../settings", () => ({ getDealerConfig: async () => h.cfg }));
vi.mock("../receipts", () => ({ dealerContact: async () => ({ name: "Sample Motors", owner: "Asha Rao", gstin: "27ABCDE1234F1Z5", phone: "9000000001", email: "dealer@example.com" }) }));
vi.mock("../customer-messages", () => ({
  customerPhone: async () => ({ phone: "9000000002", name: "Ram Kumar" }),
  logCustomerMessage: async (m: { dedupeKey: string }) => !h.keys.has(m.dedupeKey) && !!h.keys.add(m.dedupeKey),
  finishCustomerMessage: async (_k: string, o: Record<string, unknown>) => void (h.saved = o),
}));
vi.mock("@/lib/whatsapp", () => ({ getAdapter: () => ({ sendText: h.sendText, sendDocumentBytes: h.sendDoc, sendTemplateWithImageHeader: h.sendDocTemplate }) }));
vi.mock("@/lib/whatsapp/notifications", () => ({ logOutbound: async () => {} }));
vi.mock("@/lib/whatsapp/lead-push", () => ({ resolveCustomerTarget: async () => ({ session: { id: "s" }, waPhone: h.phone }), deliverDetailed: h.deliverDetailed }));
vi.mock("@/lib/whatsapp/window", () => ({ inServiceWindow: () => h.windowOpen, oneLine: (v: string) => v }));

import { buildEmiReceipt, EDIT_REVERSAL_REASON, emiReceiptHtml, emiReceiptWhatsApp } from "../emi-receipt-rules";
import { emiReceiptFor, sendEmiReceipt } from "../emi-receipts";

const at = (m: number) => new Date(Date.UTC(2026, 11, 29, 6, m));
const pay = (id: string, amount: number, minute: number, allocations: unknown, over = {}) => ({ id, plan_id: "p", kind: "emi", amount: String(amount), mode: "upi", reference: "UTR1", paid_on: "2026-12-29", recorded_at: at(minute), reversed_at: null, reversal_reason: null, allocations, ...over });
const inst = (seq: number, paid: number) => ({ id: `i${seq}`, seq, due_date: `2027-0${seq}-15`, amount: "1000", amount_paid: String(paid) });
const A = "aaaaaaaa-1111-4111-8111-111111111111";
const B = "bbbbbbbb-1111-4111-8111-111111111111";
const first = pay(A, 1500, 0, [{ installment_id: "i1", seq: 1, amount: 1000, remaining_after: 0 }, { installment_id: "i2", seq: 2, amount: 500, remaining_after: 500 }]);
const second = pay(B, 500, 5, [{ installment_id: "i2", seq: 2, amount: 500, remaining_after: 0 }]);
const dealer = { name: "Sample <Motors>", owner: null, address: "12 MG Road, Pune", phone: "9000000001", email: "dealer@example.com" };
const build = (payment: ReturnType<typeof pay>, payments: ReturnType<typeof pay>[], paid: number[]) => buildEmiReceipt({ payment, payments, installments: paid.map((v, i) => inst(i + 1, v)), dealer, customer: "Ram Kumar", fileNo: "OF-1" });

describe("what the receipt says", () => {
  it("amount paid, the EMIs it paid, the pending amount and the next EMI", () => {
    expect(build(first, [first], [1000, 500, 0])).toMatchObject({ amount: 1500, paidOn: "29 Dec 2026", mode: "UPI", emisPaid: 1, emisTotal: 3, pending: 1500, next: { seq: 2, due: "15 Feb 2027", amount: 500 }, emis: [{ seq: 1, due: "15 Jan 2027", amount: 1000, left: 0 }, { seq: 2, amount: 500, left: 500 }] });
  });
  it("an old receipt keeps its own pending amount after later payments", () => {
    expect(build(first, [first, second], [1000, 1000, 0])).toMatchObject({ pending: 1500, emisPaid: 1, next: { seq: 2, amount: 500 } });
    expect(build(second, [first, second], [1000, 1000, 0])).toMatchObject({ pending: 1000, emisPaid: 2 });
  });
  it("the last payment leaves nothing pending", () => {
    const r = build(second, [first, second], [1000, 1000]);
    expect(r).toMatchObject({ pending: 0, next: null });
    expect(emiReceiptWhatsApp(r)).toContain("All EMIs are paid");
  });
  it("a corrected amount names the receipt it replaces; an Admin reversal does not", () => {
    const old = (reason: string) => pay(B, 900, -9, [], { reversed_at: new Date(at(0).getTime() - 500), reversal_reason: reason });
    const r = build(first, [old(EDIT_REVERSAL_REASON), first], [1000, 500, 0]);
    expect(r.replaces).toMatch(/^EMI-20261229-BBBBBBBB/);
    expect(build(first, [old("Bounced cheque"), first], [1000, 500, 0]).replaces).toBeNull();
  });
  it("carries the dealer's name, address and contact, escaped, and not iTarang", () => {
    const html = emiReceiptHtml(build(first, [first], [1000, 500, 0]));
    for (const s of ["Sample &lt;Motors&gt;", "12 MG Road, Pune", "9000000001", "dealer@example.com", "Ram Kumar", "₹1,500", "Pending amount"]) expect(html).toContain(s);
    expect(html).not.toContain("<Motors>");
    expect(html.toLowerCase()).not.toMatch(/itarang|gst/);
  });
});

describe("sending it to the customer", () => {
  const plan = { id: "p", lead_id: "L", dealer_code: "D", file_no: "OF-1" } as never;
  beforeEach(() => {
    vi.clearAllMocks();
    h.keys.clear();
    Object.assign(h, { saved: null, cfg: {}, windowOpen: true, pdfOk: true, phone: "919000000002", nudge: "nudged" });
    h.tables = { other_finance_payments: [first], other_finance_installments: [inst(1, 1000), inst(2, 500)], dealers: [{ address: {}, app: "cccccccc-1111-4111-8111-111111111111" }], dealer_onboarding_applications: [{ business: '{"address":"Shop 4, Nagpur"}', registered: null, raw: null }] };
    vi.stubEnv("WA_TEMPLATES_APPROVED", "of_emi_receipt");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("one WhatsApp message with the PDF, once per payment, with the application's address", async () => {
    expect(await sendEmiReceipt(plan, A)).toMatchObject({ status: "sent", error: null });
    expect(h.sendDoc).toHaveBeenCalledWith("919000000002", expect.anything(), "application/pdf", expect.stringMatching(/^EMI-.*\.pdf$/), expect.stringContaining("Shop 4, Nagpur"));
    expect(await sendEmiReceipt(plan, A)).toBeNull();
    expect(h.sendDoc).toHaveBeenCalledTimes(1);
    expect(await sendEmiReceipt(plan, A, { resend: true })).toMatchObject({ status: "sent" });
  });
  it("outside 24 hours the approved template carries the PDF", async () => {
    h.windowOpen = false;
    expect(await sendEmiReceipt(plan, A)).toMatchObject({ status: "sent" });
    expect(h.sendDocTemplate).toHaveBeenCalledWith("919000000002", "itarang_of_emi_receipt", "en", ["Ram Kumar", "₹1,500", "29 Dec 2026", "₹500", "Sample Motors", expect.stringMatching(/^EMI-/)], expect.objectContaining({ mimeType: "application/pdf" }));
    expect(h.deliverDetailed).not.toHaveBeenCalled();
  });
  it("no approved template: a general alert, and it is not called sent", async () => {
    h.windowOpen = false;
    vi.stubEnv("WA_TEMPLATES_APPROVED", "lead_action");
    expect(await sendEmiReceipt(plan, A)).toMatchObject({ status: "skipped", error: expect.stringContaining("when they reply") });
    expect(h.saved).toMatchObject({ status: "skipped" });
  });
  it("no PDF: the text still goes, and says so", async () => {
    h.pdfOk = false;
    expect(await sendEmiReceipt(plan, A)).toMatchObject({ status: "sent", error: expect.stringContaining("without the PDF") });
    expect(h.sendText).toHaveBeenCalledTimes(1);
  });
  it("no mobile number: nothing is sent and the reason is kept", async () => {
    h.phone = null;
    expect(await sendEmiReceipt(plan, A)).toMatchObject({ status: "skipped", error: expect.stringContaining("no mobile number") });
  });
  it("switched off: not automatic, but the dealer's button works", async () => {
    h.cfg = { wa_notifications: { emi_receipt: false } };
    expect(await sendEmiReceipt(plan, A)).toBeNull();
    expect(await sendEmiReceipt(plan, A, { resend: true })).toMatchObject({ status: "sent" });
  });
  it("a reversed payment or a down payment has no EMI receipt", async () => {
    h.tables.other_finance_payments = [{ ...first, reversed_at: at(9) }];
    await expect(emiReceiptFor(plan, A)).rejects.toThrow(/reversed/);
    h.tables.other_finance_payments = [{ ...first, kind: "down_payment" }];
    await expect(emiReceiptFor(plan, A)).rejects.toThrow();
  });
});
