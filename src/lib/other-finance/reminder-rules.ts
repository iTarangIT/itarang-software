/**
 * Other Finance — customer reminder rules (doc §11, Phase 3). PURE.
 *
 * Reuses the EMI message KINDS (src/lib/emi-messages/rules.ts): due_3d,
 * due_today, overdue_1, overdue_3, overdue_7, received. The dealer's name stands
 * where the lender's does. Off by default per dealer (customer_reminders).
 */
import type { EmiMessageKind } from "@/lib/emi-messages/rules";

export type ReminderKind = EmiMessageKind;

/**
 * Days from the due date → the kind that fires on that day (null = nothing today).
 * Daily plans have an instalment every day, so the 3-days-before and 1/3-day overdue
 * messages would pile up on top of each other — they get only "due today" and the
 * 7-day overdue notice.
 */
export function kindForOffset(daysFromDue: number, frequency?: string | null): Exclude<ReminderKind, "received"> | null {
  if (frequency === "daily") {
    if (daysFromDue === 0) return "due_today";
    if (daysFromDue === 7) return "overdue_7";
    return null;
  }
  switch (daysFromDue) {
    case -3: return "due_3d";
    case 0: return "due_today";
    case 1: return "overdue_1";
    case 3: return "overdue_3";
    case 7: return "overdue_7";
    default: return null;
  }
}

/** today − due, in whole days (negative = before the due date). */
export function daysFromDue(dueIso: string, todayIso: string): number {
  return Math.round((Date.parse(todayIso + "T00:00:00Z") - Date.parse(dueIso + "T00:00:00Z")) / 86_400_000);
}

/** One message per (instalment, kind, channel) ever; "received" once per payment. */
export function dedupeKey(parts: { installmentId?: string | null; paymentId?: string | null; planId: string; kind: ReminderKind | string; channel: "sms" | "whatsapp" }): string {
  const anchor = parts.paymentId ? `pay:${parts.paymentId}` : parts.installmentId ? `inst:${parts.installmentId}` : `plan:${parts.planId}`;
  return `${anchor}|${parts.kind}|${parts.channel}`.slice(0, 160);
}

export interface ReminderValues {
  name: string;
  amount: string;
  due_date: string;
  lender: string;
  next_due_date: string;
  days_overdue: string;
  total_due: string;
  pending_emis: string;
  paid_date: string;
}

export const inrPlain = (v: number) => Math.round(v).toLocaleString("en-IN");

/** English fallback texts (the EMI module's approved Hindi text is used when set). */
export const FALLBACK_TEXT: Record<ReminderKind, string> = {
  due_3d: "Hello {name}, your EMI of ₹{amount} to {lender} is due on {due_date}. Please pay on time.",
  due_today: "Hello {name}, your EMI of ₹{amount} to {lender} is due today ({due_date}). Please pay today.",
  overdue_1: "Hello {name}, your EMI of ₹{amount} to {lender} (due {due_date}) is unpaid. Please pay soon.",
  overdue_3: "Hello {name}, your EMI of ₹{amount} to {lender} is {days_overdue} days overdue (due {due_date}). Please pay now.",
  overdue_7: "Hello {name}, your EMI of ₹{amount} to {lender} is {days_overdue} days overdue. Please pay today to keep your battery on.",
  received: "Hello {name}, {lender} received your EMI of ₹{amount} on {paid_date}. Thank you! Next EMI due {next_due_date}.",
};

export function fillReminder(text: string, v: ReminderValues): string {
  return text.replace(/\{(\w+)\}/g, (_m, k: string) => (k in v ? v[k as keyof ReminderValues] : ""));
}
