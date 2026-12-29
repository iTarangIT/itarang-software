/**
 * Other Finance — customer reminders per dealer (doc §11 "Optional per dealer:
 * due in 3 days · today", "Instalment overdue 1 / 3 / 7", "received"; §13 Phase 3
 * "reuse EMI SMS kinds").
 *
 * Off by default (other_finance_dealer_configs.customer_reminders). Texts: the
 * EMI module's APPROVED text for the kind when one exists (its {lender} is the
 * dealer's name), else the English fallback. SMS goes through Exotel under the
 * EMI kind's DLT template id; without one it is logged as skipped.
 *
 * WhatsApp (E-409, the Sales Head's choice per dealer and reminder):
 *   dedicated  the reminder's own approved Meta template (emi_due_3d_hi, …,
 *              named in Settings › EMI messages) — the whole reminder arrives
 *              even when the customer has not written for days.
 *   general    "your attention is needed"; the reminder text follows only when
 *              the customer replies. Also used while the own template has no
 *              approved text yet, and the message log says so.
 * One message per (instalment, kind, channel).
 */
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { dealers, leads, otherFinanceDealerConfigs, otherFinanceInstallments, otherFinancePayments, otherFinancePlans } from "@/lib/db/schema";
import { fmtAmount, fmtDay, mobile10, smsValues, templateParams } from "@/lib/emi-messages/rules";
import { customerPhone, finishCustomerMessage, logCustomerMessage } from "./customer-messages";
import type { PlanRow } from "./files";
import { FALLBACK_TEXT, daysFromDue, dedupeKey, fillReminder, kindForOffset, type ReminderKind, type ReminderValues } from "./reminder-rules";
import { reminderSettingsOf } from "./settings";
import { waEventOn, waTemplateChoice } from "./wa-config";

const istToday = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

async function dealerName(code: string) {
  const [d] = await db.select({ company: dealers.company_name, owner: dealers.owner_name }).from(dealers).where(eq(dealers.dealer_id, code)).limit(1);
  return (d?.company || d?.owner || code).trim();
}

interface Texts {
  text: string;
  dlt: string | null;
  smsText: string | null;
  /** The reminder's own Meta template — only when its text is marked approved. */
  wa: { name: string; lang: string; text: string } | null;
}

async function textsFor(kind: ReminderKind): Promise<Texts> {
  try {
    const { getEmiMessagesSettings } = await import("@/lib/emi-messages/settings");
    const s = await getEmiMessagesSettings();
    const cfg = s.messages[kind];
    return { text: cfg?.text || FALLBACK_TEXT[kind], dlt: cfg?.dltTemplateId?.trim() || null, smsText: cfg?.smsText?.trim() || null, wa: cfg?.text && cfg.waTemplate.trim() ? { name: cfg.waTemplate.trim(), lang: s.waLanguage, text: cfg.text } : null };
  } catch {
    return { text: FALLBACK_TEXT[kind], dlt: null, smsText: null, wa: null };
  }
}

async function deliver(plan: PlanRow, kind: ReminderKind, values: ReminderValues, anchor: { installmentId?: string | null; paymentId?: string | null }, channels: { sms: boolean; whatsapp: boolean }, cfg: { wa_templates?: unknown }) {
  const { phone, name } = await customerPhone(plan.lead_id);
  const v = { ...values, name: values.name || name };
  const t = await textsFor(kind);
  const result = { sms: "skipped" as string, whatsapp: "skipped" as string };
  if (channels.whatsapp) {
    const key = dedupeKey({ ...anchor, planId: plan.id, kind, channel: "whatsapp" });
    const body = fillReminder(t.text, v);
    if (await logCustomerMessage({ plan, installmentId: anchor.installmentId, kind, channel: "whatsapp", dedupeKey: key, phone, body, status: "skipped", error: "sending" })) {
      let status: "sent" | "failed" | "skipped" = "skipped";
      let error: string | null = null;
      let providerId: string | null = null;
      const own = waTemplateChoice(cfg, kind) === "dedicated" ? t.wa : null;
      const to = mobile10(phone);
      try {
        if (own && to) {
          const { getAdapter } = await import("@/lib/whatsapp");
          const r = await getAdapter().sendTemplate(`91${to}`, own.name, own.lang, templateParams(own.text, { ...v }));
          providerId = r.providerMessageId ?? null;
          status = !r.ok ? "failed" : providerId ? "sent" : "skipped";
          error = !r.ok ? (r.error ?? "send failed") : providerId ? null : "not sent (dry run or not the live site)";
        } else {
          const { pushToLeadCustomer } = await import("@/lib/whatsapp/lead-push");
          const r = await pushToLeadCustomer(plan.lead_id, { prompt: { kind: "text", body }, nudge: { template: "lead_action", params: [v.name, plan.file_no, "your EMI"] } });
          status = r === "none" ? "skipped" : "sent";
          if (r === "none") error = "no WhatsApp chat / phone";
          else if (waTemplateChoice(cfg, kind) === "dedicated") error = "general alert used: this reminder has no approved template text (Settings › EMI messages)";
        }
      } catch (err) {
        status = "failed";
        error = err instanceof Error ? err.message : String(err);
      }
      await finishCustomerMessage(key, { status, error, providerId });
      result.whatsapp = status;
    }
  }
  if (channels.sms) {
    const key = dedupeKey({ ...anchor, planId: plan.id, kind, channel: "sms" });
    const body = fillReminder(t.smsText || t.text, smsValues(v as Record<string, string>) as unknown as ReminderValues);
    if (await logCustomerMessage({ plan, installmentId: anchor.installmentId, kind, channel: "sms", dedupeKey: key, phone, body, status: "skipped", error: "sending" })) {
      let status: "sent" | "failed" | "skipped" = "skipped";
      let error: string | null = null;
      let providerId: string | null = null;
      if (!phone) error = "no phone";
      else if (!t.dlt) error = `no DLT template id for ${kind} (Settings › EMI messages)`;
      else {
        try {
          const { sendExotelSms } = await import("@/lib/exotel");
          const r = await sendExotelSms({ mobile_number: phone, body, dlt_template_id: t.dlt });
          status = r.success ? "sent" : r.skipped ? "skipped" : "failed";
          error = r.error ?? null;
          providerId = r.messageId ?? null;
        } catch (err) {
          status = "failed";
          error = err instanceof Error ? err.message : String(err);
        }
      }
      await finishCustomerMessage(key, { status, error, providerId });
      result.sms = status;
    }
  }
  return result;
}

/** Cron (daily, after 09:00 IST): due / overdue reminders for every dealer with the switch on. */
export async function runCustomerReminders(now: Date = new Date(), only?: string | null) {
  const today = istToday(now);
  const cfgs = await db.select().from(otherFinanceDealerConfigs).where(and(eq(otherFinanceDealerConfigs.customer_reminders, true), only ? eq(otherFinanceDealerConfigs.dealer_code, only) : undefined));
  const out: Array<{ dealer: string; considered: number; sent: number; skipped: number }> = [];
  for (const cfg of cfgs) {
    const rs = reminderSettingsOf(cfg);
    const channels = { sms: rs.sms, whatsapp: rs.whatsapp };
    if (!channels.sms && !channels.whatsapp) continue;
    const lender = await dealerName(cfg.dealer_code);
    const plans = await db.select().from(otherFinancePlans).where(and(eq(otherFinancePlans.dealer_code, cfg.dealer_code), eq(otherFinancePlans.status, "active")));
    const row = { dealer: cfg.dealer_code, considered: 0, sent: 0, skipped: 0 };
    for (const plan of plans) {
      if (plan.access_until && new Date(plan.access_until) < now) continue; // read-only after the access period
      const insts = await db.select().from(otherFinanceInstallments).where(eq(otherFinanceInstallments.plan_id, plan.id)).orderBy(otherFinanceInstallments.seq);
      const unpaid = insts.filter((i) => Number(i.amount_paid) < Number(i.amount));
      const planFrequency = (plan.battery_snapshot as { dealer_plan?: { frequency?: string } } | null)?.dealer_plan?.frequency ?? null;
      const totalDue = unpaid.filter((i) => String(i.due_date) <= today).reduce((s, i) => s + Number(i.amount) - Number(i.amount_paid), 0);
      const [leadRow] = await db.select({ full_name: leads.full_name, owner_name: leads.owner_name }).from(leads).where(eq(leads.id, plan.lead_id)).limit(1);
      const name = (leadRow?.full_name || leadRow?.owner_name || "").trim();
      for (const inst of unpaid) {
        const kind = kindForOffset(daysFromDue(String(inst.due_date), today), planFrequency);
        if (!kind || !rs.kinds.includes(kind)) continue;
        row.considered++;
        const next = insts.find((i) => i.seq === inst.seq + 1);
        const remaining = Number(inst.amount) - Number(inst.amount_paid);
        const r = await deliver(
          plan,
          kind,
          {
            name,
            amount: fmtAmount(remaining),
            due_date: fmtDay(String(inst.due_date)),
            lender,
            next_due_date: fmtDay(next ? String(next.due_date) : null),
            days_overdue: String(Math.max(0, daysFromDue(String(inst.due_date), today))),
            total_due: fmtAmount(totalDue),
            pending_emis: String(unpaid.filter((i) => String(i.due_date) <= today).length),
            paid_date: fmtDay(today),
          },
          { installmentId: inst.id },
          channels,
          cfg,
        );
        if (r.sms === "sent" || r.whatsapp === "sent") row.sent++;
        else row.skipped++;
      }
    }
    out.push(row);
  }
  return { today, dealers: out };
}

/** "Received ₹… by <dealer>" right after a payment is recorded (doc §11). Best-effort. */
export async function sendReceivedForPayment(plan: PlanRow, paymentId: string): Promise<void> {
  try {
    const [cfg] = await db.select().from(otherFinanceDealerConfigs).where(eq(otherFinanceDealerConfigs.dealer_code, plan.dealer_code)).limit(1);
    if (!cfg?.customer_reminders) return;
    const rs = reminderSettingsOf(cfg);
    // The EMI receipt (emi-receipts.ts) says all of this on WhatsApp: never both.
    const whatsapp = rs.whatsapp && !waEventOn(cfg, "emi_receipt");
    if (!rs.kinds.includes("received") || (!rs.sms && !whatsapp)) return;
    const [pay] = await db.select().from(otherFinancePayments).where(eq(otherFinancePayments.id, paymentId)).limit(1);
    if (!pay) return;
    const insts = await db.select().from(otherFinanceInstallments).where(eq(otherFinanceInstallments.plan_id, plan.id)).orderBy(otherFinanceInstallments.seq);
    const nextUnpaid = insts.find((i) => Number(i.amount_paid) < Number(i.amount));
    const [leadRow] = await db.select({ full_name: leads.full_name, owner_name: leads.owner_name }).from(leads).where(eq(leads.id, plan.lead_id)).limit(1);
    await deliver(
      plan,
      "received",
      {
        name: (leadRow?.full_name || leadRow?.owner_name || "").trim(),
        amount: fmtAmount(Number(pay.amount)),
        due_date: fmtDay(nextUnpaid ? String(nextUnpaid.due_date) : null),
        lender: await dealerName(plan.dealer_code),
        next_due_date: fmtDay(nextUnpaid ? String(nextUnpaid.due_date) : null),
        days_overdue: "0",
        total_due: fmtAmount(0),
        pending_emis: String(insts.filter((i) => Number(i.amount_paid) < Number(i.amount)).length),
        paid_date: fmtDay(String(pay.paid_on)),
      },
      { paymentId: pay.id },
      { sms: rs.sms, whatsapp },
      cfg,
    );
  } catch (err) {
    console.warn("[other-finance/reminders] received message failed:", err instanceof Error ? err.message : err);
  }
}

/** The file's customer-message history (dealer file page › History). */
export async function customerMessagesFor(planId: string, limit = 50) {
  const { otherFinanceCustomerMessages } = await import("@/lib/db/schema");
  return db.select().from(otherFinanceCustomerMessages).where(eq(otherFinanceCustomerMessages.plan_id, planId)).orderBy(desc(otherFinanceCustomerMessages.created_at)).limit(limit);
}

export { gte, inArray, isNull, sql };
