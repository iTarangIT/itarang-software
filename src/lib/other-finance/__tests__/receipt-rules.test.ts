import { describe, expect, it } from "vitest";
import { buildReceipt, isPaymentLine, receiptHtml, receiptNo, receiptSmsVars, receiptTemplateParams, receiptWhatsApp, type ReceiptLine } from "../receipt-rules";

const ctx = { dealerCode: "D-1", dealerName: "A & B Motors", gstin: null, fileNo: "OF-2026-0012", customer: "Ram Kumar" };
const line = (over: Partial<ReceiptLine>): ReceiptLine => ({
  id: "1a2b3c4d-5e6f-4a1b-8c2d-000000000000",
  kind: "charge",
  charge_type: "full_file",
  reason: "full_file",
  description: "One-time file fee",
  amount: "-500.00",
  balance_after: "1500.00",
  provider_event_id: null,
  created_at: new Date("2026-12-28T20:00:00Z"),
  ...over,
});

describe("payment receipts", () => {
  it("only money the dealer paid gets a receipt", () => {
    expect(["topup", "charge", "manual_credit", "refund", "reversal", "adjustment"].filter(isPaymentLine)).toEqual(["topup", "charge"]);
  });
  it("the number is fixed per ledger line and dated in IST", () => {
    expect(receiptNo(line({}))).toBe("OFR-20261229-1A2B3C4D5E");
  });
  it("a one-time fee and each step say what was paid", () => {
    expect(buildReceipt(line({}), ctx)).toMatchObject({ received: false, amount: 500, balance: 1500, purpose: "Full payment" });
    expect(buildReceipt(line({ charge_type: "verification", reason: "pan" }), ctx).purpose).toBe("Step payment · PAN");
    expect(buildReceipt(line({ charge_type: "disbursal", reason: null }), ctx).purpose).toBe("Step payment · Dispatch");
  });
  it("a recharge is a money-received message with the payment id", () => {
    const r = buildReceipt(line({ kind: "topup", charge_type: null, reason: null, amount: "2000.50", provider_event_id: "pay_123" }), { ...ctx, fileNo: null, customer: null });
    expect(receiptWhatsApp(r)).toContain("Payment received: ₹2,000.50");
    expect(receiptHtml(r)).toContain("pay_123");
  });
  it("SMS values fit DLT: no rupee sign, 30 characters at most", () => {
    for (const v of Object.values(receiptSmsVars(buildReceipt(line({ charge_type: "verification", reason: "aadhaar" }), ctx)))) {
      expect(v).not.toContain("₹");
      expect(v.length).toBeLessThanOrEqual(30);
    }
  });
  it("fills the four template values and escapes HTML", () => {
    const r = buildReceipt(line({}), ctx);
    expect(receiptTemplateParams(r)).toEqual(["₹500", "Full payment (OF-2026-0012)", "OFR-20261229-1A2B3C4D5E", "₹1,500"]);
    expect(receiptHtml(r)).toContain("A &amp; B Motors");
  });
});
