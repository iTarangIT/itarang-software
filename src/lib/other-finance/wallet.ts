/**
 * Other Finance — the prepaid DEALER wallet (docs/other-finance-plan-v3.html §4).
 *
 * A one-for-one copy of the NBFC wallet engine (src/lib/nbfc/charging.ts,
 * E-137 / E-160) keyed by dealer code instead of tenant, without the catalogue
 * table: the two charges (processing, disbursal) come from
 * other-finance/settings.ts. Same guarantees:
 *   • every write is one transaction with the wallet row locked FOR UPDATE
 *   • the ledger is append-only; balance_after snapshots the running balance
 *   • provider money-in is idempotent on (provider_name, provider_event_id)
 *   • a short balance BLOCKS new chargeable work (the credit report, dispatch)
 *     and nothing else — recording EMIs and reading files are never blocked.
 */
import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { dealerWalletInflows, dealerWalletLedger, dealerWallets } from "@/lib/db/schema";
import { effectivePrices } from "./settings";
import { queueReceipt } from "./receipts";
import { isPaymentLine } from "./receipt-rules";
import { insufficientFundsMessage, summarize, type WalletSummaryCore } from "./rules";

export { insufficientFundsMessage, summarize } from "./rules";

export type WalletTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export function monthKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export const n = (v: string | number | null | undefined): number => {
  const x = typeof v === "number" ? v : Number(v ?? 0);
  return Number.isFinite(x) ? x : 0;
};

/** Returns the wallet row, creating a zero-balance one on first access. */
export async function getOrCreateDealerWallet(dealerCode: string) {
  const [existing] = await db.select().from(dealerWallets).where(eq(dealerWallets.dealer_code, dealerCode)).limit(1);
  if (existing) return existing;
  await db.insert(dealerWallets).values({ dealer_code: dealerCode }).onConflictDoNothing({ target: dealerWallets.dealer_code });
  const [row] = await db.select().from(dealerWallets).where(eq(dealerWallets.dealer_code, dealerCode)).limit(1);
  return row;
}

export type WalletSummary = WalletSummaryCore;

export async function walletSummary(dealerCode: string): Promise<WalletSummary> {
  const [wallet, prices, [last]] = await Promise.all([
    getOrCreateDealerWallet(dealerCode),
    effectivePrices(dealerCode),
    db
      .select({ amount: dealerWalletLedger.amount, at: dealerWalletLedger.created_at })
      .from(dealerWalletLedger)
      .where(and(eq(dealerWalletLedger.dealer_code, dealerCode), sql`${dealerWalletLedger.kind} IN ('topup','manual_credit')`))
      .orderBy(desc(dealerWalletLedger.created_at))
      .limit(1),
  ]);
  const balance = n(wallet.balance);
  return summarize(dealerCode, balance, prices, last ? { amount: n(last.amount), at: last.at } : null);
}

export class InsufficientFundsError extends Error {
  readonly code = "INSUFFICIENT_FUNDS";
  readonly status = 402;
  constructor(
    readonly balance: number,
    readonly needed: number,
  ) {
    super(insufficientFundsMessage(balance, needed));
  }
}

/** Blocks NEW chargeable work when the balance cannot cover `amount`. */
export async function assertDealerChargeable(dealerCode: string, amount: number): Promise<void> {
  if (amount <= 0) return;
  const wallet = await getOrCreateDealerWallet(dealerCode);
  if (n(wallet.balance) < amount) throw new InsufficientFundsError(n(wallet.balance), amount);
}

/** True when the balance covers `amount` (no throw). */
export async function canCover(dealerCode: string, amount: number): Promise<{ ok: boolean; balance: number }> {
  const wallet = await getOrCreateDealerWallet(dealerCode);
  const balance = n(wallet.balance);
  return { ok: amount <= 0 || balance >= amount, balance };
}

/** E-405 adds `renewal` (access period renewed from the wallet). */
export type ChargeType = "processing" | "disbursal" | "renewal" | "verification" | "full_file";

interface LineBase {
  dealerCode: string;
  description: string;
  planId?: string | null;
  leadId?: string | null;
  postedBy?: string | null;
  reason?: string | null;
  tx?: WalletTx;
}

/** Lock the wallet row (creating it if needed) and return the current balance. */
async function lockedBalance(tx: WalletTx, dealerCode: string): Promise<number> {
  const [wallet] = await tx.select().from(dealerWallets).where(eq(dealerWallets.dealer_code, dealerCode)).limit(1).for("update");
  if (wallet) return n(wallet.balance);
  await tx.insert(dealerWallets).values({ dealer_code: dealerCode }).onConflictDoNothing({ target: dealerWallets.dealer_code });
  return 0;
}

async function postLine(
  tx: WalletTx,
  args: LineBase & {
    kind: "charge" | "refund" | "topup" | "manual_credit" | "reversal" | "adjustment";
    chargeType?: ChargeType | null;
    /** Signed: < 0 debit, > 0 credit. */
    amount: number;
    providerEventId?: string | null;
    /** Charges must not take the balance below zero; credits always post. */
    enforceBalance?: boolean;
  },
): Promise<{ id: string; balance_after: number }> {
  const before = await lockedBalance(tx, args.dealerCode);
  const after = Math.round((before + args.amount) * 100) / 100;
  if (args.enforceBalance && after < 0) throw new InsufficientFundsError(before, Math.abs(args.amount));
  const [led] = await tx
    .insert(dealerWalletLedger)
    .values({
      dealer_code: args.dealerCode,
      kind: args.kind,
      charge_type: args.chargeType ?? null,
      description: args.description,
      amount: String(args.amount),
      balance_after: String(after),
      plan_id: args.planId ?? null,
      lead_id: args.leadId ?? null,
      provider_event_id: args.providerEventId ?? null,
      posted_by: args.postedBy ?? null,
      reason: args.reason ?? null,
      month: monthKey(),
    })
    .returning({ id: dealerWalletLedger.id });
  await tx
    .update(dealerWallets)
    .set({ balance: String(after), updated_at: new Date() })
    .where(eq(dealerWallets.dealer_code, args.dealerCode));
  // E-414 — sent only after this transaction commits.
  if (isPaymentLine(args.kind)) queueReceipt(led.id);
  return { id: led.id, balance_after: after };
}

const inTx = <T>(tx: WalletTx | undefined, fn: (t: WalletTx) => Promise<T>): Promise<T> =>
  tx ? fn(tx) : db.transaction((t) => fn(t));

/** Debit one of the two per-file charges. Throws InsufficientFundsError when short. */
export function postDealerCharge(
  args: LineBase & { chargeType: ChargeType; amount: number },
) {
  if (args.amount <= 0) return Promise.resolve(null);
  return inTx(args.tx, (t) =>
    postLine(t, { ...args, kind: "charge", amount: -Math.abs(args.amount), enforceBalance: true }),
  );
}

/** Credit a charge back (file stopped inside the refund window, wrong debit). */
export function postDealerRefund(args: LineBase & { chargeType?: ChargeType | null; amount: number }) {
  return inTx(args.tx, (t) => postLine(t, { ...args, kind: "refund", amount: Math.abs(args.amount) }));
}

/** Admin manual credit (pilots, goodwill) — reason mandatory, logged. */
export function postManualCredit(args: LineBase & { amount: number; reason: string }) {
  return inTx(args.tx, (t) => postLine(t, { ...args, kind: "manual_credit", amount: Math.abs(args.amount) }));
}

/** Admin reverses a wrong line: posts the opposite amount, referencing it. */
export async function reverseLedgerLine(args: { ledgerId: string; reason: string; postedBy: string | null }) {
  return db.transaction(async (t) => {
    const [line] = await t.select().from(dealerWalletLedger).where(eq(dealerWalletLedger.id, args.ledgerId)).limit(1);
    if (!line) throw Object.assign(new Error("Ledger line not found"), { status: 404 });
    if (line.kind === "reversal") throw Object.assign(new Error("A reversal cannot be reversed"), { status: 409 });
    return postLine(t, {
      dealerCode: line.dealer_code,
      kind: "reversal",
      chargeType: (line.charge_type as "processing" | "disbursal" | null) ?? null,
      amount: -n(line.amount),
      description: `Reversal — ${line.description}`,
      planId: line.plan_id,
      leadId: line.lead_id,
      postedBy: args.postedBy,
      reason: args.reason,
    });
  });
}

export interface CreditInflowArgs {
  dealerCode: string;
  providerName: string;
  /** Provider-stable id (payment id) — the dedupe key. */
  providerEventId: string;
  /** Rupees. */
  amount: number;
  rawStatus?: string | null;
  raw?: unknown;
  description?: string;
}

export type CreditInflowResult =
  | { credited: true; ledgerId: string; balance_after: number; idempotent: false }
  | { credited: false; idempotent: true };

/** Idempotent recharge credit — a webhook delivered twice credits once. */
export async function creditDealerInflow(args: CreditInflowArgs): Promise<CreditInflowResult> {
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(dealerWalletInflows)
      .values({
        dealer_code: args.dealerCode,
        provider_name: args.providerName,
        provider_event_id: args.providerEventId,
        amount: String(Math.abs(args.amount)),
        raw_status: args.rawStatus ?? null,
        raw_payload: (args.raw ?? null) as Record<string, unknown> | null,
      })
      .onConflictDoNothing({ target: [dealerWalletInflows.provider_name, dealerWalletInflows.provider_event_id] })
      .returning({ id: dealerWalletInflows.id });
    if (inserted.length === 0) return { credited: false, idempotent: true } as const;

    const line = await postLine(tx, {
      dealerCode: args.dealerCode,
      kind: "topup",
      amount: Math.abs(args.amount),
      description: args.description ?? `Recharge · ${args.providerName} · ${args.providerEventId}`,
      providerEventId: args.providerEventId,
    });
    await tx.update(dealerWalletInflows).set({ ledger_id: line.id }).where(eq(dealerWalletInflows.id, inserted[0].id));
    return { credited: true, ledgerId: line.id, balance_after: line.balance_after, idempotent: false } as const;
  });
}

export interface LedgerQuery {
  month?: string | null;
  limit?: number;
  from?: Date | null;
  to?: Date | null;
}

export async function ledger(dealerCode: string, q: LedgerQuery = {}) {
  const where = [eq(dealerWalletLedger.dealer_code, dealerCode)];
  if (q.month) where.push(eq(dealerWalletLedger.month, q.month));
  if (q.from) where.push(gte(dealerWalletLedger.created_at, q.from));
  if (q.to) where.push(lte(dealerWalletLedger.created_at, q.to));
  return db
    .select()
    .from(dealerWalletLedger)
    .where(and(...where))
    .orderBy(desc(dealerWalletLedger.created_at))
    .limit(Math.min(Math.max(q.limit ?? 200, 1), 1000));
}

/** Admin › Wallets — every dealer wallet with this month's charge totals. */
export async function allWallets() {
  const month = monthKey();
  const rows = await db
    .select({
      dealer_code: dealerWallets.dealer_code,
      balance: dealerWallets.balance,
      updated_at: dealerWallets.updated_at,
      charged_month: sql<string>`COALESCE((SELECT -SUM(l.amount) FROM dealer_wallet_ledger l WHERE l.dealer_code = ${dealerWallets}.dealer_code AND l.kind = 'charge' AND l.month = ${month}), 0)`,
      files_month: sql<number>`(SELECT COUNT(DISTINCT l.plan_id)::int FROM dealer_wallet_ledger l WHERE l.dealer_code = ${dealerWallets}.dealer_code AND l.kind = 'charge' AND l.month = ${month})`,
      last_recharge_amount: sql<string | null>`(SELECT l.amount FROM dealer_wallet_ledger l WHERE l.dealer_code = ${dealerWallets}.dealer_code AND l.kind IN ('topup','manual_credit') ORDER BY l.created_at DESC LIMIT 1)`,
      last_recharge_at: sql<Date | null>`(SELECT l.created_at FROM dealer_wallet_ledger l WHERE l.dealer_code = ${dealerWallets}.dealer_code AND l.kind IN ('topup','manual_credit') ORDER BY l.created_at DESC LIMIT 1)`,
    })
    .from(dealerWallets)
    .orderBy(dealerWallets.dealer_code);
  return rows.map((r) => ({
    ...r,
    balance: n(r.balance),
    charged_month: n(r.charged_month),
    last_recharge_amount: r.last_recharge_amount == null ? null : n(r.last_recharge_amount),
  }));
}
