// Changing or removing an onboarding team number (/admin/whatsapp-onboarding).
// Kept apart from operator-identity.ts, which runs on every inbound message.

import { and, count, eq, ne } from "drizzle-orm";

import { db } from "@/lib/db/index";
import {
  dealerOnboardingApplications,
  partnerOperators,
  whatsappOnboardingSessions,
  whatsappOperators,
} from "@/lib/db/schema";
import { hasTrontekWhatsapp } from "@/lib/trontek/tables";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A refusal whose message may be shown as is. withErrorHandler honours `.status`. */
export class OperatorError extends Error {
  constructor(message: string, readonly status = 409) {
    super(message);
  }
}

/** Operator ids that are Trontek salespersons (E-411). Their manager looks after them. */
export async function trontekOperatorIds(): Promise<Set<string>> {
  if (!(await hasTrontekWhatsapp())) return new Set();
  const rows = await db.select({ id: partnerOperators.operator_id }).from(partnerOperators);
  return new Set(rows.map((r) => r.id));
}

/**
 * The number no longer belongs to this operator: retire its menu chat. Without
 * this, the next person given the number would inherit the menu, including a
 * pointer to the previous person's open dealer file. `operator_file` is the one
 * kind an inbound message never lands on, so the number's next message starts a
 * new conversation (with its own application, if they are a dealer). The row
 * stays for its message history.
 */
async function releaseChat(tx: Tx, waPhone: string) {
  await tx
    .update(whatsappOnboardingSessions)
    .set({
      session_kind: "operator_file",
      operator_id: null,
      application_id: null,
      current_state: "GREETING",
      context: {},
      pending_prompt: null,
      pending_prompt_at: null,
      updated_at: new Date(),
    })
    .where(
      and(
        eq(whatsappOnboardingSessions.wa_phone, waPhone),
        eq(whatsappOnboardingSessions.session_kind, "operator_hub"),
      ),
    );
}

async function lockOperator(tx: Tx, operatorId: string) {
  const [op] = await tx
    .select({ waPhone: whatsappOperators.wa_phone, name: whatsappOperators.display_name })
    .from(whatsappOperators)
    .where(eq(whatsappOperators.id, operatorId))
    .for("update");
  if (!op) throw new OperatorError("Operator not found", 404);
  return op;
}

/** Move an operator to another number. Their open dealer files go with them. */
export async function moveOperatorNumber(tx: Tx, operatorId: string, waPhone: string) {
  const op = await lockOperator(tx, operatorId);
  if (op.waPhone === waPhone) return;
  const [taken] = await tx
    .select({ name: whatsappOperators.display_name })
    .from(whatsappOperators)
    .where(and(eq(whatsappOperators.wa_phone, waPhone), ne(whatsappOperators.id, operatorId)))
    .limit(1);
  if (taken) throw new OperatorError(`That number is already in the list, for ${taken.name}.`);
  await releaseChat(tx, op.waPhone);
  // Replies about a file go to the number on its chat (operator_file).
  await tx
    .update(whatsappOnboardingSessions)
    .set({ wa_phone: waPhone, updated_at: new Date() })
    .where(
      and(
        eq(whatsappOnboardingSessions.operator_id, operatorId),
        eq(whatsappOnboardingSessions.session_kind, "operator_file"),
      ),
    );
  await tx
    .update(whatsappOperators)
    .set({ wa_phone: waPhone, updated_at: new Date() })
    .where(eq(whatsappOperators.id, operatorId));
}

/**
 * Remove an operator for good. Refused once they have a dealer file: the file's
 * onboarding_operator_id is the only record of who onboarded that dealer, and
 * the foreign key would blank it.
 */
export async function deleteOperator(operatorId: string): Promise<{ name: string }> {
  return db.transaction((tx) => deleteOperatorIn(tx, operatorId));
}

export async function deleteOperatorIn(tx: Tx, operatorId: string): Promise<{ name: string }> {
  const op = await lockOperator(tx, operatorId);
  const [files] = await tx
    .select({ n: count() })
    .from(dealerOnboardingApplications)
    .where(eq(dealerOnboardingApplications.onboarding_operator_id, operatorId));
  if (files.n > 0) {
    throw new OperatorError(
      `${op.name} has ${files.n} dealer file(s), and deleting would lose who onboarded them. Deactivate this number instead.`,
    );
  }
  await releaseChat(tx, op.waPhone);
  await tx.delete(whatsappOperators).where(eq(whatsappOperators.id, operatorId));
  return { name: op.name };
}
