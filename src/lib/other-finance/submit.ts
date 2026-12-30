/**
 * Other/Self Finance — KYC Submit for files sent in on WhatsApp (E-409).
 *
 * The web Submit button (api/kyc/[leadId]/submit-verification) checks the
 * wallet, freezes the dealer's plan, takes the one-time fee and starts the
 * checks. WhatsApp has no such button, so before this a one-time-fee file
 * waited for ever and the checks never started. Same steps, same order here;
 * a short wallet parks the file in `waiting_wallet` and the recharge resumes it.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { leads, otherFinancePlans } from "@/lib/db/schema";
import { getPlan, getPlanByLead, type PlanRow } from "./files";
import { kycSubmitWalletGate } from "./kyc-submit-gate";
import { notifyWalletShort } from "./notify";
import { FullFileChargeError, freezeModeAndChargeAtSubmit, isSubmitted } from "./verification-charge";

export type ChatSubmitResult = "started" | "waiting_wallet" | "no_file";

/** Submit a chat file: wallet → plan frozen + fee → checks (in the background). */
export async function submitFromChat(leadId: string, by: string | null): Promise<ChatSubmitResult> {
  const plan = await getPlanByLead(leadId);
  if (!plan) return "no_file";
  const [lead] = await db
    .select({ id: leads.id, dealer_id: leads.dealer_id, payment_method: leads.payment_method })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);
  if (!lead) return "no_file";

  const gate = await kycSubmitWalletGate(lead);
  if (gate.applies && !gate.ok) return await waitForRecharge(plan, gate.balance, gate.charge);
  try {
    await freezeModeAndChargeAtSubmit(leadId, by);
  } catch (err) {
    if (!(err instanceof FullFileChargeError)) throw err;
    return await waitForRecharge(plan, gate.balance, gate.charge);
  }
  if (plan.status === "waiting_wallet") {
    await db.update(otherFinancePlans).set({ status: "checks_pending", updated_at: new Date() }).where(eq(otherFinancePlans.id, plan.id));
  }

  let callbackBase: string | null = null;
  try {
    const { publicOrigin } = await import("@/lib/public-origin");
    callbackBase = publicOrigin();
  } catch {
    callbackBase = null; // the Aadhaar link is skipped and said so on the KYC history
  }
  const { runAutoVerification } = await import("./auto-verify");
  void runAutoVerification(leadId, { callbackBase }).catch((err) => console.error(`[other-finance] chat submit checks for ${leadId} failed:`, err));
  return "started";
}

async function waitForRecharge(plan: PlanRow, balance: number, needed: number): Promise<ChatSubmitResult> {
  if (plan.status !== "waiting_wallet") {
    await db.update(otherFinancePlans).set({ status: "waiting_wallet", updated_at: new Date() }).where(eq(otherFinancePlans.id, plan.id));
    void notifyWalletShort(plan, balance, needed);
    const { logFileStep } = await import("./tracking");
    await logFileStep(plan.lead_id, `Waiting for the dealer's wallet recharge — balance ₹${balance}, needed ₹${needed}`);
  }
  return "waiting_wallet";
}

/** After a recharge. Null = nothing to resume here (a web file, or already submitted). */
export async function resumeSubmit(planId: string): Promise<ChatSubmitResult | null> {
  const plan = await getPlan(planId);
  if (!plan || plan.channel !== "whatsapp" || plan.status !== "waiting_wallet" || isSubmitted(plan)) return null;
  return await submitFromChat(plan.lead_id, null);
}
