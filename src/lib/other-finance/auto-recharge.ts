/**
 * Other Finance — auto-recharge mandate on the dealer wallet (doc §13 Phase 3;
 * mirrors the NBFC wallet's §16.4 "iTarang Auto-Recharge Mandate").
 *
 *   dealer sets threshold + amount → registers the e-mandate (Razorpay Checkout,
 *   method emandate) → confirm (signature) stores the token → the maintenance
 *   cron debits `amount` whenever balance < threshold (once a day at most). The
 *   debit lands as an ordinary Razorpay payment carrying notes.itarang_purpose
 *   = "dealer_wallet", so the existing webhook branch credits the wallet.
 */
import { and, eq, lt, or, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { dealerWallets, dealers } from "@/lib/db/schema";
import { OfError, conflict } from "./errors";
import { effectivePrices } from "./settings";
import { getOrCreateDealerWallet, n } from "./wallet";

export interface AutoRechargeView {
  enabled: boolean;
  threshold: number | null;
  amount: number | null;
  status: "none" | "pending" | "registered" | "failed";
  mandate_ref: string | null;
  last_fired_at: Date | null;
  /** Online recharge (Checkout) configured on this server. */
  available: boolean;
}

export async function getAutoRecharge(dealerCode: string): Promise<AutoRechargeView> {
  const w = await getOrCreateDealerWallet(dealerCode);
  const { checkoutConfigured } = await import("@/lib/razorpay");
  return {
    enabled: w.auto_recharge_enabled,
    threshold: w.auto_recharge_threshold == null ? null : n(w.auto_recharge_threshold),
    amount: w.auto_recharge_amount == null ? null : n(w.auto_recharge_amount),
    status: (w.auto_recharge_status as AutoRechargeView["status"]) ?? "none",
    mandate_ref: w.auto_recharge_mandate_ref,
    last_fired_at: w.auto_recharge_last_fired_at,
    available: checkoutConfigured(),
  };
}

export async function saveAutoRecharge(dealerCode: string, patch: { enabled: boolean; threshold: number | null; amount: number | null }) {
  const prices = await effectivePrices(dealerCode);
  if (patch.enabled) {
    if (!patch.threshold || patch.threshold <= 0) throw new OfError("Set the balance below which the wallet recharges.", 400, "threshold_required");
    if (!patch.amount || patch.amount < prices.recharge_min) throw new OfError(`Recharge amount must be at least ₹${prices.recharge_min.toLocaleString("en-IN")}.`, 400, "amount_too_small");
    if (patch.amount > 200000) throw new OfError("Maximum auto-recharge is ₹2,00,000.", 400, "amount_too_large");
  }
  await getOrCreateDealerWallet(dealerCode);
  await db
    .update(dealerWallets)
    .set({ auto_recharge_enabled: patch.enabled, auto_recharge_threshold: patch.threshold == null ? null : String(patch.threshold), auto_recharge_amount: patch.amount == null ? null : String(patch.amount), updated_at: new Date() })
    .where(eq(dealerWallets.dealer_code, dealerCode));
  return getAutoRecharge(dealerCode);
}

/** Step 1 — create the mandate order; the browser opens Checkout with these params. */
export async function registerMandate(dealerCode: string, user: { id: string; email?: string | null; name?: string | null }) {
  const { checkoutConfigured, createEmandateCustomer, createEmandateOrder } = await import("@/lib/razorpay");
  if (!checkoutConfigured()) throw new OfError("Online payments are not configured on this server.", 503, "checkout_unavailable");
  const [d] = await db.select({ company: dealers.company_name, owner: dealers.owner_name, phone: dealers.owner_phone, email: dealers.owner_email }).from(dealers).where(eq(dealers.dealer_id, dealerCode)).limit(1);
  const contact = (d?.phone ?? "").replace(/\D/g, "").slice(-10);
  if (contact.length !== 10) throw new OfError("The dealer account needs a 10-digit owner phone before a mandate can be set up.", 400, "phone_required");
  const mandateRef = `ofw-${dealerCode}-${Date.now().toString(36)}`.slice(0, 60);
  const customer = await createEmandateCustomer({
    name: d?.company || d?.owner || dealerCode,
    email: d?.email || user.email || undefined,
    contact,
    notes: { itarang_purpose: "dealer_wallet_auto_recharge", itarang_dealer_code: dealerCode, itarang_mandate_ref: mandateRef },
  });
  const order = await createEmandateOrder({ customerId: customer.id, maxAmountPaise: 200000 * 100, authType: "netbanking", enachRef: mandateRef, leadId: mandateRef, nbfcId: 0 });
  await getOrCreateDealerWallet(dealerCode);
  await db
    .update(dealerWallets)
    .set({ auto_recharge_mandate_ref: mandateRef, auto_recharge_customer_id: customer.id, auto_recharge_order_id: order.order_id, auto_recharge_status: "pending", provider_name: "razorpay", updated_at: new Date() })
    .where(eq(dealerWallets.dealer_code, dealerCode));
  return { checkout: { order_id: order.order_id, key_id: order.key_id, customer_id: order.customer_id, amount: order.amount, currency: order.currency }, mandate_ref: mandateRef, name: d?.company || d?.owner || dealerCode };
}

/** Step 2 — Checkout returned: verify the signature, read the token off the payment, mark registered. */
export async function confirmMandate(dealerCode: string, p: { order_id: string; payment_id: string; signature: string }) {
  const { verifyPaymentSignature, fetchPayment } = await import("@/lib/razorpay");
  if (!verifyPaymentSignature(p.order_id, p.payment_id, p.signature)) throw new OfError("The payment signature did not verify.", 400, "bad_signature");
  const w = await getOrCreateDealerWallet(dealerCode);
  if (w.auto_recharge_order_id !== p.order_id) throw conflict("This mandate order does not belong to your wallet.");
  const pay = await fetchPayment(p.payment_id).catch(() => null);
  const tokenId = (pay?.token_id as string | undefined) ?? null;
  await db
    .update(dealerWallets)
    .set({ auto_recharge_status: "registered", auto_recharge_token_id: tokenId ?? w.auto_recharge_token_id, updated_at: new Date() })
    .where(eq(dealerWallets.dealer_code, dealerCode));
  return getAutoRecharge(dealerCode);
}

/** Webhook: token.confirmed / rejected for a dealer mandate, matched by order or customer id. */
export async function mandateWebhook(p: { orderId: string | null; customerId: string | null; tokenId: string | null; status: "registered" | "failed" }): Promise<boolean> {
  if (!p.orderId && !p.customerId) return false;
  const [w] = await db
    .select()
    .from(dealerWallets)
    .where(or(p.orderId ? eq(dealerWallets.auto_recharge_order_id, p.orderId) : sql`false`, p.customerId ? eq(dealerWallets.auto_recharge_customer_id, p.customerId) : sql`false`))
    .limit(1);
  if (!w) return false;
  await db
    .update(dealerWallets)
    .set({ auto_recharge_status: p.status, auto_recharge_token_id: p.tokenId ?? w.auto_recharge_token_id, updated_at: new Date() })
    .where(eq(dealerWallets.id, w.id));
  return true;
}

export async function removeMandate(dealerCode: string) {
  await db
    .update(dealerWallets)
    .set({ auto_recharge_enabled: false, auto_recharge_status: "none", auto_recharge_token_id: null, auto_recharge_order_id: null, auto_recharge_customer_id: null, auto_recharge_mandate_ref: null, updated_at: new Date() })
    .where(eq(dealerWallets.dealer_code, dealerCode));
  return getAutoRecharge(dealerCode);
}

/** Cron: one debit per wallet per day when balance < threshold. Credit lands via the webhook. */
export async function runAutoRecharge(now: Date = new Date(), dry = false) {
  const dayAgo = new Date(now.getTime() - 24 * 3_600_000);
  const due = await db
    .select()
    .from(dealerWallets)
    .where(
      and(
        eq(dealerWallets.auto_recharge_enabled, true),
        eq(dealerWallets.auto_recharge_status, "registered"),
        sql`${dealerWallets.auto_recharge_threshold} IS NOT NULL AND ${dealerWallets.balance} < ${dealerWallets.auto_recharge_threshold}`,
        or(isNull(dealerWallets.auto_recharge_last_fired_at), lt(dealerWallets.auto_recharge_last_fired_at, dayAgo)),
      ),
    );
  const out: Array<{ dealer: string; amount: number; status: string; payment_id?: string }> = [];
  for (const w of due) {
    const amount = n(w.auto_recharge_amount);
    if (amount <= 0 || !w.auto_recharge_customer_id || !w.auto_recharge_token_id) continue;
    if (dry) {
      out.push({ dealer: w.dealer_code, amount, status: "dry" });
      continue;
    }
    const { createRecurringDebit } = await import("@/lib/razorpay");
    const day = now.toISOString().slice(0, 10);
    const r = await createRecurringDebit({
      customerId: w.auto_recharge_customer_id,
      tokenId: w.auto_recharge_token_id,
      amountPaise: Math.round(amount * 100),
      idempotencyKey: `ofar|${w.dealer_code}|${day}`,
      notes: { itarang_purpose: "dealer_wallet", itarang_dealer_code: w.dealer_code, itarang_auto_recharge: "1" },
    }).catch((e: unknown) => ({ paymentId: "", status: `failed: ${e instanceof Error ? e.message : String(e)}` }));
    const failed = /fail|error/i.test(r.status);
    await db
      .update(dealerWallets)
      .set({ auto_recharge_last_fired_at: now, auto_recharge_status: failed ? "failed" : "registered", updated_at: now })
      .where(eq(dealerWallets.id, w.id));
    out.push({ dealer: w.dealer_code, amount, status: r.status, payment_id: r.paymentId || undefined });
    const { notifyAutoRecharge } = await import("./notify");
    void notifyAutoRecharge(w.dealer_code, amount, !failed);
  }
  return { checked: due.length, fired: out };
}
