/**
 * Other Finance — who hears what (doc §11, Phase 1 rows). Every send is
 * best-effort: the state change is already committed and must never be undone
 * by a bell, email or WhatsApp failure.
 *
 *   bell + email  → emit() (dealer logins of the file, Admin / Sales Head)
 *   WhatsApp      → pushToLeadDealer() — the DEALER's chat only, never the customer
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { leads } from "@/lib/db/schema";
import { rupees } from "./rules";
import { leadActionId } from "@/lib/whatsapp/leadActionButton";

type PlanLike = {
  id: string;
  lead_id: string;
  dealer_code: string;
  file_no: string;
};

async function leadBits(leadId: string) {
  const [lead] = await db
    .select({ full_name: leads.full_name, owner_name: leads.owner_name, reference_id: leads.reference_id })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);
  return {
    customer: (lead?.full_name || lead?.owner_name || "the customer").trim(),
    ref: lead?.reference_id || leadId,
  };
}

const dealerHref = (planId: string) => `/dealer-portal/other-finance/${planId}`;
const adminHref = (leadId: string) => `/admin/kyc-review/${leadId}`;

async function bell(input: {
  type: string;
  title: string;
  message: string;
  leadId: string;
  dealerHref?: string | null;
  admins?: boolean;
  adminHref?: string | null;
  email?: boolean;
  data?: Record<string, unknown>;
}) {
  try {
    const { emit, toLeadDealer, toAdmins } = await import("@/lib/notifications/emit");
    const to = [toLeadDealer(input.leadId, { href: input.dealerHref ?? undefined })];
    if (input.admins) to.push(toAdmins({ href: input.adminHref ?? undefined }));
    await emit({
      type: input.type,
      title: input.title,
      message: input.message,
      leadId: input.leadId,
      stage: "Other Finance",
      to,
      email: input.email,
      data: { feature: "other_finance", ...(input.data ?? {}) },
    });
  } catch (err) {
    console.warn("[other-finance/notify] bell failed:", err instanceof Error ? err.message : err);
  }
}

async function dealerWhatsApp(leadId: string, body: string, what: string, buttons?: Array<{ id: string; title: string }>) {
  try {
    const { pushToLeadDealer } = await import("@/lib/whatsapp/lead-push");
    const { customer, ref } = await leadBits(leadId);
    await pushToLeadDealer(leadId, {
      prompt: { kind: "text", body, buttons },
      nudge: { template: "lead_action", params: [customer, ref, what] },
    });
  } catch (err) {
    console.warn("[other-finance/notify] WhatsApp failed:", err instanceof Error ? err.message : err);
  }
}

// ── Events ───────────────────────────────────────────────────────────────────

/** Step 3 → 4: the file is in; Admin / Sales Head see it in the Other Finance tab. */
export async function notifyFileSubmitted(plan: PlanLike, opts: { mode: "auto" | "manual" }) {
  const { customer } = await leadBits(plan.lead_id);
  await bell({
    type: "other_finance.submitted",
    title: `Other Finance file ${plan.file_no} submitted`,
    message:
      opts.mode === "auto"
        ? `${customer}'s file is in. Documents are being checked and the credit report runs automatically.`
        : `${customer}'s file is in. Documents are being checked — the credit report waits for Admin / Sales Head to run it.`,
    leadId: plan.lead_id,
    dealerHref: dealerHref(plan.id),
    admins: true,
    adminHref: adminHref(plan.lead_id),
  });
}

/** Wallet too low for the processing charge — the file waits (doc §10 b). */
export async function notifyWalletShort(plan: PlanLike, balance: number, needed: number) {
  const { customer } = await leadBits(plan.lead_id);
  await bell({
    type: "other_finance.wallet_short",
    title: "Recharge needed — credit report waiting",
    message: `Your wallet balance is ${rupees(balance)}; processing ${customer}'s file needs ${rupees(needed)}. Recharge and the report runs by itself.`,
    leadId: plan.lead_id,
    dealerHref: "/dealer-portal/other-finance/wallet",
    email: true,
  });
  await dealerWhatsApp(
    plan.lead_id,
    `⚠️ Your wallet balance is *${rupees(balance)}* — processing ${customer}'s file needs *${rupees(needed)}*.\n\nThe credit report will run as soon as you recharge.`,
    "wallet recharge",
    [
      { id: leadActionId("ofp_rchg", plan.lead_id), title: "Recharge" },
      { id: leadActionId("ofp_later", plan.lead_id), title: "Later" },
    ],
  );
}

/** Recharge landed (web Checkout, WhatsApp link or Admin credit). */
export async function notifyRechargeReceived(dealerCode: string, amount: number, balance: number, leadId?: string | null) {
  if (!leadId) return; // no file to hang the dealer audience on — the wallet page shows it
  await bell({
    type: "other_finance.recharge",
    title: `Recharge received · ${rupees(amount)}`,
    message: `Your wallet balance is now ${rupees(balance)}.`,
    leadId,
    dealerHref: "/dealer-portal/other-finance/wallet",
    data: { dealer_code: dealerCode },
  });
}

/** Balance covers fewer than N files (Settings → low_balance_files). */
export async function notifyLowBalance(plan: PlanLike, balance: number, filesLeft: number) {
  await bell({
    type: "other_finance.low_balance",
    title: "Wallet running low",
    message: `Balance ${rupees(balance)} covers ${filesLeft} more file${filesLeft === 1 ? "" : "s"}. Recharge to keep new files moving.`,
    leadId: plan.lead_id,
    dealerHref: "/dealer-portal/other-finance/wallet",
  });
}

/** Results ready — Admin / Sales Head must decide (doc §2 row 6). */
export async function notifyNeedsDecision(plan: PlanLike, score: number | null) {
  const { customer } = await leadBits(plan.lead_id);
  await bell({
    type: "other_finance.needs_decision",
    title: `Decide: ${customer} · ${plan.file_no}`,
    message: score == null ? "Checks ran; no score was returned. Please review and decide." : `Credit score ${score}. Documents checked. Approve, add a condition, ask for a document or reject.`,
    leadId: plan.lead_id,
    dealerHref: dealerHref(plan.id),
    admins: true,
    adminHref: adminHref(plan.lead_id),
  });
}

/** Admin's decision → dealer (doc §10 c). */
export async function notifyDecision(
  plan: PlanLike,
  decision: "approved" | "approved_with_condition" | "ask_document" | "rejected",
  detail: { conditionText?: string | null; reason?: string | null; requestedDoc?: string | null; score?: number | null },
) {
  const { customer } = await leadBits(plan.lead_id);
  const score = detail.score != null ? ` Score ${detail.score}.` : "";
  const copy = {
    approved: {
      title: `Approved · ${customer}`,
      message: `${customer}'s file is approved.${score} Enter the plan — battery, price, down payment, tenure and interest.`,
      wa: `✅ *${customer}* — approved.${score}\n\nEnter the plan when you are ready.`,
      what: "enter the instalment plan",
      buttons: [
        { id: leadActionId("ofp_plan", plan.lead_id), title: "Enter plan" },
        { id: leadActionId("ofp_later", plan.lead_id), title: "Later" },
      ],
    },
    approved_with_condition: {
      title: `Approved with a condition · ${customer}`,
      message: `${customer}'s file is approved with a condition: ${detail.conditionText ?? "see file"}.${score} The plan must honour it.`,
      wa: `✅ *${customer}* — approved with a condition:\n_${detail.conditionText ?? "see file"}_${score}\n\nEnter the plan when you are ready.`,
      what: "enter the instalment plan",
      buttons: [
        { id: leadActionId("ofp_plan", plan.lead_id), title: "Enter plan" },
        { id: leadActionId("ofp_later", plan.lead_id), title: "Later" },
      ],
    },
    ask_document: {
      title: `Document needed · ${customer}`,
      message: `Please add ${detail.requestedDoc ?? "the requested document"} for ${customer}. The file is re-checked at no extra charge.`,
      wa: `📄 *${customer}* — please add *${detail.requestedDoc ?? "the requested document"}*.\n\nUpload it on the file and it is re-checked free.`,
      what: `add ${detail.requestedDoc ?? "a document"}`,
      buttons: undefined,
    },
    rejected: {
      title: `Not approved · ${customer}`,
      message: `${customer}'s file was not approved.${detail.reason ? ` Reason: ${detail.reason}.` : ""} The processing charge stays; no disbursal charge is taken.`,
      wa: `❌ *${customer}* — not approved.${detail.reason ? `\n_${detail.reason}_` : ""}\n\nYou can convert the sale to cash or close the file.`,
      what: "file decision",
      buttons: undefined,
    },
  }[decision];
  await bell({
    type: `other_finance.${decision}`,
    title: copy.title,
    message: copy.message,
    leadId: plan.lead_id,
    dealerHref: dealerHref(plan.id),
    email: true,
  });
  await dealerWhatsApp(plan.lead_id, copy.wa, copy.what, copy.buttons);
}

/** Plan confirmed by OTP + battery dispatched (doc §2 rows 11–12). */
export async function notifyPlanActive(plan: PlanLike, p: { emi: number; months: number; firstDue: string; accessUntil: Date; charged: number }) {
  const { customer } = await leadBits(plan.lead_id);
  await bell({
    type: "other_finance.active",
    title: `Plan active · ${customer}`,
    message: `${p.months} EMIs of ${rupees(p.emi)} from ${p.firstDue}. Battery dispatched. Full access until ${p.accessUntil.toISOString().slice(0, 10)}. ${rupees(p.charged)} debited from the wallet.`,
    leadId: plan.lead_id,
    dealerHref: dealerHref(plan.id),
    admins: true,
    adminHref: adminHref(plan.lead_id),
  });
}

export async function notifyPaymentRecorded(plan: PlanLike, p: { amount: number; summary: string; channel: string }) {
  const { customer } = await leadBits(plan.lead_id);
  await bell({
    type: "other_finance.payment",
    title: `EMI recorded · ${customer} · ${rupees(p.amount)}`,
    message: p.summary,
    leadId: plan.lead_id,
    dealerHref: dealerHref(plan.id),
    data: { channel: p.channel },
  });
}

export async function notifyPaymentReversed(plan: PlanLike, p: { amount: number; reason: string }) {
  const { customer } = await leadBits(plan.lead_id);
  await bell({
    type: "other_finance.payment_reversed",
    title: `Payment reversed · ${customer} · ${rupees(p.amount)}`,
    message: `Admin reversed a recorded payment. Reason: ${p.reason}`,
    leadId: plan.lead_id,
    dealerHref: dealerHref(plan.id),
    email: true,
  });
}

export async function notifyFileClosed(plan: PlanLike, reason: "paid" | "cancelled" | "converted_to_cash", refund: number) {
  const { customer } = await leadBits(plan.lead_id);
  const line =
    reason === "paid"
      ? `Every EMI on ${customer}'s file is paid. The file is closed.`
      : reason === "converted_to_cash"
        ? `${customer}'s file was converted to a cash sale.`
        : `${customer}'s file was cancelled.`;
  await bell({
    type: "other_finance.closed",
    title: `File ${reason === "paid" ? "completed" : "closed"} · ${customer}`,
    message: refund > 0 ? `${line} ${rupees(refund)} refunded to your wallet.` : line,
    leadId: plan.lead_id,
    dealerHref: dealerHref(plan.id),
  });
}

/** Daily collections digest to the dealer (cron). The first due row carries the dealer audience. */
export async function notifyDueDigest(
  dealerCode: string,
  digest: { due_today: Array<{ lead_id: string; customer: string; remaining: number; file_no: string }>; overdue: Array<{ lead_id: string; customer: string; remaining: number; overdue_days: number; file_no: string }> },
  wallet: { balance: number; low: boolean; files_left: number },
) {
  const anchor = digest.due_today[0]?.lead_id ?? digest.overdue[0]?.lead_id ?? null;
  const dueAmt = digest.due_today.reduce((s, r) => s + r.remaining, 0);
  const odAmt = digest.overdue.reduce((s, r) => s + r.remaining, 0);
  const lines: string[] = [];
  if (digest.due_today.length) lines.push(`Due today: ${digest.due_today.length} EMI${digest.due_today.length === 1 ? "" : "s"} · ${rupees(dueAmt)}`);
  if (digest.overdue.length) lines.push(`Overdue: ${digest.overdue.length} · ${rupees(odAmt)} (oldest ${Math.max(...digest.overdue.map((r) => r.overdue_days))} days)`);
  if (wallet.low) lines.push(`Wallet ${rupees(wallet.balance)} covers ${wallet.files_left} more file${wallet.files_left === 1 ? "" : "s"} — recharge soon.`);
  if (!lines.length) return;
  const names = [...digest.due_today, ...digest.overdue].slice(0, 5).map((r) => `• ${r.customer} — ${rupees(r.remaining)}${"overdue_days" in r && Number(r.overdue_days) > 0 ? ` (${Number(r.overdue_days)} d late)` : ""}`);
  if (anchor) {
    await bell({
      type: "other_finance.digest",
      title: "Other Finance · today's collections",
      message: lines.join(" · "),
      leadId: anchor,
      dealerHref: "/dealer-portal/other-finance/collections",
      email: true,
      data: { dealer_code: dealerCode, due_today: digest.due_today.length, overdue: digest.overdue.length },
    });
    await dealerWhatsApp(anchor, `📅 *Other Finance — today*\n\n${lines.join("\n")}\n\n${names.join("\n")}\n\nTap *Record EMI* when a customer pays.`, "collections due today");
  }
}
