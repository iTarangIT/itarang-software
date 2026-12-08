/**
 * Other Finance — messages to the CUSTOMER (doc §11, optional rows).
 * Needs DLT-approved SMS templates that do not exist yet, so each send runs only
 * when its MSG91 Flow id is configured; otherwise it is logged and skipped.
 *   OTHER_FINANCE_PLAN_SMS_FLOW_ID      plan summary after dispatch
 *   OTHER_FINANCE_REMINDER_SMS_FLOW_ID  EMI reminder (per-dealer switch "Customer reminders")
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { leads } from "@/lib/db/schema";
import { type PlanRow } from "./files";
import { getDealerConfig } from "./settings";

async function customerPhone(leadId: string) {
  const [lead] = await db.select({ phone: leads.phone, mobile: leads.mobile, full_name: leads.full_name, owner_name: leads.owner_name }).from(leads).where(eq(leads.id, leadId)).limit(1);
  return { phone: lead?.phone || lead?.mobile || null, name: (lead?.full_name || lead?.owner_name || "Customer").trim() };
}

export async function sendPlanSummaryToCustomer(plan: PlanRow): Promise<"sent" | "skipped" | "failed"> {
  const flow = process.env.OTHER_FINANCE_PLAN_SMS_FLOW_ID?.trim();
  const { phone, name } = await customerPhone(plan.lead_id);
  const vars = {
    name,
    emi: String(Math.round(Number(plan.emi ?? 0))),
    months: String(plan.tenure_months ?? ""),
    first_due: String(plan.first_due_date ?? ""),
    dealer: plan.dealer_code,
  };
  if (!flow || !phone) {
    console.log("[other-finance] plan summary to customer skipped (no DLT flow / phone):", plan.file_no, vars);
    return "skipped";
  }
  try {
    const { sendMsg91Flow } = await import("@/lib/msg91");
    const r = await sendMsg91Flow({ mobile_number: phone, template_id: flow, variables: vars });
    return r.success ? "sent" : "failed";
  } catch (err) {
    console.warn("[other-finance] plan summary SMS failed:", err instanceof Error ? err.message : err);
    return "failed";
  }
}

export async function sendEmiReminderToCustomer(plan: PlanRow, inst: { seq: number; due_date: string; remaining: number }): Promise<"sent" | "skipped" | "failed"> {
  const cfg = await getDealerConfig(plan.dealer_code);
  const flow = process.env.OTHER_FINANCE_REMINDER_SMS_FLOW_ID?.trim();
  if (!cfg.customer_reminders || !flow) return "skipped";
  const { phone, name } = await customerPhone(plan.lead_id);
  if (!phone) return "skipped";
  try {
    const { sendMsg91Flow } = await import("@/lib/msg91");
    const r = await sendMsg91Flow({ mobile_number: phone, template_id: flow, variables: { name, seq: String(inst.seq), due: inst.due_date, amount: String(Math.round(inst.remaining)) } });
    return r.success ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

// ── E-405 — generic customer notice + log (device notices, reminders) ────────

import { otherFinanceCustomerMessages } from "@/lib/db/schema";

export type CustomerChannelResult = "sent" | "failed" | "skipped";
export interface NoticeChannels { sms: CustomerChannelResult; whatsapp: CustomerChannelResult }

/** Append one row per channel; the unique dedupe key makes a retried send a no-op. */
export async function logCustomerMessage(row: {
  plan: Pick<PlanRow, "id" | "lead_id" | "dealer_code">;
  installmentId?: string | null;
  kind: string;
  channel: "sms" | "whatsapp";
  dedupeKey: string;
  phone: string | null;
  body: string;
  status: CustomerChannelResult;
  error?: string | null;
  providerId?: string | null;
}): Promise<boolean> {
  const inserted = await db
    .insert(otherFinanceCustomerMessages)
    .values({
      plan_id: row.plan.id,
      lead_id: row.plan.lead_id,
      dealer_code: row.plan.dealer_code,
      installment_id: row.installmentId ?? null,
      kind: row.kind,
      channel: row.channel,
      dedupe_key: row.dedupeKey,
      phone: row.phone,
      body: row.body,
      status: row.status,
      error: row.error ?? null,
      provider_id: row.providerId ?? null,
    })
    .onConflictDoNothing({ target: otherFinanceCustomerMessages.dedupe_key })
    .returning({ id: otherFinanceCustomerMessages.id });
  return inserted.length > 0;
}

/** Has this exact (anchor, kind, channel) already gone out? */
export async function alreadySent(dedupeKey: string): Promise<boolean> {
  const [r] = await db.select({ id: otherFinanceCustomerMessages.id }).from(otherFinanceCustomerMessages).where(eq(otherFinanceCustomerMessages.dedupe_key, dedupeKey)).limit(1);
  return !!r;
}

/**
 * Plain-text notice to the CUSTOMER on WhatsApp (their lead chat, template
 * nudge when the window is closed) and SMS (MSG91 Flow when
 * OTHER_FINANCE_NOTICE_SMS_FLOW_ID is set — variables: text, dealer).
 * Best-effort; both channels are logged with their outcome.
 */
export async function sendCustomerNotice(
  plan: PlanRow,
  n: { kind: string; body: string; dedupeKey: string; installmentId?: string | null; channels?: { sms?: boolean; whatsapp?: boolean } },
): Promise<NoticeChannels> {
  const want = { sms: n.channels?.sms ?? true, whatsapp: n.channels?.whatsapp ?? true };
  const { phone, name } = await customerPhone(plan.lead_id);
  const out: NoticeChannels = { sms: "skipped", whatsapp: "skipped" };
  if (want.whatsapp) {
    const key = `${n.dedupeKey}|whatsapp`;
    if (!(await alreadySent(key))) {
      let status: CustomerChannelResult = "skipped";
      let error: string | null = null;
      try {
        const { pushToLeadCustomer } = await import("@/lib/whatsapp/lead-push");
        const r = await pushToLeadCustomer(plan.lead_id, { prompt: { kind: "text", body: n.body }, nudge: { template: "lead_action", params: [name, plan.file_no, "a message about your battery"] } });
        status = r === "none" ? "skipped" : "sent";
        if (r === "none") error = "no WhatsApp chat / phone";
      } catch (err) {
        status = "failed";
        error = err instanceof Error ? err.message : String(err);
      }
      await logCustomerMessage({ plan, installmentId: n.installmentId, kind: n.kind, channel: "whatsapp", dedupeKey: key, phone, body: n.body, status, error });
      out.whatsapp = status;
    }
  }
  if (want.sms) {
    const key = `${n.dedupeKey}|sms`;
    if (!(await alreadySent(key))) {
      const flow = process.env.OTHER_FINANCE_NOTICE_SMS_FLOW_ID?.trim();
      let status: CustomerChannelResult = "skipped";
      let error: string | null = null;
      let providerId: string | null = null;
      if (flow && phone) {
        try {
          const { sendMsg91Flow } = await import("@/lib/msg91");
          const r = await sendMsg91Flow({ mobile_number: phone, template_id: flow, variables: { text: n.body, dealer: plan.dealer_code } });
          status = r.success ? "sent" : r.skipped ? "skipped" : "failed";
          error = r.error ?? null;
          providerId = r.messageId ?? null;
        } catch (err) {
          status = "failed";
          error = err instanceof Error ? err.message : String(err);
        }
      } else error = !phone ? "no phone" : "no DLT flow id (OTHER_FINANCE_NOTICE_SMS_FLOW_ID)";
      await logCustomerMessage({ plan, installmentId: n.installmentId, kind: n.kind, channel: "sms", dedupeKey: key, phone, body: n.body, status, error, providerId });
      out.sms = status;
    }
  }
  return out;
}

export { customerPhone };
