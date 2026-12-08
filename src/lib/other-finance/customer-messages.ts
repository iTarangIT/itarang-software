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
