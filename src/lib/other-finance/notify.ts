/**
 * Other Finance — who hears what (doc §11, Phase 1 rows). Every send is
 * best-effort: the state change is already committed and must never be undone
 * by a bell, email or WhatsApp failure.
 *
 *   bell + email  → emit() (dealer logins of the file, Admin / Sales Head)
 *   WhatsApp      → pushToLeadDealer() — the DEALER's chat only, never the customer.
 *                   Which messages and which template: the Sales Head, per
 *                   dealer (E-409, wa-config.ts). The bell is always sent.
 */
import { desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { leads, otherFinancePlans as otherFinancePlansRef } from "@/lib/db/schema";
import { rupees } from "./rules";
import type { NudgeSpec } from "@/lib/whatsapp/outbound";
import { resolveTemplate } from "@/lib/whatsapp/templates";
import { waEventOn, waTemplateFor, type OfWaEvent } from "./wa-config";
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
      stage: "Other/Self Finance",
      to,
      email: input.email,
      data: { feature: "other_finance", ...(input.data ?? {}) },
    });
  } catch (err) {
    console.warn("[other-finance/notify] bell failed:", err instanceof Error ? err.message : err);
  }
}

async function dealerWhatsApp(
  event: OfWaEvent,
  plan: Pick<PlanLike, "lead_id" | "dealer_code">,
  body: string,
  what: string,
  opts: { buttons?: Array<{ id: string; title: string }>; /** Parameters of the event's own template. */ params?: string[] } = {},
) {
  try {
    const { getDealerConfig } = await import("./settings");
    const cfg = await getDealerConfig(plan.dealer_code);
    if (!waEventOn(cfg, event)) return;
    const { pushToLeadDealer } = await import("@/lib/whatsapp/lead-push");
    const { customer, ref } = await leadBits(plan.lead_id);
    const template = opts.params ? waTemplateFor(cfg, event, (k) => !!resolveTemplate(k)) : "lead_action";
    const nudge: NudgeSpec = { template, params: template === "lead_action" ? [customer, ref, what] : opts.params! };
    await pushToLeadDealer(plan.lead_id, { prompt: { kind: "text", body, buttons: opts.buttons }, nudge });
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
    title: `Other/Self Finance file ${plan.file_no} submitted`,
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

/** The customer's Aadhaar / PAN link went out: the dealer has it on the file, to share again or replace. */
export async function notifyVerificationLink(plan: PlanLike, docs: string, sent: { sms: boolean; whatsapp: boolean }) {
  const { customer } = await leadBits(plan.lead_id);
  const how = [sent.sms ? "SMS" : null, sent.whatsapp ? "WhatsApp" : null].filter(Boolean).join(" and ");
  await bell({
    type: "other_finance.verify_link",
    title: `${docs} link ${how ? "sent" : "ready"} · ${customer}`,
    message: how
      ? `${customer} got the ${docs} link by ${how}. Open the file to share it again or send a new one.`
      : `The ${docs} link for ${customer} could not be sent automatically. Open the file and share it on WhatsApp.`,
    leadId: plan.lead_id,
    dealerHref: dealerHref(plan.id),
    email: false,
  });
}

/** What the customer's DigiLocker gave: to the dealer, the Sales Head and the CEO. */
export async function notifyVerificationResult(plan: PlanLike, results: Array<{ doc: "Aadhaar" | "PAN"; verified: boolean }>) {
  if (!results.length) return;
  const { customer } = await leadBits(plan.lead_id);
  await bell({
    type: "other_finance.verify_result",
    title: `${results.map((r) => `${r.doc} ${r.verified ? "verified" : "not verified"}`).join(", ")} · ${customer}`,
    message: results.every((r) => r.verified) ? `${customer} finished DigiLocker. The details are on file ${plan.file_no}.` : `${customer}'s DigiLocker answer needs a look. The reason is on file ${plan.file_no}.`,
    leadId: plan.lead_id,
    dealerHref: dealerHref(plan.id),
    admins: true,
    adminHref: adminHref(plan.lead_id),
    email: false,
  });
}

/** Wallet too low for the processing charge — the file waits (doc §10 b). */
export async function notifyWalletShort(plan: PlanLike, balance: number, needed: number) {
  const { customer } = await leadBits(plan.lead_id);
  await bell({
    type: "other_finance.wallet_short",
    title: "Recharge needed — file waiting",
    message: `Your wallet balance is ${rupees(balance)}; ${customer}'s file needs ${rupees(needed)}. Recharge and the file moves on by itself.`,
    leadId: plan.lead_id,
    dealerHref: "/dealer-portal/other-finance/wallet",
    email: true,
  });
  await dealerWhatsApp(
    "wallet_short",
    plan,
    `⚠️ Your wallet balance is *${rupees(balance)}* — ${customer}'s file needs *${rupees(needed)}*.\n\nThe file moves on as soon as you recharge.`,
    "wallet recharge",
    {
      buttons: [
        { id: leadActionId("ofp_rchg", plan.lead_id), title: "Recharge" },
        { id: leadActionId("ofp_later", plan.lead_id), title: "Later" },
      ],
      params: [rupees(balance), rupees(needed)],
    },
  );
}

/** Recharge landed (web Checkout, WhatsApp link or Admin credit). */
export async function notifyRechargeReceived(dealerCode: string, amount: number, balance: number, leadId?: string | null) {
  try {
    const { emit } = await import("@/lib/notifications/emit");
    await emit({
      type: "other_finance.recharge",
      title: `Recharge received · ${rupees(amount)}`,
      message: `Your wallet balance is now ${rupees(balance)}.`,
      leadId,
      stage: "Other/Self Finance",
      // By dealer, not by file: most recharges are not for one file.
      to: [{ audience: { kind: "dealer", dealerId: dealerCode }, as: { party: "dealer", label: "Dealer" }, href: "/dealer-portal/other-finance/wallet" }],
      email: false, // the receipt (E-414) is the email
      data: { feature: "other_finance", dealer_code: dealerCode },
    });
  } catch (err) {
    console.warn("[other-finance/notify] recharge bell failed:", err instanceof Error ? err.message : err);
  }
}

/** Balance covers fewer than N files (Settings → low_balance_files). */
export async function notifyLowBalance(plan: PlanLike, balance: number, filesLeft: number, perFile: number) {
  await bell({
    type: "other_finance.low_balance",
    title: "Wallet running low",
    message: `Balance ${rupees(balance)} covers ${filesLeft} more file${filesLeft === 1 ? "" : "s"}. Recharge to keep new files moving.`,
    leadId: plan.lead_id,
    dealerHref: "/dealer-portal/other-finance/wallet",
  });
  await dealerWhatsApp("low_balance", plan, `⚠️ *Wallet running low* — ${rupees(balance)} covers ${filesLeft} more file${filesLeft === 1 ? "" : "s"}. Recharge to keep new files moving.`, "wallet recharge", {
    buttons: [{ id: leadActionId("ofp_rchg", plan.lead_id), title: "Recharge" }],
    params: [rupees(balance), rupees(perFile)],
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
      // 9 Dec 2026: no approval step — this is the results reaching the dealer.
      title: `Results ready · ${customer}`,
      message: `${customer}'s verification results are ready.${score} See the checks on the file and enter the plan — battery, price, down payment, tenure and interest.`,
      wa: `✅ *${customer}* — verification results are ready.${score}\n\nSee the checks on the file and enter the plan when you are ready.`,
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
  const result =
    decision === "rejected" ? "not approved"
    : decision === "approved_with_condition" ? `approved with a condition${detail.score != null ? `, credit score ${detail.score}` : ""}`
    : detail.score != null ? `credit score ${detail.score}`
    : "checks done";
  await dealerWhatsApp(decision === "ask_document" ? "document_request" : "results", plan, copy.wa, copy.what, {
    buttons: copy.buttons,
    params: decision === "ask_document" ? undefined : [customer, result],
  });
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
      title: "Other/Self Finance · today's collections",
      message: lines.join(" · "),
      leadId: anchor,
      dealerHref: "/dealer-portal/other-finance/collections",
      email: true,
      data: { dealer_code: dealerCode, due_today: digest.due_today.length, overdue: digest.overdue.length },
    });
    await dealerWhatsApp("collections", { lead_id: anchor, dealer_code: dealerCode }, `📅 *Other/Self Finance — today*\n\n${lines.join("\n")}\n\n${names.join("\n")}\n\nTap *Record EMI* when a customer pays.`, "collections due today", {
      params: [
        digest.due_today.length ? `${digest.due_today.length} EMI${digest.due_today.length === 1 ? "" : "s"}, ${rupees(dueAmt)}` : "none",
        digest.overdue.length ? `${digest.overdue.length} EMI${digest.overdue.length === 1 ? "" : "s"}, ${rupees(odAmt)}` : "none",
      ],
    });
  }
}

// ── E-405 Phase 2 / 3 ────────────────────────────────────────────────────────

type DeviceReqLike = { id: string; type: string; status: string; reason: string; expires_at: Date; battery_serial: string | null; decision_reason?: string | null; failed_reason?: string | null };
const REASON_WORDS: Record<string, string> = { emis_overdue: "EMIs overdue", unreachable: "customer unreachable", moved_out_of_city: "battery moved out of city", payment_received: "payment received", other: "other" };
const deviceQueueHref = "/admin/other-finance/device-requests";
const fmtD = (d: Date | string) => new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

/** Dealer raised a switch-off / switch-on request → Sales Head queue (bell · email · act-links); dealer bell. */
export async function notifyDeviceRequestRaised(
  req: DeviceReqLike,
  plan: PlanLike,
  ctx: { customer: string; dealer: string; evidence: { overdue_days: number; outstanding: number; oldest_due: { due_date: string; remaining: number } | null } },
) {
  const what = req.type === "off" ? "Switch-off" : "Switch-on";
  const ev = req.type === "off" ? `EMI overdue ${ctx.evidence.overdue_days} d · outstanding ${rupees(ctx.evidence.outstanding)}` : "payment recorded";
  try {
    const { emit, toLeadDealer, toAdmins } = await import("@/lib/notifications/emit");
    await emit({
      type: "other_finance.device_request",
      title: `${what} request · ${ctx.customer} · ${req.battery_serial ?? plan.file_no}`,
      message: `${ctx.dealer} asks to switch ${req.type} battery ${req.battery_serial ?? ""} (${REASON_WORDS[req.reason] ?? req.reason}; ${ev}). Expires ${fmtD(req.expires_at)}.`,
      leadId: plan.lead_id,
      stage: "Other/Self Finance",
      email: true,
      to: [
        toLeadDealer(plan.lead_id, { href: "/dealer-portal/other-finance/device-requests", title: `${what} request sent to the Sales Head`, message: `We will message you the result. It expires in 24 h if not actioned.`, email: false }),
        toAdmins({
          href: deviceQueueHref,
          actions: [
            { label: "Approve + notify", endpoint: `/api/admin/other-finance/device-requests/${req.id}/decision`, method: "POST", body: { approve: true }, confirm: `Send the customer notice and the ${req.type} command for ${req.battery_serial ?? plan.file_no}?`, variant: "primary", successLabel: "Approved" },
            { label: "Open queue", endpoint: deviceQueueHref, opensHref: true, variant: "neutral" },
          ],
        }),
      ],
      data: { feature: "other_finance", request_id: req.id, type: req.type },
    });
  } catch (err) {
    console.warn("[other-finance/notify] device request bell failed:", err instanceof Error ? err.message : err);
  }
}

/** Sales Head decided (and, if approved, the notice + command went). Dealer: bell + WhatsApp per step. */
export async function notifyDeviceRequestDecided(req: DeviceReqLike, plan: PlanLike, o: { approved: boolean; byName: string | null; adapterMessage?: string }) {
  const { customer } = await leadBits(plan.lead_id);
  const who = o.byName ? ` by ${o.byName}` : " by the Sales Head";
  const serial = req.battery_serial ?? plan.file_no;
  if (!o.approved) {
    await bell({ type: "other_finance.device_decided", title: `Switch-${req.type} request rejected`, message: `${customer} · ${serial}: ${req.decision_reason ?? "no reason given"}.`, leadId: plan.lead_id, dealerHref: "/dealer-portal/other-finance/device-requests", email: true, data: { request_id: req.id } });
    await dealerWhatsApp("device_requests", plan, `❌ *Switch-${req.type} request rejected*${who} — ${customer} · ${serial}.\nReason: ${req.decision_reason ?? "—"}`, "device request");
    return;
  }
  const step =
    req.status === "acked" ? (req.type === "off" ? "Battery switched off. Customer informed." : "Battery switched on. Customer informed.")
    : req.status === "command_sent" ? "Customer notified · command sent · awaiting device confirmation."
    : req.status === "failed" ? `Customer notified · command failed: ${req.failed_reason ?? o.adapterMessage ?? "unknown"}`
    : "Customer notified.";
  await bell({ type: "other_finance.device_decided", title: `Switch-${req.type} approved${who}`, message: `${customer} · ${serial} — ${step}`, leadId: plan.lead_id, dealerHref: "/dealer-portal/other-finance/device-requests", email: true, admins: true, adminHref: deviceQueueHref, data: { request_id: req.id, status: req.status } });
  const buttons = req.type === "off" && req.status !== "failed"
    ? [{ id: leadActionId("ofp_emi", plan.lead_id), title: "Record EMI" }, { id: leadActionId("ofp_devon", plan.lead_id), title: "Request switch-on" }]
    : undefined;
  await dealerWhatsApp("device_requests", plan, `🔌 *Switch-${req.type} approved*${who} — ${customer} · ${serial}.\n${step}${req.type === "off" && req.status !== "failed" ? "\n\nWhen the customer pays, tap *Record EMI*, then *Request switch-on*." : ""}`, "device request", { buttons });
}

/** Device ACK / failure after the command (adapter callback or Admin mark). */
export async function notifyDeviceRequestProgress(req: DeviceReqLike, plan: PlanLike, outcome: "acked" | "failed") {
  const { customer } = await leadBits(plan.lead_id);
  const serial = req.battery_serial ?? plan.file_no;
  const msg = outcome === "acked" ? `Battery ${serial} switched ${req.type} (device confirmed). Customer informed.` : `Battery ${serial} switch-${req.type} FAILED: ${req.failed_reason ?? "device error"}.`;
  await bell({ type: "other_finance.device_ack", title: outcome === "acked" ? `Battery switched ${req.type}` : `Switch-${req.type} failed`, message: `${customer} · ${msg}`, leadId: plan.lead_id, dealerHref: "/dealer-portal/other-finance/device-requests", admins: true, adminHref: deviceQueueHref, email: outcome === "failed", data: { request_id: req.id } });
  await dealerWhatsApp("device_requests", plan, `${outcome === "acked" ? "✅" : "⚠️"} *${customer}* — ${msg}`, "device request");
}

export async function notifyDeviceRequestExpired(req: DeviceReqLike, plan: PlanLike) {
  const { customer } = await leadBits(plan.lead_id);
  await bell({ type: "other_finance.device_expired", title: `Switch-${req.type} request expired`, message: `${customer} · ${req.battery_serial ?? plan.file_no}: nobody actioned it in time. Raise it again if still needed.`, leadId: plan.lead_id, dealerHref: "/dealer-portal/other-finance/device-requests", admins: true, adminHref: deviceQueueHref, data: { request_id: req.id } });
  await dealerWhatsApp("device_requests", plan, `⌛ *Switch-${req.type} request expired* — ${customer}. Nobody actioned it within 24 h; raise it again if still needed.`, "device request");
}

/** Access period ends in ≤ 30 days (doc §11). */
export async function notifyAccessEnding(plan: PlanLike & { access_until: Date | null }, access: { days_left: number | null; until: Date | null }) {
  const { customer } = await leadBits(plan.lead_id);
  const when = access.until ? fmtD(access.until) : "soon";
  await bell({ type: "other_finance.access_ending", title: `Access ends ${when} · ${plan.file_no}`, message: `${customer}'s file loses battery monitoring and device requests on ${when}. Renew from the file page to keep them.`, leadId: plan.lead_id, dealerHref: dealerHref(plan.id), email: true, data: { days_left: access.days_left } });
  await dealerWhatsApp("access_period", plan, `⏳ *Access ends ${when}* — ${customer} (${plan.file_no}). Battery monitoring and switch-off requests stop then; EMI recording continues. Renew from the file page to keep them.`, "access period");
}

export async function notifyAccessEnded(plan: PlanLike) {
  const { customer } = await leadBits(plan.lead_id);
  await bell({ type: "other_finance.access_ended", title: `Access period ended · ${plan.file_no}`, message: `${customer}'s file is read-only for battery features. EMI recording continues. Renew to restore monitoring.`, leadId: plan.lead_id, dealerHref: dealerHref(plan.id), email: true, admins: true, adminHref: "/admin/other-finance/emi-book" });
  await dealerWhatsApp("access_period", plan, `🔒 *Access period ended* — ${customer} (${plan.file_no}). Battery view and switch-off requests are off; EMI recording continues. Renew from the file page.`, "access period");
}

export async function notifyAccessRenewed(plan: PlanLike, p: { until: Date; charged: number }) {
  const { customer } = await leadBits(plan.lead_id);
  await bell({ type: "other_finance.access_renewed", title: `Access renewed until ${fmtD(p.until)}`, message: `${customer} (${plan.file_no})${p.charged ? ` · ${rupees(p.charged)} taken from the wallet` : " · no charge"}.`, leadId: plan.lead_id, dealerHref: dealerHref(plan.id), admins: true, adminHref: "/admin/other-finance", data: { charged: p.charged } });
}

/** Battery alert for a file (offline > 48 h, out of city, …) — once per alert kind per day. */
export async function notifyBatteryAlert(plan: PlanLike, p: { customer: string; serial: string; alerts: string[]; overdue_days: number }) {
  const list = p.alerts.join(" · ");
  await bell({
    type: "other_finance.battery_alert",
    title: `Battery alert · ${p.customer}`,
    message: `${p.serial}: ${list}${p.overdue_days > 0 ? ` · EMI overdue ${p.overdue_days} d` : ""}`,
    leadId: plan.lead_id,
    dealerHref: "/dealer-portal/other-finance/batteries",
    admins: p.overdue_days > 0,
    adminHref: "/admin/other-finance/emi-book",
    data: { alerts: p.alerts, overdue_days: p.overdue_days },
  });
  await dealerWhatsApp("battery_alert", plan, `🔋 *${p.customer}* · ${p.serial}\n${list}${p.overdue_days > 0 ? `\nEMI overdue ${p.overdue_days} days — you may request a switch-off from Battery Monitoring.` : ""}`, "battery alert", { params: [p.customer, p.serial, p.alerts.join(", ")] });
}

/** Monthly statement generated (Phase 3). Anchored on the dealer's newest file. */
export async function notifyStatementReady(dealerCode: string, month: string, label: string, total: number) {
  const [p] = await db.select({ lead_id: otherFinancePlansRef.lead_id }).from(otherFinancePlansRef).where(eq(otherFinancePlansRef.dealer_code, dealerCode)).orderBy(desc(otherFinancePlansRef.created_at)).limit(1);
  if (!p) return;
  await bell({ type: "other_finance.statement", title: `Statement ready · ${label}`, message: `Your Other/Self Finance wallet statement for ${label} is ready (${rupees(total)} incl. GST).`, leadId: p.lead_id, dealerHref: `/dealer-portal/other-finance/wallet?month=${month}`, email: true, data: { dealer_code: dealerCode, month } });
}

/** Auto-recharge fired (Phase 3). */
export async function notifyAutoRecharge(dealerCode: string, amount: number, ok: boolean) {
  const [p] = await db.select({ lead_id: otherFinancePlansRef.lead_id }).from(otherFinancePlansRef).where(eq(otherFinancePlansRef.dealer_code, dealerCode)).orderBy(desc(otherFinancePlansRef.created_at)).limit(1);
  if (!p) return;
  await bell({
    type: "other_finance.auto_recharge",
    title: ok ? `Auto-recharge of ${rupees(amount)} started` : "Auto-recharge failed",
    message: ok ? "Your wallet fell below its threshold; the mandate debit is on its way and will be credited when the bank confirms." : "The mandate debit was refused. Check the mandate under Wallet › Auto-recharge or recharge by hand.",
    leadId: p.lead_id,
    dealerHref: "/dealer-portal/other-finance/wallet",
    email: true,
    data: { dealer_code: dealerCode, amount },
  });
  await dealerWhatsApp("auto_recharge", { lead_id: p.lead_id, dealer_code: dealerCode }, ok ? `🔁 *Auto-recharge ${rupees(amount)} started* — your wallet fell below its threshold. It is credited when the bank confirms.` : `⚠️ *Auto-recharge failed* — the mandate debit was refused. Recharge by hand from *Other/Self Finance → Wallet*.`, "wallet");
}
