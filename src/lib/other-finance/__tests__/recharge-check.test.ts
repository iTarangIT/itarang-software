import { describe, expect, it } from "vitest";
import { checkRecharge } from "../recharge-check";

const want = { orderId: "order_1", dealerCode: "D-1" };
const payment = { order_id: "order_1", status: "captured", amount: 50050, currency: "INR" };
const order = { id: "order_1", notes: { itarang_purpose: "dealer_wallet", itarang_dealer_code: "D-1" } };

describe("website recharge check", () => {
  it("credits what Razorpay collected, in rupees", () => {
    expect(checkRecharge(payment, order, want)).toEqual({ ok: true, amount: 500.5 });
  });
  it("waits for a payment that is not captured yet", () => {
    expect(checkRecharge({ ...payment, status: "authorized" }, order, want)).toEqual({ ok: false, reason: "not_captured" });
  });
  it("refuses another dealer's order, another purpose, another order, currency or no amount", () => {
    const bad = { ok: false, reason: "mismatch" };
    expect(checkRecharge(payment, { ...order, notes: { ...order.notes, itarang_dealer_code: "D-2" } }, want)).toEqual(bad);
    expect(checkRecharge(payment, { ...order, notes: { ...order.notes, itarang_purpose: "auction" } }, want)).toEqual(bad);
    expect(checkRecharge(payment, { ...order, notes: [] }, want)).toEqual(bad);
    expect(checkRecharge({ ...payment, order_id: "order_2" }, order, want)).toEqual(bad);
    expect(checkRecharge({ ...payment, currency: "USD" }, order, want)).toEqual(bad);
    expect(checkRecharge({ ...payment, amount: 0 }, order, want)).toEqual(bad);
  });
});
