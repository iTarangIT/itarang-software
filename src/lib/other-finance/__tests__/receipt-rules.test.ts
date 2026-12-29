import { describe, expect, it } from "vitest";
import { buildReceipt, isPaymentLine, receiptHtml, receiptNo, receiptSmsVars, receiptTemplateParams, receiptWhatsApp, testReceipt, type ReceiptLine } from "../receipt-rules";

const ctx = { dealerCode: "D-1", dealerName: "A & B Motors", gstin: null, fileNo: "OF-2026-0012", customer: "Ram Kumar", gstPct: 18 };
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
  it("prints iTarang's legal name, address and GSTIN, the GST inside the amount, and the logo", () => {
    const r = buildReceipt(line({ kind: "topup", charge_type: null, reason: null, amount: "180" }), { ...ctx, gstin: "27AABCB1518L1ZS" });
    expect(r).toMatchObject({ amount: 180, taxable: 152.54, gst: 27.46 });
    const pdf = receiptHtml(r, "pdf");
    for (const t of ["iTarang Technologies LLP", "06AALFI7813E1ZE", "Nirvana Country", "27AABCB1518L1ZS", "₹152.54", "GST @ 18%", "₹27.46", "₹180.00", "One Hundred Eighty Only", "data:image/png;base64,"]) expect(pdf).toContain(t);
    // Mail apps block inlined images.
    expect(receiptHtml(r, "email")).not.toContain("data:image");
    expect(receiptWhatsApp(r)).toContain("Includes GST 18%: ₹27.46");
  });
  it("names who the money was received from, on the PDF and on WhatsApp", () => {
    const both = buildReceipt(line({}), { ...ctx, ownerName: "Asha Rao" });
    expect(receiptHtml(both)).toMatch(/Received from<\/td><td[^>]*>A &amp; B Motors \(Asha Rao\)<\/td>/);
    expect(receiptWhatsApp(both)).toContain("Received from: *A & B Motors (Asha Rao)*");
    // The same name is not printed twice.
    expect(receiptWhatsApp(buildReceipt(line({}), { ...ctx, ownerName: "a & b motors" }))).toContain("Received from: *A & B Motors*");
    expect(receiptWhatsApp(testReceipt({ dealerCode: "D-1", dealerName: "Shop", ownerName: null, gstin: null, gstPct: 18 }))).toContain("Received from: *Shop*");
  });
  it("no GST lines when the rate is zero", () => {
    expect(receiptHtml(buildReceipt(line({}), { ...ctx, gstPct: 0 }))).not.toContain("GST @");
  });
  it("a test receipt can never be taken for a real one", () => {
    const html = receiptHtml(testReceipt({ dealerCode: "D-1", dealerName: "X", gstin: null, gstPct: 18 }));
    expect(html).toContain("TEST RECEIPT");
    expect(html).toContain("No payment was made");
    expect(html).not.toContain("PAYMENT RECEIPT");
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
