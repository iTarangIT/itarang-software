/**
 * Other/Self Finance — what a website recharge is really worth. PURE.
 *
 * The Checkout signature only proves that payment X belongs to order Y on our
 * Razorpay account. The amount, the purpose and the dealer are read from
 * Razorpay's own records, never from the browser.
 */
export interface RzpPayment {
  order_id?: unknown;
  status?: unknown;
  amount?: unknown;
  currency?: unknown;
}

export interface RzpOrder {
  id?: unknown;
  notes?: unknown;
}

export type RechargeCheck =
  | { ok: true; amount: number }
  /** not_captured = wait, the money has not settled yet; mismatch = never credit. */
  | { ok: false; reason: "not_captured" | "mismatch" };

export function checkRecharge(payment: RzpPayment, order: RzpOrder, expected: { orderId: string; dealerCode: string }): RechargeCheck {
  const notes = (order.notes && typeof order.notes === "object" ? order.notes : {}) as Record<string, unknown>;
  const paise = Number(payment.amount);
  if (
    payment.order_id !== expected.orderId ||
    order.id !== expected.orderId ||
    notes.itarang_purpose !== "dealer_wallet" ||
    notes.itarang_dealer_code !== expected.dealerCode ||
    payment.currency !== "INR" ||
    !(paise > 0)
  ) {
    return { ok: false, reason: "mismatch" };
  }
  if (payment.status !== "captured") return { ok: false, reason: "not_captured" };
  return { ok: true, amount: paise / 100 };
}
