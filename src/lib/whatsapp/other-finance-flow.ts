/**
 * E-404 — Other Finance on the dealer WhatsApp console (doc §8, Phase 1).
 *
 * The dealer finances the customer and collects EMIs; iTarang verifies and
 * keeps the EMI book, paid from the dealer's prepaid wallet. This module is the
 * chat side of src/lib/other-finance/*:
 *
 *   menu row  "💳 Other Finance"  →  DC_OF_MENU (wallet line first)
 *     • Collections due   → today / this week / overdue list, tap a row → Record EMI
 *     • Record EMI        → pick the file → amount → mode → reference → saved
 *     • Wallet            → balance, files left, Recharge (Razorpay payment link)
 *     • Instalment files  → the dealer's files with status
 *   New Lead → "Other Finance" tapped: wallet-cost notice (or "not enabled").
 *   Finalize (consent in): the file is opened / moved on; wallet-short message.
 *   Pushed buttons: ofp_plan:<lead> (enter the plan), ofp_rchg:<lead>, ofp_later:<lead>.
 *
 * Plan entry in chat (battery → price → down → tenure → rate → summary → OTP →
 * down payment) is DC_OF_PLAN_*. Every money step is refused to a salesperson
 * session (dealer-only, like My Team).
 *
 * House rules: ≤3 buttons, ≤10 rows, titles ≤24 chars, "Please tap *…*",
 * "Reply with the number only — e.g. *118000*", *menu* exits.
 */

import type { ActiveDealer } from "./customer-lead";
import { registerLeadState } from "./lead-states";
import { registerLeadAction } from "./leadActionReply";
import { loadSession, mergeContext, reply, replyList, setSession, type Ctx, type SessionRow } from "./session-store";
import type { InboundEvent, ListRow, ReplyButton } from "./types";
import { rupees } from "@/lib/other-finance/rules";

export const DC_OF_MENU = "DC_OF_MENU";
export const DC_OF_WALLET = "DC_OF_WALLET";
export const DC_OF_RCHG_AMT = "DC_OF_RCHG_AMT";
export const DC_OF_RCHG_OTHER = "DC_OF_RCHG_OTHER";
export const DC_OF_FILES = "DC_OF_FILES";
export const DC_OF_COLLECT = "DC_OF_COLLECT";
export const DC_OF_EMI_PICK = "DC_OF_EMI_PICK";
export const DC_OF_EMI_AMT = "DC_OF_EMI_AMT";
export const DC_OF_EMI_MODE = "DC_OF_EMI_MODE";
export const DC_OF_EMI_REF = "DC_OF_EMI_REF";
export const DC_OF_PLAN_BATT = "DC_OF_PLAN_BATT";
export const DC_OF_PLAN_PRICE = "DC_OF_PLAN_PRICE";
export const DC_OF_PLAN_DOWN = "DC_OF_PLAN_DOWN";
export const DC_OF_PLAN_TENURE = "DC_OF_PLAN_TENURE";
export const DC_OF_PLAN_RATE = "DC_OF_PLAN_RATE";
export const DC_OF_PLAN_SUMMARY = "DC_OF_PLAN_SUMMARY";
export const DC_OF_PLAN_OTP = "DC_OF_PLAN_OTP";
export const DC_OF_PLAN_DP = "DC_OF_PLAN_DP";

/** Per-session Other Finance scratch (ctx.of). */
export interface OfCtx {
  planId?: string;
  fileNo?: string;
  customer?: string;
  /** Record EMI */
  emiAmount?: number;
  emiMode?: string;
  /** Plan entry */
  battSerial?: string;
  battModel?: string;
  price?: number;
  down?: number;
  tenure?: number;
  rate?: number;
  /** Down payment at dispatch */
  dpAmount?: number;
  /** Recharge */
  rechargeLinkId?: string;
}

type CtxWithOf = Ctx & { of?: OfCtx };

const MENU_ROWS: ListRow[] = [
  { id: "of_collect", title: "📅 Collections due", description: "Today, this week, overdue" },
  { id: "of_record", title: "✍️ Record EMI", description: "A customer paid an instalment" },
  { id: "of_wallet", title: "💰 Wallet", description: "Balance, files left, recharge" },
  { id: "of_files", title: "📁 Instalment files", description: "Every Other Finance file" },
  { id: "of_back", title: "⬅️ Back", description: "Main menu" },
];

const MODE_ROWS: ListRow[] = [
  { id: "mode_cash", title: "Cash" },
  { id: "mode_upi", title: "UPI" },
  { id: "mode_bank_transfer", title: "Bank transfer" },
  { id: "mode_cheque", title: "Cheque" },
  { id: "mode_qr", title: "QR" },
];

const RECHARGE_ROWS: ListRow[] = [
  { id: "rchg_500", title: "₹500" },
  { id: "rchg_1000", title: "₹1,000" },
  { id: "rchg_2000", title: "₹2,000" },
  { id: "rchg_5000", title: "₹5,000" },
  { id: "rchg_other", title: "Other amount" },
];

const TENURE_ROWS: ListRow[] = [6, 9, 12, 18, 24].map((m) => ({ id: `ten_${m}`, title: `${m} months` }));

type Mode = "cash" | "upi" | "bank_transfer" | "cheque" | "qr";

const isMenuWord = (t: string) => /^(menu|home|back|exit|cancel)$/i.test(t.trim());
const isSalesperson = (d: ActiveDealer) => d.actor?.role === "salesperson";
const txt = (e: InboundEvent) => (e.text ?? "").trim();
const fmtDate = (d: Date | string) => new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

async function ofCtx(session: SessionRow): Promise<OfCtx> {
  const fresh = await loadSession(session.id);
  return ((fresh.context as CtxWithOf)?.of ?? {}) as OfCtx;
}
async function setOf(session: SessionRow, patch: Partial<OfCtx> | null) {
  await mergeContext(session, (ctx) => {
    const c = ctx as CtxWithOf;
    c.of = patch === null ? undefined : { ...(c.of ?? {}), ...patch };
  });
}

async function backToMain(session: SessionRow, dealer: ActiveDealer) {
  await setOf(session, null);
  const { showDealerMenu } = await import("./orchestrator");
  await showDealerMenu(session, dealer);
}

/** Money text typed by the dealer → rupees; null when not a number. */
export function parseRupees(t: string): number | null {
  const cleaned = t.replace(/[₹,\s]/g, "").replace(/^rs\.?/i, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const v = Number(cleaned);
  return Number.isFinite(v) && v >= 0 ? v : null;
}

function parseMode(id: string): Mode | null {
  const m = /^mode_(cash|upi|bank_transfer|cheque|qr)$/.exec(id);
  if (m) return m[1] as Mode;
  const t = id.toLowerCase();
  if (/cash/.test(t)) return "cash";
  if (/upi/.test(t)) return "upi";
  if (/bank|neft|imps|transfer/.test(t)) return "bank_transfer";
  if (/cheque|check/.test(t)) return "cheque";
  if (/qr/.test(t)) return "qr";
  return null;
}

// ── Gate at New Lead → payment "Other Finance" ───────────────────────────────

/** onLeadPayment: the dealer tapped *Other Finance*. Refuses (and says why) when the dealer is not enabled. */
export async function otherFinanceGate(session: SessionRow, dealer: ActiveDealer): Promise<{ ok: boolean }> {
  try {
    const { getDealerConfig, effectivePrices } = await import("@/lib/other-finance/settings");
    const cfg = await getDealerConfig(dealer.dealerCode);
    if (!cfg.enabled) {
      await reply(
        session,
        "⚠️ *Other Finance isn't switched on for your dealership yet.*\n\n" +
          "Ask iTarang to enable it (Admin → Other Finance). Until then please pick *iTarang Finance* or *Cash*.",
      );
      return { ok: false };
    }
    const { walletSummary } = await import("@/lib/other-finance/wallet");
    const [prices, wallet] = await Promise.all([effectivePrices(dealer.dealerCode, cfg), walletSummary(dealer.dealerCode)]);
    await reply(
      session,
      `💳 *Other Finance* — you finance the customer, iTarang verifies.\n\n` +
        `This file will use *${rupees(prices.processing_charge)}* from your wallet for the credit report and *${rupees(prices.disbursal_charge)}* at dispatch.\n` +
        `Wallet balance: *${rupees(wallet.balance)}* (${wallet.files_left} file${wallet.files_left === 1 ? "" : "s"} left).` +
        (wallet.blocked ? `\n\n⚠️ Too low for the report — recharge from *menu → Other Finance → Wallet* before the customer signs.` : ""),
    );
    return { ok: true };
  } catch (err) {
    console.error("[WhatsApp/other-finance] gate failed:", err);
    return { ok: true };
  }
}

/** finalizeLead(): consent is in — open/move the file and say what happens next. */
export async function afterLeadSubmitted(dealer: ActiveDealer, leadId: string): Promise<string | null> {
  try {
    const { afterLeadSaved, afterConsentOrSubmit } = await import("@/lib/other-finance/hooks");
    const opened = await afterLeadSaved({ leadId, dealerCode: dealer.dealerCode, paymentMethod: "other_finance", userId: dealer.uploaderId, channel: "whatsapp" });
    if (!opened) return null;
    await afterConsentOrSubmit(leadId, "consent");
    const { getPlanByLead } = await import("@/lib/other-finance/files");
    const plan = await getPlanByLead(leadId);
    if (!plan) return null;
    switch (plan.status) {
      case "waiting_wallet":
        return `💳 *Other Finance file ${plan.file_no}* — waiting for your wallet. Recharge from *menu → Other Finance → Wallet* and the credit report runs on its own.`;
      case "report_pending":
        return `💳 *Other Finance file ${plan.file_no}* — with iTarang. They will run the credit report and decide; you'll get a message here.`;
      case "needs_decision":
        return `💳 *Other Finance file ${plan.file_no}* — credit report done, with iTarang for the decision. You'll get a message here.`;
      case "approved":
        return `💳 *Other Finance file ${plan.file_no}* — ✅ approved! Tap *Enter plan* in the next message, or open it from *menu → Other Finance*.`;
      default:
        return `💳 *Other Finance file ${plan.file_no}* opened — ${plan.status.replace(/_/g, " ")}.`;
    }
  } catch (err) {
    console.error("[WhatsApp/other-finance] after submit failed:", err);
    return null;
  }
}

// ── Menu ─────────────────────────────────────────────────────────────────────

export async function showOtherFinanceMenu(session: SessionRow, dealer: ActiveDealer): Promise<void> {
  const { getDealerConfig } = await import("@/lib/other-finance/settings");
  const cfg = await getDealerConfig(dealer.dealerCode);
  if (!cfg.enabled) {
    await reply(session, "💳 *Other Finance* isn't switched on for your dealership yet. Ask iTarang to enable it.\n\nSend *menu* to go back.");
    return;
  }
  const { walletSummary } = await import("@/lib/other-finance/wallet");
  const { dueDigest } = await import("@/lib/other-finance/payments");
  const [wallet, digest] = await Promise.all([walletSummary(dealer.dealerCode), dueDigest(dealer.dealerCode)]);
  await setOf(session, null);
  await setSession(session.id, { current_state: DC_OF_MENU });
  const dueLine = digest.due_today.length ? `\n📅 Due today: *${digest.due_today.length}* · ${rupees(digest.due_today.reduce((s, r) => s + r.remaining, 0))}` : "";
  const odLine = digest.overdue.length ? `\n🔴 Overdue: *${digest.overdue.length}* · ${rupees(digest.overdue.reduce((s, r) => s + r.remaining, 0))}` : "";
  await replyList(
    session,
    `💳 *Other Finance*\n\n💰 Wallet: *${rupees(wallet.balance)}* — ${wallet.files_left} file${wallet.files_left === 1 ? "" : "s"} left${wallet.low ? " ⚠️ low" : ""}${dueLine}${odLine}\n\nPlease tap an option.`,
    "Open",
    isSalesperson(dealer) ? MENU_ROWS.filter((r) => r.id === "of_collect" || r.id === "of_files" || r.id === "of_back") : MENU_ROWS,
  );
}

async function onMenu(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  switch (id) {
    case "of_collect":
      return await showCollections(session, dealer);
    case "of_record":
      if (isSalesperson(dealer)) return await denySalesperson(session, dealer);
      return await startRecordEmi(session, dealer);
    case "of_wallet":
      if (isSalesperson(dealer)) return await denySalesperson(session, dealer);
      return await showWallet(session, dealer);
    case "of_files":
      return await showFiles(session, dealer);
    case "of_back":
      return await backToMain(session, dealer);
    default:
      if (isMenuWord(id)) return await backToMain(session, dealer);
      if (/collect|due/i.test(id)) return await showCollections(session, dealer);
      if (/record|emi|paid/i.test(id)) return isSalesperson(dealer) ? await denySalesperson(session, dealer) : await startRecordEmi(session, dealer);
      if (/wallet|recharge|balance/i.test(id)) return isSalesperson(dealer) ? await denySalesperson(session, dealer) : await showWallet(session, dealer);
      if (/file/i.test(id)) return await showFiles(session, dealer);
      return await showOtherFinanceMenu(session, dealer);
  }
}

async function denySalesperson(session: SessionRow, dealer: ActiveDealer) {
  await reply(session, "Only the dealer's own number can record money or recharge the wallet.");
  await showOtherFinanceMenu(session, dealer);
}

// ── Wallet + recharge ────────────────────────────────────────────────────────

async function showWallet(session: SessionRow, dealer: ActiveDealer): Promise<void> {
  const { walletSummary, ledger } = await import("@/lib/other-finance/wallet");
  const [w, lines] = await Promise.all([walletSummary(dealer.dealerCode), ledger(dealer.dealerCode, { limit: 3 })]);
  const recent = lines.length
    ? "\n\n*Recent:*\n" +
      lines
        .map((l) => `• ${new Date(l.created_at).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })} ${Number(l.amount) < 0 ? "−" : "+"}${rupees(Math.abs(Number(l.amount)))} — ${l.description ?? l.kind}`)
        .join("\n")
    : "";
  await setSession(session.id, { current_state: DC_OF_WALLET });
  await reply(
    session,
    `💰 *Wallet*\n\nBalance: *${rupees(w.balance)}*\nEach file costs ${rupees(w.prices.per_file)} → *${w.files_left}* file${w.files_left === 1 ? "" : "s"} left${w.low ? " ⚠️ running low" : ""}.${recent}\n\nPlease tap *Recharge* or send *menu*.`,
    [
      { id: "of_recharge", title: "Recharge" },
      { id: "of_menu", title: "Other Finance" },
    ],
  );
}

async function onWallet(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  if (id === "of_recharge" || /recharge|top ?up|add/i.test(id)) {
    if (isSalesperson(dealer)) return await denySalesperson(session, dealer);
    await setSession(session.id, { current_state: DC_OF_RCHG_AMT });
    await replyList(session, "💳 *Recharge the wallet*\n\nHow much would you like to add?", "Amount", RECHARGE_ROWS);
    return;
  }
  if (id === "of_menu") return await showOtherFinanceMenu(session, dealer);
  if (isMenuWord(id)) return await backToMain(session, dealer);
  return await showWallet(session, dealer);
}

async function onRechargeAmount(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  if (isMenuWord(id)) return await backToMain(session, dealer);
  if (id === "rchg_other") {
    await setSession(session.id, { current_state: DC_OF_RCHG_OTHER });
    await reply(session, "Reply with the amount only — e.g. *1500*");
    return;
  }
  const m = /^rchg_(\d+)$/.exec(id);
  const amount = m ? Number(m[1]) : parseRupees(id);
  if (!amount) {
    await replyList(session, "Please tap an amount, or *Other amount* to type one.", "Amount", RECHARGE_ROWS);
    return;
  }
  await sendRechargeLink(session, dealer, amount);
}

async function onRechargeOther(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  if (isMenuWord(id)) return await backToMain(session, dealer);
  const amount = parseRupees(id);
  if (!amount) {
    await reply(session, "That doesn't look like an amount. Reply with the number only — e.g. *1500*");
    return;
  }
  await sendRechargeLink(session, dealer, amount);
}

async function sendRechargeLink(session: SessionRow, dealer: ActiveDealer, amount: number): Promise<void> {
  const { effectivePrices } = await import("@/lib/other-finance/settings");
  const prices = await effectivePrices(dealer.dealerCode);
  if (amount < prices.recharge_min) {
    await reply(session, `Minimum recharge is *${rupees(prices.recharge_min)}*. Reply with the amount only — e.g. *${prices.recharge_min}*`);
    return;
  }
  if (amount > 200000) {
    await reply(session, "Maximum is ₹2,00,000 per payment. Reply with a smaller amount.");
    return;
  }
  try {
    const { checkoutConfigured, getRazorpay } = await import("@/lib/razorpay");
    if (!checkoutConfigured()) {
      await reply(session, "Online recharge isn't set up on this server yet. Ask iTarang to add the amount by hand (Admin → Other Finance → Add credit).");
      return await showOtherFinanceMenu(session, dealer);
    }
    const rzp = getRazorpay();
    const link = (await rzp.paymentLink.create({
      amount: Math.round(amount * 100),
      currency: "INR",
      accept_partial: false,
      reference_id: `ofw-${dealer.dealerCode}-${Date.now()}`.slice(0, 40),
      description: `iTarang Other Finance wallet recharge ${rupees(amount)}`,
      customer: { name: dealer.dealerName, contact: session.wa_phone ? `+${session.wa_phone.replace(/^\+/, "")}` : undefined },
      notify: { sms: false, email: false },
      reminder_enable: false,
      expire_by: Math.floor(Date.now() / 1000) + 30 * 60,
      notes: { itarang_purpose: "dealer_wallet", itarang_dealer_code: dealer.dealerCode, itarang_user_id: dealer.uploaderId },
    } as Parameters<typeof rzp.paymentLink.create>[0])) as { id?: string; short_url?: string };
    await setOf(session, { rechargeLinkId: link.id });
    await setSession(session.id, { current_state: DC_OF_WALLET });
    await reply(
      session,
      `💳 *Pay ${rupees(amount)} here:*\n${link.short_url ?? ""}\n\nThe link works for 30 minutes. Your wallet is credited the moment the payment lands, and any file waiting on the wallet moves on by itself.\n\nSend *menu* when done.`,
    );
  } catch (err) {
    console.error("[WhatsApp/other-finance] payment link failed:", err);
    await reply(session, "Could not create the payment link just now. Please try again in a minute, or recharge from the dealer portal → Other Finance → Wallet.");
    await showOtherFinanceMenu(session, dealer);
  }
}

// ── Files / collections ──────────────────────────────────────────────────────

const STATUS_SHORT: Record<string, string> = {
  checks_pending: "checks pending",
  waiting_wallet: "⚠️ waiting for recharge",
  report_pending: "credit report pending",
  needs_decision: "with iTarang",
  document_requested: "document needed",
  approved: "✅ approved — enter plan",
  rejected: "❌ not approved",
  active: "active",
  closed: "completed",
  cancelled: "cancelled",
};

async function showFiles(session: SessionRow, dealer: ActiveDealer): Promise<void> {
  const { plansForDealer } = await import("@/lib/other-finance/files");
  const { fileRows } = await import("@/lib/other-finance/views");
  const plans = await plansForDealer(dealer.dealerCode);
  const rows = await fileRows(plans.slice(0, 10));
  if (rows.length === 0) {
    await reply(session, "📁 No Other Finance files yet. Create a lead from *New Lead* and pick *Other Finance*.");
    return await showOtherFinanceMenu(session, dealer);
  }
  await setSession(session.id, { current_state: DC_OF_FILES });
  const listRows: ListRow[] = rows.map((r) => ({
    id: `off_${r.id}`,
    title: r.customer.slice(0, 24),
    description: `${r.file_no} · ${STATUS_SHORT[r.status] ?? r.status}${r.progress ? ` · paid ${r.progress.paid_count}/${r.progress.total_count}` : ""}`.slice(0, 72),
  }));
  await replyList(session, `📁 *Instalment files* (${plans.length})\n\nTap a file to see it.`, "Files", listRows);
}

async function showFile(session: SessionRow, dealer: ActiveDealer, planId: string): Promise<void> {
  const { requirePlan, assertPlanDealer } = await import("@/lib/other-finance/files");
  const { fileRows } = await import("@/lib/other-finance/views");
  const plan = await requirePlan(planId);
  assertPlanDealer(plan, dealer.dealerCode);
  const [r] = await fileRows([plan]);
  const lines = [
    `📄 *${r.file_no}* — ${r.customer}`,
    `Status: *${STATUS_SHORT[r.status] ?? r.status}*`,
    r.credit_score != null ? `Credit score: *${r.credit_score}*` : null,
    r.condition_text ? `Condition: ${r.condition_text}` : null,
    r.plan ? `Plan: ${rupees(r.plan.loan)} · ${rupees(r.plan.emi)} × ${r.plan.months} @ ${r.plan.rate}%` : null,
    r.progress ? `Paid: ${r.progress.paid_count}/${r.progress.total_count} · outstanding ${rupees(r.progress.outstanding)}${r.progress.overdue_count ? ` · 🔴 ${r.progress.overdue_count} overdue` : ""}` : null,
    r.progress?.next_due ? `Next due: ${r.progress.next_due.due_date} · ${rupees(r.progress.next_due.remaining)}` : null,
    r.access_until ? `Access until: ${fmtDate(r.access_until)}` : null,
  ].filter(Boolean);
  const buttons: ReplyButton[] = [];
  if (r.status === "approved" && !isSalesperson(dealer)) buttons.push({ id: `ofpl_${plan.id}`, title: r.otp_verified ? "Dispatch" : "Enter plan" });
  if (r.status === "active" && !isSalesperson(dealer)) buttons.push({ id: `ofemi_${plan.id}`, title: "Record EMI" });
  if (r.status === "waiting_wallet" && !isSalesperson(dealer)) buttons.push({ id: "of_recharge", title: "Recharge" });
  buttons.push({ id: "of_menu", title: "Other Finance" });
  await setOf(session, { planId: plan.id, fileNo: plan.file_no, customer: r.customer });
  await setSession(session.id, { current_state: DC_OF_FILES });
  await reply(session, lines.join("\n"), buttons.slice(0, 3));
}

async function onFiles(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  if (isMenuWord(id)) return await backToMain(session, dealer);
  let m = /^ofpl_(.+)$/.exec(id);
  if (m) return await startPlanEntry(session, dealer, m[1]);
  m = /^ofemi_(.+)$/.exec(id);
  if (m) return await startEmiAmount(session, dealer, m[1]);
  if (id === "of_recharge") return await onWallet(session, event, dealer);
  if (id === "of_menu") return await showOtherFinanceMenu(session, dealer);
  m = /^off_(.+)$/.exec(id);
  if (!m) return await showOtherFinanceMenu(session, dealer);
  await showFile(session, dealer, m[1]);
}

async function showCollections(session: SessionRow, dealer: ActiveDealer): Promise<void> {
  const { collections } = await import("@/lib/other-finance/payments");
  const [week, overdue] = await Promise.all([collections(dealer.dealerCode, "week"), collections(dealer.dealerCode, "overdue")]);
  const today = new Date().toISOString().slice(0, 10);
  const dueToday = week.rows.filter((r) => r.due_date === today);
  const rows = [...overdue.rows, ...week.rows.filter((r) => r.overdue_days === 0)].slice(0, 10);
  if (rows.length === 0) {
    await reply(session, "📅 Nothing due this week and nothing overdue. 🎉");
    return await showOtherFinanceMenu(session, dealer);
  }
  await setSession(session.id, { current_state: DC_OF_COLLECT });
  const header =
    `📅 *Collections*\n\n` +
    `Due today: *${dueToday.length}* · ${rupees(dueToday.reduce((s, r) => s + r.remaining, 0))}\n` +
    `This week: *${week.rows.length}* · ${rupees(week.totals.amount)}\n` +
    `Overdue: *${overdue.rows.length}* · ${rupees(overdue.totals.amount)}\n\n` +
    (isSalesperson(dealer) ? "Tap a row to see the file." : "Tap a row to record its EMI.");
  await replyList(
    session,
    header,
    "Rows",
    rows.map((r) => ({
      id: `ofc_${r.plan_id}`,
      title: r.customer.slice(0, 24),
      description: `${r.overdue_days > 0 ? `🔴 ${r.overdue_days}d late` : `due ${r.due_date.slice(5)}`} · EMI ${r.seq}/${r.total_seq} · ${rupees(r.remaining)}`.slice(0, 72),
    })),
  );
}

async function onCollections(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  if (isMenuWord(id)) return await backToMain(session, dealer);
  const m = /^ofc_(.+)$/.exec(id);
  if (!m) return await showOtherFinanceMenu(session, dealer);
  if (isSalesperson(dealer)) return await showFile(session, dealer, m[1]);
  await startEmiAmount(session, dealer, m[1]);
}

// ── Record EMI ───────────────────────────────────────────────────────────────

async function startRecordEmi(session: SessionRow, dealer: ActiveDealer): Promise<void> {
  const { plansForDealer } = await import("@/lib/other-finance/files");
  const { fileRows } = await import("@/lib/other-finance/views");
  const plans = await plansForDealer(dealer.dealerCode, ["active"]);
  if (plans.length === 0) {
    await reply(session, "No active instalment files yet — an EMI can be recorded once a plan is dispatched.");
    return await showOtherFinanceMenu(session, dealer);
  }
  const rows = await fileRows(plans.slice(0, 10));
  await setSession(session.id, { current_state: DC_OF_EMI_PICK });
  await replyList(
    session,
    "✍️ *Record EMI*\n\nWhich customer paid?",
    "Customer",
    rows.map((r) => ({
      id: `ofc_${r.id}`,
      title: r.customer.slice(0, 24),
      description: `${r.file_no}${r.progress?.next_due ? ` · next ${r.progress.next_due.due_date.slice(5)} ${rupees(r.progress.next_due.remaining)}` : ""}`.slice(0, 72),
    })),
  );
}

async function onEmiPick(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  if (isMenuWord(id)) return await backToMain(session, dealer);
  const m = /^ofc_(.+)$/.exec(id);
  if (!m) return await startRecordEmi(session, dealer);
  await startEmiAmount(session, dealer, m[1]);
}

async function startEmiAmount(session: SessionRow, dealer: ActiveDealer, planId: string): Promise<void> {
  if (isSalesperson(dealer)) return await denySalesperson(session, dealer);
  const { requirePlan, assertPlanDealer } = await import("@/lib/other-finance/files");
  const { fileRows } = await import("@/lib/other-finance/views");
  const plan = await requirePlan(planId);
  assertPlanDealer(plan, dealer.dealerCode);
  if (plan.status !== "active") {
    await reply(session, `${plan.file_no} is ${STATUS_SHORT[plan.status] ?? plan.status} — an EMI can only be recorded on an active plan.`);
    return await showOtherFinanceMenu(session, dealer);
  }
  const [r] = await fileRows([plan]);
  await setOf(session, { planId: plan.id, fileNo: plan.file_no, customer: r.customer, emiAmount: undefined, emiMode: undefined });
  await setSession(session.id, { current_state: DC_OF_EMI_AMT });
  const next = r.progress?.next_due;
  const example = next ? Math.round(next.remaining) : 8251;
  await reply(
    session,
    `✍️ *${r.customer}* — ${plan.file_no}\n` +
      (next ? `Next EMI: *${rupees(next.remaining)}* due ${next.due_date}${r.progress!.overdue_amount ? ` · overdue ${rupees(r.progress!.overdue_amount)}` : ""}\n` : "") +
      `Outstanding: ${rupees(r.progress?.outstanding ?? 0)}\n\n` +
      `How much did the customer pay? Reply with the number only — e.g. *${example}*`,
    next ? [{ id: `ofamt_${example}`, title: rupees(example) }] : undefined,
  );
}

async function onEmiAmount(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  if (isMenuWord(id)) return await backToMain(session, dealer);
  const m = /^ofamt_(\d+)$/.exec(id);
  const amount = m ? Number(m[1]) : parseRupees(id);
  if (!amount || amount <= 0) {
    await reply(session, "That doesn't look like an amount. Reply with the number only — e.g. *8251*");
    return;
  }
  const of = await ofCtx(session);
  const { previewAllocation } = await import("@/lib/other-finance/payments");
  const prev = await previewAllocation(of.planId!, amount);
  if (prev.allocations.length === 0) {
    await reply(session, "Nothing is outstanding on this file.");
    return await showOtherFinanceMenu(session, dealer);
  }
  if (prev.leftover > 0) {
    await reply(session, `That is ${rupees(prev.leftover)} more than the whole outstanding amount (${rupees(amount - prev.leftover)}). Reply with that or less.`);
    return;
  }
  await setOf(session, { emiAmount: amount });
  await setSession(session.id, { current_state: DC_OF_EMI_MODE });
  await replyList(session, `${rupees(amount)} → ${prev.summary}\n\nHow was it paid?`, "Mode", MODE_ROWS);
}

async function onEmiMode(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  if (isMenuWord(id)) return await backToMain(session, dealer);
  const mode = parseMode(id);
  if (!mode) {
    await replyList(session, "Please tap how it was paid.", "Mode", MODE_ROWS);
    return;
  }
  await setOf(session, { emiMode: mode });
  if (mode === "cash") return await saveEmi(session, dealer, null);
  await setSession(session.id, { current_state: DC_OF_EMI_REF });
  await reply(session, "Reference number (UPI ref / cheque no / UTR)? Reply with it, or tap *Skip*.", [{ id: "ref_skip", title: "Skip" }]);
}

async function onEmiRef(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  if (isMenuWord(id)) return await backToMain(session, dealer);
  await saveEmi(session, dealer, id === "ref_skip" || /^skip$/i.test(id) ? null : id.slice(0, 120));
}

async function saveEmi(session: SessionRow, dealer: ActiveDealer, reference: string | null): Promise<void> {
  const of = await ofCtx(session);
  try {
    const { recordPayment } = await import("@/lib/other-finance/payments");
    const r = await recordPayment(of.planId!, {
      amount: of.emiAmount!,
      mode: (of.emiMode ?? "cash") as Mode,
      reference,
      by: dealer.uploaderId,
      byName: dealer.dealerName,
      channel: "whatsapp",
    });
    await reply(
      session,
      `✅ *Recorded ${rupees(of.emiAmount!)}* for ${of.customer} (${of.fileNo}).\n${r.allocation.summary}\n` +
        `Outstanding now: *${rupees(r.allocation.outstanding_after)}*${r.closed ? "\n\n🎉 All instalments paid — the file is complete." : ""}\n\n_You can edit this entry on the portal within 48 hours._`,
    );
  } catch (err) {
    const e = err as { message?: string };
    await reply(session, `Could not record it: ${e?.message ?? "unknown error"}. Please try again.`);
  }
  await showOtherFinanceMenu(session, dealer);
}

// ── Plan entry (approved file) ───────────────────────────────────────────────

async function startPlanEntry(session: SessionRow, dealer: ActiveDealer, planId: string): Promise<void> {
  if (isSalesperson(dealer)) return await denySalesperson(session, dealer);
  const { requirePlan, assertPlanDealer } = await import("@/lib/other-finance/files");
  const plan = await requirePlan(planId);
  assertPlanDealer(plan, dealer.dealerCode);
  if (plan.status !== "approved") {
    await reply(session, `${plan.file_no} is ${STATUS_SHORT[plan.status] ?? plan.status} — the plan can be entered once iTarang approves.`);
    return await showOtherFinanceMenu(session, dealer);
  }
  const { fileRows } = await import("@/lib/other-finance/views");
  const [r] = await fileRows([plan]);
  await setOf(session, { planId: plan.id, fileNo: plan.file_no, customer: r.customer });
  if (plan.selling_price && plan.tenure_months) {
    // Plan already saved (web or earlier chat) — jump to OTP / dispatch.
    if (plan.otp_verified_at) return await askDownPayment(session, dealer);
    return await sendOtp(session, dealer);
  }
  const cond = (plan.condition as { text?: string } | null)?.text;
  const { listDealerBatteries } = await import("@/lib/inventory/dealer-stock");
  const stock = await listDealerBatteries({ dealerId: dealer.dealerCode });
  if (stock.length === 0) {
    await reply(session, "You have no battery in stock to put on the plan. Add stock first, then come back.");
    return await showOtherFinanceMenu(session, dealer);
  }
  await setSession(session.id, { current_state: DC_OF_PLAN_BATT });
  await replyList(
    session,
    `📝 *Plan for ${r.customer}* (${plan.file_no})${cond ? `\n⚠️ Condition: ${cond}` : ""}\n\nWhich battery is the customer taking?`,
    "Battery",
    stock.slice(0, 10).map((b) => ({
      id: `batt_${b.serial_number}`,
      title: String(b.model_name ?? b.serial_number).slice(0, 24),
      description: `${b.serial_number}${b.price != null ? ` · ${rupees(Number(b.price))}` : ""}`.slice(0, 72),
    })),
  );
}

async function onPlanBatt(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  if (isMenuWord(id)) return await backToMain(session, dealer);
  const m = /^batt_(.+)$/.exec(id);
  const serial = m ? m[1] : id;
  const { listDealerBatteries } = await import("@/lib/inventory/dealer-stock");
  const stock = await listDealerBatteries({ dealerId: dealer.dealerCode });
  const b = stock.find((x) => x.serial_number === serial);
  if (!b) {
    await reply(session, "Please tap a battery from the list.");
    return;
  }
  const price = b.price != null ? Math.round(Number(b.price)) : null;
  await setOf(session, { battSerial: b.serial_number, battModel: b.model_name ?? undefined, price: price ?? undefined });
  await setSession(session.id, { current_state: DC_OF_PLAN_PRICE });
  await reply(session, `Selling price? Reply with the number only — e.g. *${price ?? 120000}*`, price ? [{ id: `price_${price}`, title: rupees(price) }] : undefined);
}

async function onPlanPrice(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  if (isMenuWord(id)) return await backToMain(session, dealer);
  const m = /^price_(\d+)$/.exec(id);
  const price = m ? Number(m[1]) : parseRupees(id);
  if (!price || price < 1000) {
    await reply(session, "Reply with the selling price in rupees — e.g. *120000*");
    return;
  }
  await setOf(session, { price });
  await setSession(session.id, { current_state: DC_OF_PLAN_DOWN });
  const pct = (p: number) => Math.round((price * p) / 100);
  await reply(session, `Down payment? Reply with the number only — e.g. *${pct(25)}*`, [
    { id: `down_${pct(20)}`, title: `20% ${rupees(pct(20))}` },
    { id: `down_${pct(30)}`, title: `30% ${rupees(pct(30))}` },
    { id: `down_${pct(40)}`, title: `40% ${rupees(pct(40))}` },
  ]);
}

async function onPlanDown(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  if (isMenuWord(id)) return await backToMain(session, dealer);
  const m = /^down_(\d+)$/.exec(id);
  const down = m ? Number(m[1]) : parseRupees(id);
  const of = await ofCtx(session);
  if (down == null || down >= (of.price ?? 0)) {
    await reply(session, `Reply with the down payment in rupees, less than the price ${rupees(of.price ?? 0)} — e.g. *${Math.round((of.price ?? 0) * 0.25)}*`);
    return;
  }
  await setOf(session, { down });
  await setSession(session.id, { current_state: DC_OF_PLAN_TENURE });
  await replyList(session, `Loan: *${rupees((of.price ?? 0) - down)}*\n\nOver how many months?`, "Tenure", TENURE_ROWS);
}

async function onPlanTenure(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  if (isMenuWord(id)) return await backToMain(session, dealer);
  const m = /^ten_(\d+)$/.exec(id) ?? /^(\d{1,2})\s*(months?|m)?$/i.exec(id);
  const tenure = m ? Number(m[1]) : null;
  if (!tenure || tenure < 3 || tenure > 24) {
    await replyList(session, "Please tap a tenure (3–24 months).", "Tenure", TENURE_ROWS);
    return;
  }
  await setOf(session, { tenure });
  await setSession(session.id, { current_state: DC_OF_PLAN_RATE });
  await reply(session, "Interest rate per year? Reply with the number only — e.g. *18*", [
    { id: "rate_0", title: "0% (no interest)" },
    { id: "rate_12", title: "12%" },
    { id: "rate_18", title: "18%" },
  ]);
}

async function onPlanRate(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  if (isMenuWord(id)) return await backToMain(session, dealer);
  const m = /^rate_(\d+)$/.exec(id);
  const rate = m ? Number(m[1]) : parseRupees(id.replace(/%/g, ""));
  if (rate == null || rate > 60) {
    await reply(session, "Reply with the yearly interest rate — e.g. *18*");
    return;
  }
  await setOf(session, { rate });
  await showPlanSummary(session, dealer);
}

async function showPlanSummary(session: SessionRow, dealer: ActiveDealer): Promise<void> {
  const of = await ofCtx(session);
  const { previewPlan } = await import("@/lib/other-finance/plan-rules");
  const { requirePlan } = await import("@/lib/other-finance/files");
  const plan = await requirePlan(of.planId!);
  const p = previewPlan(
    { selling_price: of.price!, down_payment: of.down!, tenure_months: of.tenure!, interest_pct: of.rate! },
    (plan.condition as { text: string } | null) ?? null,
  );
  if (p.violations.length) {
    await reply(session, `⚠️ ${p.violations.join("\n")}\n\nLet's start the plan again.`);
    return await startPlanEntry(session, dealer, of.planId!);
  }
  await setSession(session.id, { current_state: DC_OF_PLAN_SUMMARY });
  await reply(
    session,
    `📋 *Plan summary — ${of.customer}*\n\n` +
      `Battery: ${of.battModel ?? of.battSerial}\nPrice: ${rupees(of.price!)}\nDown payment: ${rupees(of.down!)}\nLoan: *${rupees(p.loan)}*\n` +
      `${of.tenure} months @ ${of.rate}% → EMI *${rupees(p.schedule.emi)}*\nTotal payable: ${rupees(p.schedule.total_payable)} (interest ${rupees(p.schedule.total_interest)})\nFirst EMI: ${p.schedule.rows[0]?.due_date}\n\n` +
      `Please tap *Confirm* to save and send the customer a code, or *Change*.`,
    [
      { id: "plan_ok", title: "Confirm" },
      { id: "plan_change", title: "Change" },
    ],
  );
}

async function onPlanSummary(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  if (isMenuWord(id)) return await backToMain(session, dealer);
  const of = await ofCtx(session);
  if (id === "plan_change" || /change|edit|^no$/i.test(id)) return await startPlanEntry(session, dealer, of.planId!);
  if (id !== "plan_ok" && !/confirm|^ok|yes|haan/i.test(id)) {
    await reply(session, "Please tap *Confirm* or *Change*.");
    return;
  }
  try {
    const { savePlan } = await import("@/lib/other-finance/plan");
    await savePlan(of.planId!, { battery_serial: of.battSerial!, selling_price: of.price!, down_payment: of.down!, tenure_months: of.tenure!, interest_pct: of.rate! }, dealer.uploaderId);
  } catch (err) {
    const e = err as { message?: string };
    await reply(session, `Could not save the plan: ${e?.message ?? "unknown error"}.`);
    return await showOtherFinanceMenu(session, dealer);
  }
  await sendOtp(session, dealer);
}

async function sendOtp(session: SessionRow, dealer: ActiveDealer): Promise<void> {
  const of = await ofCtx(session);
  const { sendPlanOtp } = await import("@/lib/other-finance/plan");
  const r = await sendPlanOtp(of.planId!);
  if (!r.ok) {
    await reply(session, `Could not send the code: ${r.error}`);
    return await showOtherFinanceMenu(session, dealer);
  }
  await setSession(session.id, { current_state: DC_OF_PLAN_OTP });
  const dev = (r as { devOtp?: string }).devOtp;
  const masked = (r as { maskedPhone?: string }).maskedPhone;
  await reply(
    session,
    `📲 A confirmation code was sent to the customer (${masked ?? "their phone"}).\n\nAsk them for it and reply with the *code*.${dev ? `\n\n_(dev) code: ${dev}_` : ""}`,
    [{ id: "otp_resend", title: "Resend" }],
  );
}

async function onPlanOtp(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  if (isMenuWord(id)) return await backToMain(session, dealer);
  if (id === "otp_resend") return await sendOtp(session, dealer);
  if (!/^\d{4,8}$/.test(id)) {
    await reply(session, "Reply with the code the customer received (digits only), or tap *Resend*.", [{ id: "otp_resend", title: "Resend" }]);
    return;
  }
  const of = await ofCtx(session);
  const { confirmPlanOtp } = await import("@/lib/other-finance/plan");
  const r = await confirmPlanOtp(of.planId!, id, dealer.uploaderId);
  if (!r.ok) {
    const left = (r as { attemptsLeft?: number }).attemptsLeft;
    await reply(session, `${r.error}${left != null ? ` (${left} attempts left)` : ""}`, [{ id: "otp_resend", title: "Resend" }]);
    return;
  }
  await reply(session, "✅ Customer confirmed the plan.");
  await askDownPayment(session, dealer);
}

async function askDownPayment(session: SessionRow, _dealer: ActiveDealer): Promise<void> {
  const of = await ofCtx(session);
  const { requirePlan } = await import("@/lib/other-finance/files");
  const plan = await requirePlan(of.planId!);
  const down = Number(plan.down_payment ?? 0);
  await setOf(session, { dpAmount: down });
  await setSession(session.id, { current_state: DC_OF_PLAN_DP });
  if (down <= 0) {
    await reply(session, "No down payment on this plan. Please tap *Dispatch* to hand over the battery and start the EMIs.", [{ id: "dp_none", title: "Dispatch" }]);
    return;
  }
  await replyList(session, `💵 Down payment *${rupees(down)}* — how did the customer pay it?\n\n(Tap *Not yet* to record it later as a payment.)`, "Mode", [...MODE_ROWS, { id: "dp_none", title: "Not yet" }]);
}

async function onPlanDp(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const id = txt(event);
  if (isMenuWord(id)) return await backToMain(session, dealer);
  const of = await ofCtx(session);
  const none = id === "dp_none" || /not yet|later|dispatch/i.test(id);
  const mode = none ? null : parseMode(id);
  if (!none && !mode) {
    await reply(session, "Please tap how the down payment was made, or *Not yet*.");
    return;
  }
  try {
    const { dispatchPlan } = await import("@/lib/other-finance/plan");
    const r = await dispatchPlan(of.planId!, {
      by: dealer.uploaderId,
      byName: dealer.dealerName,
      channel: "whatsapp",
      downPayment: mode && (of.dpAmount ?? 0) > 0 ? { amount: of.dpAmount, mode } : null,
    });
    await reply(
      session,
      `🎉 *Dispatched!* ${of.fileNo} — ${of.customer}\n\n` +
        `${r.installments} EMIs of ${rupees(Number(r.plan.emi ?? 0))}, first due ${r.plan.first_due_date}.\n` +
        `Wallet charged ${rupees(r.charged)} (disbursal). Access until ${fmtDate(r.access_until)}.\n\n` +
        `Record each EMI from *menu → Other Finance → Record EMI*.`,
    );
  } catch (err) {
    const e = err as { message?: string; code?: string };
    await reply(session, `Could not dispatch: ${e?.message ?? "unknown error"}${e?.code === "INSUFFICIENT_FUNDS" ? "\n\nRecharge from *Other Finance → Wallet* and tap Dispatch again." : ""}`);
  }
  await showOtherFinanceMenu(session, dealer);
}

// ── Registration ─────────────────────────────────────────────────────────────

registerLeadState(DC_OF_MENU, onMenu, { rerenderOnGreeting: false });
registerLeadState(DC_OF_WALLET, onWallet);
registerLeadState(DC_OF_RCHG_AMT, onRechargeAmount);
registerLeadState(DC_OF_RCHG_OTHER, onRechargeOther);
registerLeadState(DC_OF_FILES, onFiles);
registerLeadState(DC_OF_COLLECT, onCollections);
registerLeadState(DC_OF_EMI_PICK, onEmiPick);
registerLeadState(DC_OF_EMI_AMT, onEmiAmount);
registerLeadState(DC_OF_EMI_MODE, onEmiMode);
registerLeadState(DC_OF_EMI_REF, onEmiRef);
registerLeadState(DC_OF_PLAN_BATT, onPlanBatt);
registerLeadState(DC_OF_PLAN_PRICE, onPlanPrice);
registerLeadState(DC_OF_PLAN_DOWN, onPlanDown);
registerLeadState(DC_OF_PLAN_TENURE, onPlanTenure);
registerLeadState(DC_OF_PLAN_RATE, onPlanRate);
registerLeadState(DC_OF_PLAN_SUMMARY, onPlanSummary);
registerLeadState(DC_OF_PLAN_OTP, onPlanOtp);
registerLeadState(DC_OF_PLAN_DP, onPlanDp);

// Pushed buttons (notify.ts): enter the plan / later / recharge.
registerLeadAction("ofp_plan", async (session, _event, dealer, leadId) => {
  const { getPlanByLead } = await import("@/lib/other-finance/files");
  const plan = await getPlanByLead(leadId);
  if (!plan) {
    await reply(session, "That file is no longer open.");
    return;
  }
  await startPlanEntry(session, dealer, plan.id);
});
registerLeadAction("ofp_later", async (session, _event, dealer) => {
  await reply(session, "Okay — open it any time from *menu → Other Finance → Instalment files*.");
  const { showDealerMenu } = await import("./orchestrator");
  await showDealerMenu(session, dealer);
});
registerLeadAction("ofp_rchg", async (session, _event, dealer) => {
  if (isSalesperson(dealer)) return await denySalesperson(session, dealer);
  await setSession(session.id, { current_state: DC_OF_RCHG_AMT });
  await replyList(session, "💳 *Recharge the wallet*\n\nHow much would you like to add?", "Amount", RECHARGE_ROWS);
});
