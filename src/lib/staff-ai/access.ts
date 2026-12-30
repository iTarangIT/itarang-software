// One WhatsApp number — may this staff number use the AI on the Onboarding number?
//
// Checked on every message. ALL of these, or the chat behaves as before:
//   1. the number is an active onboarding-team number (the caller resolved it);
//   2. its switch is on (whatsapp_operator_ai, E-415; off by default);
//   3. it is not a Trontek salesperson's number;
//   4. it is linked with a CRM code to an active ASM / ISR login (resolveSender).
// Any error answers "off": the AI is the extra, dealer onboarding is not.

import { and, eq, inArray, sql } from "drizzle-orm";

import { assistantConfig } from "@/lib/assistant/config";
import type { AssistantUser } from "@/lib/assistant/types";
import { db } from "@/lib/db";
import { whatsappOperatorAi, whatsappOperators } from "@/lib/db/schema";
import { trontekOperator } from "@/lib/trontek/whatsappTeam";
import { readWaAssistEnv } from "@/lib/wa-assistant/env";
import { resolveSender } from "@/lib/wa-assistant/identity";
import { toE164 } from "@/lib/wa-assistant/parse";

export type StaffAiAccess =
  | { kind: "on"; user: AssistantUser }
  /** Switched on, but this number is not linked to an ASM / ISR login. */
  | { kind: "needs_link" }
  | { kind: "off" };

const OFF: StaffAiAccess = { kind: "off" };

/** Has E-415 been applied? Remembered once true. */
let tablePresent = false;
export async function hasStaffAiTable(): Promise<boolean> {
  if (tablePresent) return true;
  const rows = (await db.execute(
    sql`SELECT to_regclass('public.whatsapp_operator_ai') IS NOT NULL AS ok`,
  )) as unknown as Array<{ ok: boolean }>;
  tablePresent = Boolean(rows[0]?.ok);
  return tablePresent;
}

async function switchedOn(operatorId: string): Promise<boolean> {
  if (!(await hasStaffAiTable())) return false;
  const [row] = await db
    .select({ enabled: whatsappOperatorAi.enabled })
    .from(whatsappOperatorAi)
    .where(eq(whatsappOperatorAi.operator_id, operatorId))
    .limit(1);
  return row?.enabled === true;
}

export async function staffAiAccess(operator: { id: string; waPhone: string }): Promise<StaffAiAccess> {
  try {
    if (!readWaAssistEnv().ok || assistantConfig().disabled) return OFF;
    if (!(await switchedOn(operator.id))) return OFF;
    if (await trontekOperator(operator.id)) return OFF;
    const sender = await resolveSender(toE164(operator.waPhone));
    return sender.kind === "ok" ? { kind: "on", user: sender.user } : { kind: "needs_link" };
  } catch (err) {
    console.error("[staff-ai] access check failed:", err instanceof Error ? err.message : err);
    return OFF;
  }
}

/** The active team number behind a phone ("+91…" or "91…"), when its switch is on. */
export async function switchedOnOperator(waPhone: string): Promise<{ id: string; waPhone: string } | null> {
  if (!(await hasStaffAiTable())) return null;
  const [row] = await db
    .select({ id: whatsappOperators.id, waPhone: whatsappOperators.wa_phone })
    .from(whatsappOperators)
    .innerJoin(whatsappOperatorAi, eq(whatsappOperatorAi.operator_id, whatsappOperators.id))
    .where(
      and(
        eq(whatsappOperators.wa_phone, waPhone.replace(/^\+/, "")),
        eq(whatsappOperators.is_active, true),
        eq(whatsappOperatorAi.enabled, true),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Does this person get the AI on the Onboarding number? Never throws. */
export async function usesOneNumber(waPhone: string): Promise<boolean> {
  try {
    const operator = await switchedOnOperator(waPhone);
    return operator !== null && (await staffAiAccess(operator)).kind === "on";
  } catch (err) {
    console.error("[staff-ai] one-number check failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

/** Is any active team number of this CRM login switched on? (what the Link page shows) */
export async function loginUsesOneNumber(userId: string): Promise<boolean> {
  try {
    if (!(await hasStaffAiTable())) return false;
    const [row] = await db
      .select({ id: whatsappOperators.id })
      .from(whatsappOperators)
      .innerJoin(whatsappOperatorAi, eq(whatsappOperatorAi.operator_id, whatsappOperators.id))
      .where(
        and(
          eq(whatsappOperators.user_id, userId),
          eq(whatsappOperators.is_active, true),
          eq(whatsappOperatorAi.enabled, true),
        ),
      )
      .limit(1);
    return Boolean(row);
  } catch (err) {
    console.error("[staff-ai] login check failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

export async function setStaffAi(operatorId: string, enabled: boolean, by: string): Promise<void> {
  const set = { enabled, updated_by: by, updated_at: new Date() };
  await db
    .insert(whatsappOperatorAi)
    .values({ operator_id: operatorId, ...set })
    .onConflictDoUpdate({ target: whatsappOperatorAi.operator_id, set });
}

/** For the team page: which numbers are switched on, and which are linked. Null until E-415 is applied. */
export async function staffAiStatus(
  operators: Array<{ id: string; waPhone: string }>,
): Promise<Map<string, { enabled: boolean; linkedTo: string | null }> | null> {
  if (!(await hasStaffAiTable())) return null;
  const out = new Map(operators.map((o) => [o.id, { enabled: false, linkedTo: null as string | null }]));
  if (operators.length === 0) return out;
  const on = await db
    .select({ id: whatsappOperatorAi.operator_id })
    .from(whatsappOperatorAi)
    .where(and(inArray(whatsappOperatorAi.operator_id, operators.map((o) => o.id)), eq(whatsappOperatorAi.enabled, true)));
  for (const r of on) out.get(r.id)!.enabled = true;
  const links = (await db.execute(sql`
    SELECT b.wa_phone, u.name FROM assistant_wa_bindings b JOIN users u ON u.id = b.user_id
     WHERE b.status = 'active' AND u.is_active AND u.role IN ('asm', 'inside_sales_rep')
  `)) as unknown as Array<{ wa_phone: string; name: string }>;
  const byPhone = new Map(links.map((l) => [l.wa_phone.replace(/^\+/, ""), l.name]));
  for (const o of operators) out.get(o.id)!.linkedTo = byPhone.get(o.waPhone) ?? null;
  return out;
}
