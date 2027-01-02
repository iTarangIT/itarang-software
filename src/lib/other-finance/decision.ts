/**
 * Other Finance — Admin / Sales Head decision (doc §2 row 6, §9.1).
 *   Approve · Approve with a condition · Ask for a document · Reject (reason)
 * A rejection keeps the processing charge; nothing more is ever taken.
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { otherFinancePlans, otherFinanceVerifications } from "@/lib/db/schema";
import { OfError, conflict } from "./errors";
import { getVerification, requirePlan } from "./files";
import { identityOfLead } from "./identity";
import { identityMissing } from "./identity-rules";
import { notifyDecision } from "./notify";
import { normalizeCondition, type Decision, type PlanCondition } from "./decision-rules";

export * from "./decision-rules";

export interface DecideArgs {
  decision: Decision;
  condition?: PlanCondition | null;
  reason?: string | null;
  requestedDoc?: string | null;
  by: string | null;
  byName?: string | null;
}

export async function decideFile(planId: string, args: DecideArgs) {
  const plan = await requirePlan(planId);
  const v = await getVerification(planId);
  if (!v) throw new OfError("Verification row missing", 500, "no_verification");
  if (!["needs_decision", "report_pending", "document_requested", "checks_pending", "waiting_wallet"].includes(plan.status)) {
    throw conflict(`This file is ${plan.status.replace(/_/g, " ")} — it cannot be decided again.`);
  }
  if (args.decision === "rejected" && !args.reason?.trim()) throw new OfError("A reason is needed to reject", 400, "reason_required");
  if (args.decision === "ask_document" && !args.requestedDoc?.trim()) throw new OfError("Say which document you need", 400, "document_required");
  const condition = args.decision === "approved_with_condition" ? normalizeCondition(args.condition) : null;
  if (args.decision === "approved_with_condition" && !condition) throw new OfError("Add the condition (text or a floor)", 400, "condition_required");

  if (args.decision === "approved" || args.decision === "approved_with_condition") {
    const missing = identityMissing(await identityOfLead(plan.lead_id));
    if (missing) throw conflict(`${missing} is not verified yet, so the plan cannot open. The customer can finish the link, or you can accept the check on the KYC review page.`);
  }

  const now = new Date();
  const nextStatus = args.decision === "rejected" ? "rejected" : args.decision === "ask_document" ? "document_requested" : "approved";

  await db.transaction(async (tx) => {
    // The callback, the dealer's screen and the cron can all bring the last result: only one releases the file.
    const mine = await tx
      .update(otherFinancePlans)
      .set({ status: nextStatus, updated_at: now })
      .where(and(eq(otherFinancePlans.id, planId), eq(otherFinancePlans.status, plan.status)))
      .returning({ id: otherFinancePlans.id });
    if (!mine.length) throw conflict("This file was decided a moment ago. Open it again.");
    await tx
      .update(otherFinanceVerifications)
      .set({
        decision: args.decision,
        condition,
        decision_reason: args.reason?.trim() || null,
        requested_doc: args.decision === "ask_document" ? args.requestedDoc!.trim() : v.requested_doc,
        decided_by: args.by,
        decided_by_name: args.byName ?? null,
        decided_at: now,
        updated_at: now,
      })
      .where(eq(otherFinanceVerifications.plan_id, planId));
    await tx
      .update(otherFinancePlans)
      .set({
        status: nextStatus,
        condition,
        updated_at: now,
        ...(nextStatus === "rejected" ? { closed_at: now, close_reason: `Rejected: ${args.reason?.trim()}` } : {}),
      })
      .where(eq(otherFinancePlans.id, planId));
  });

  try {
    const { recordKycEvent } = await import("@/lib/kyc/kycEventLog");
    const line =
      args.decision === "approved"
        ? "Other/Self Finance · Approved"
        : args.decision === "approved_with_condition"
          ? `Other/Self Finance · Approved with a condition — ${condition?.text}`
          : args.decision === "ask_document"
            ? `Other/Self Finance · Document requested — ${args.requestedDoc}`
            : `Other/Self Finance · Rejected — ${args.reason}`;
    await recordKycEvent({
      leadId: plan.lead_id,
      action: line,
      actor: { id: args.by, name: args.byName ?? (args.by ? null : "System"), role: args.by ? null : "system", type: args.by ? "itarang" : "system" },
      detail: { plan_id: plan.id, file_no: plan.file_no, decision: args.decision },
    });
  } catch (err) {
    console.warn("[other-finance] KYC history line failed:", err instanceof Error ? err.message : err);
  }

  void notifyDecision(plan, args.decision, {
    conditionText: condition?.text ?? null,
    reason: args.reason ?? null,
    requestedDoc: args.requestedDoc ?? null,
    score: v.credit_score ?? null,
  });

  return { plan: await requirePlan(planId), verification: await getVerification(planId) };
}
