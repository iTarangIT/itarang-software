/**
 * Other Finance — closing a file (doc §4.4, §4.5, §14).
 *   closeIfPaid     last EMI paid → closed (no charge)
 *   cancelFile      before dispatch: nothing more is taken (processing stays);
 *                   after dispatch inside the refund window: disbursal refunded
 *   convertToCash   the dealer sells for cash instead — same wallet rule
 *   hasFullAccess   read-only after access_until (plan + ledger stay visible)
 */
import { and, eq, ne } from "drizzle-orm";
import { db } from "@/lib/db";
import { leads, otherFinanceInstallments, otherFinancePlans } from "@/lib/db/schema";
import { conflict } from "./errors";
import { requirePlan } from "./files";
import { notifyFileClosed } from "./notify";
import { effectivePrices } from "./settings";
import { postDealerRefund } from "./wallet";
import { refundDue } from "./plan-rules";

export { hasFullAccess, refundDue } from "./plan-rules";

export async function closeIfPaid(planId: string): Promise<boolean> {
  const plan = await requirePlan(planId);
  if (plan.status !== "active") return false;
  const [open] = await db
    .select({ id: otherFinanceInstallments.id })
    .from(otherFinanceInstallments)
    .where(and(eq(otherFinanceInstallments.plan_id, planId), ne(otherFinanceInstallments.status, "paid")))
    .limit(1);
  if (open) return false;
  const now = new Date();
  await db.update(otherFinancePlans).set({ status: "closed", closed_at: now, close_reason: "All EMIs paid", updated_at: now }).where(eq(otherFinancePlans.id, planId));
  void notifyFileClosed({ ...plan, status: "closed" }, "paid", 0);
  return true;
}

export interface CancelArgs {
  reason: string;
  by: string | null;
  byName?: string | null;
  /** "cancelled" (default) or "converted_to_cash". */
  as?: "cancelled" | "converted_to_cash";
}

export async function cancelFile(planId: string, args: CancelArgs) {
  if (!args.reason?.trim()) throw conflict("A reason is needed to cancel");
  const plan = await requirePlan(planId);
  if (["closed", "cancelled"].includes(plan.status)) throw conflict("This file is already closed.");
  const prices = await effectivePrices(plan.dealer_code);
  const refund = refundDue(plan, prices.refund_days_after_dispatch);
  const now = new Date();
  const as = args.as ?? "cancelled";

  await db.transaction(async (tx) => {
    let refundLedgerId: string | null = null;
    if (refund > 0) {
      const line = await postDealerRefund({
        tx,
        dealerCode: plan.dealer_code,
        chargeType: "disbursal",
        amount: refund,
        description: `Refund · ${plan.file_no} · ${as === "converted_to_cash" ? "converted to cash" : "cancelled"} within ${prices.refund_days_after_dispatch} days of dispatch`,
        planId: plan.id,
        leadId: plan.lead_id,
        postedBy: args.by,
        reason: args.reason.trim(),
      });
      refundLedgerId = line.id;
    }
    await tx
      .update(otherFinancePlans)
      .set({
        status: "cancelled",
        closed_at: now,
        close_reason: `${as === "converted_to_cash" ? "Converted to cash" : "Cancelled"}: ${args.reason.trim()}`,
        refund_ledger_id: refundLedgerId,
        updated_at: now,
      })
      .where(eq(otherFinancePlans.id, planId));
    if (as === "converted_to_cash") {
      await tx.update(leads).set({ payment_method: "cash", updated_at: now }).where(eq(leads.id, plan.lead_id));
    }
  });
  try {
    const { recordKycEvent } = await import("@/lib/kyc/kycEventLog");
    await recordKycEvent({
      leadId: plan.lead_id,
      action: `Other Finance · File ${as === "converted_to_cash" ? "converted to cash" : "cancelled"} — ${args.reason.trim()}${refund > 0 ? ` (₹${refund} refunded)` : ""}`,
      actor: { id: args.by, name: args.byName ?? null, role: null },
      detail: { plan_id: plan.id, file_no: plan.file_no, refund },
    });
  } catch {}
  void notifyFileClosed(plan, as, refund);
  return { plan: await requirePlan(planId), refund };
}
