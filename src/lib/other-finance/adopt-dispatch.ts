/**
 * Other/Self Finance — a battery that went out through the ordinary lead
 * Step 5 (confirmDispatch: sanction → dispatch OTP → disbursed) instead of the
 * file's own plan → OTP → dispatch. Without this the file sat at "With iTarang"
 * for ever: no EMIs, nothing in Collections, nothing in Battery Monitoring.
 *
 * adoptDispatchedSale turns that sale into the file's live plan:
 *   - the file is approved (System) when no human decided it yet;
 *   - plan numbers come from the sanctioned loan + product selection
 *     (ROI solved from the EMI when the sanction carries none);
 *   - the EMI schedule is written, the file goes `active` with the 12-month
 *     access period from the dispatch date;
 *   - the disbursal charge is taken from the wallet when it covers it, else
 *     logged as pending (the sale already happened — it is never undone).
 * The battery is NOT moved again: confirmDispatch already did finalizeSale.
 *
 * Idempotent: the status flip is a compare-and-swap, so concurrent callers
 * (dispatch hook, file open, list pages) write the schedule once.
 */
import { and, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  inventory,
  leads,
  loanSanctions,
  otherFinanceInstallments,
  otherFinancePlans,
  otherFinanceVerifications,
  productSelections,
} from "@/lib/db/schema";
import { isOtherFinance } from "@/lib/leads/payment-method";
import { getPlanByLead, getVerification, requirePlan, type PlanRow } from "./files";
import { notifyPlanActive } from "./notify";
import { accessUntil, buildSchedule, defaultFirstDue, solveRatePct } from "./schedule";
import { effectivePrices } from "./settings";
import { InsufficientFundsError, postDealerCharge } from "./wallet";

/** Lead states that mean the battery has left the dealer. */
export const DISPATCHED_LEAD_STATES = ["dispatched", "sold", "delivered", "disbursed"] as const;
const FINAL_PLAN_STATES = ["active", "closed", "cancelled"];
const ADOPT_MAX_MONTHS = 120;

export interface AdoptResult {
  adopted: boolean;
  reason?: string;
  plan?: PlanRow;
}

const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

async function logEvent(leadId: string, action: string, detail: Record<string, unknown>) {
  try {
    const { recordKycEvent } = await import("@/lib/kyc/kycEventLog");
    await recordKycEvent({ leadId, action, actor: { id: null, name: "System", role: "system", type: "system" }, detail });
  } catch {
    /* timeline is best-effort */
  }
}

export async function adoptDispatchedSale(leadId: string): Promise<AdoptResult> {
  const plan = await getPlanByLead(leadId);
  if (!plan) return { adopted: false, reason: "no_file" };
  if (FINAL_PLAN_STATES.includes(plan.status)) return { adopted: false, reason: `file_${plan.status}`, plan };
  if (plan.status === "rejected") return { adopted: false, reason: "file_rejected", plan };

  const [lead] = await db
    .select({ kyc_status: leads.kyc_status, payment_method: leads.payment_method, updated_at: leads.updated_at })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);
  if (!lead || !(DISPATCHED_LEAD_STATES as readonly string[]).includes(String(lead.kyc_status ?? "").toLowerCase())) {
    return { adopted: false, reason: "not_dispatched", plan };
  }

  const [[selection], [loan]] = await Promise.all([
    db.select().from(productSelections).where(eq(productSelections.lead_id, leadId)).orderBy(desc(productSelections.created_at)).limit(1),
    db.select().from(loanSanctions).where(eq(loanSanctions.lead_id, leadId)).orderBy(desc(loanSanctions.created_at)).limit(1),
  ]);
  const serial = selection?.battery_serial?.trim() || plan.battery_serial || null;
  const [inv] = serial
    ? await db
        .select({ id: inventory.id, model_type: inventory.model_type, inventory_amount: inventory.inventory_amount })
        .from(inventory)
        .where(eq(inventory.serial_number, serial))
        .limit(1)
    : [];

  const price = num(selection?.final_price) ?? (num(loan?.loan_amount) != null ? (num(loan?.loan_amount) ?? 0) + (num(loan?.down_payment) ?? 0) : null);
  const loanAmt = num(loan?.loan_amount) ?? (price != null ? price - (num(loan?.down_payment) ?? 0) : null);
  const down = num(loan?.down_payment) ?? (price != null && loanAmt != null ? Math.max(0, price - loanAmt) : 0);
  const months = loan?.tenure_months ?? null;
  const rate = num(loan?.roi) ?? (loanAmt && months ? solveRatePct(loanAmt, num(loan?.emi) ?? 0, months) : null) ?? 0;
  const dispatchedAt = loan?.disbursed_at ?? lead.updated_at ?? new Date();
  const now = new Date();
  const decidedAlready = !!(await getVerification(plan.id))?.decision;

  const approveSet = {
    decision: "approved",
    decision_reason: "Battery dispatched from the lead's Step 5 — file approved automatically",
    decided_by: null,
    decided_by_name: "System",
    decided_at: now,
    updated_at: now,
  };
  const batterySet = {
    battery_serial: serial,
    battery_model: inv?.model_type ?? plan.battery_model ?? null,
    inventory_item_id: inv?.id ?? plan.inventory_item_id ?? null,
    battery_snapshot: serial ? { serial_number: serial, model_type: inv?.model_type ?? null, source: "lead_step5_dispatch" } : plan.battery_snapshot,
  };

  // The loan already exists, so any real tenure is taken as-is (the 3–24 limit is for plans the dealer enters).
  const usable = loanAmt != null && loanAmt > 0 && months != null && months >= 1 && months <= ADOPT_MAX_MONTHS;
  if (!usable) {
    // Approve and record the battery; the dealer completes the numbers on the Plan tab.
    await db.transaction(async (tx) => {
      if (!decidedAlready) await tx.update(otherFinanceVerifications).set(approveSet).where(eq(otherFinanceVerifications.plan_id, plan.id));
      await tx.update(otherFinancePlans).set({ status: "approved", ...batterySet, updated_at: now }).where(and(eq(otherFinancePlans.id, plan.id), notInArray(otherFinancePlans.status, FINAL_PLAN_STATES)));
    });
    const reason = !(loanAmt && loanAmt > 0) ? "no loan amount on the sanction" : `tenure ${months ?? "missing"} months`;
    // Log once — the sweep calls this on every list load.
    if (plan.status !== "approved") await logEvent(leadId, `Other/Self Finance · Battery ${serial ?? ""} dispatched from Step 5 — file approved; enter the EMI plan (${reason})`, { plan_id: plan.id, file_no: plan.file_no });
    return { adopted: false, reason: "plan_numbers_missing", plan: await requirePlan(plan.id) };
  }

  const firstDue = defaultFirstDue(dispatchedAt);
  const schedule = buildSchedule({ loan: loanAmt!, ratePct: rate, months: months!, firstDue, maxMonths: ADOPT_MAX_MONTHS });
  const prices = await effectivePrices(plan.dealer_code);
  const until = accessUntil(dispatchedAt, prices.access_months);

  const flipped = await db.transaction(async (tx) => {
    // Compare-and-swap: only one caller turns the file active.
    const rows = await tx
      .update(otherFinancePlans)
      .set({
        status: "active",
        ...batterySet,
        selling_price: price != null ? String(Math.round(price)) : String(Math.round(loanAmt! + down)),
        down_payment: String(Math.round(down)),
        loan_amount: String(Math.round(loanAmt!)),
        interest_pct: String(rate),
        tenure_months: months!,
        emi: String(schedule.emi),
        first_due_date: firstDue,
        plan_entered_at: plan.plan_entered_at ?? now,
        otp_verified_at: plan.otp_verified_at ?? dispatchedAt,
        disbursed_at: dispatchedAt,
        access_until: until,
        updated_at: now,
      })
      .where(and(eq(otherFinancePlans.id, plan.id), notInArray(otherFinancePlans.status, [...FINAL_PLAN_STATES, "rejected"])))
      .returning({ id: otherFinancePlans.id });
    if (rows.length === 0) return false;
    if (!decidedAlready) await tx.update(otherFinanceVerifications).set(approveSet).where(eq(otherFinanceVerifications.plan_id, plan.id));
    const [{ c }] = await tx.select({ c: sql<number>`count(*)::int` }).from(otherFinanceInstallments).where(eq(otherFinanceInstallments.plan_id, plan.id));
    if (Number(c) === 0) {
      await tx.insert(otherFinanceInstallments).values(
        schedule.rows.map((r) => ({
          plan_id: plan.id,
          seq: r.seq,
          due_date: r.due_date,
          amount: String(r.amount),
          principal_part: String(r.principal_part),
          interest_part: String(r.interest_part),
        })),
      );
    }
    return true;
  });
  if (!flipped) return { adopted: false, reason: "already_active", plan: await requirePlan(plan.id) };

  // Disbursal charge — after the commit; a short wallet never undoes the sale.
  let charged = 0;
  const coveredByFileFee = plan.charge_mode === "full_file" || !!plan.full_file_charge_ledger_id;
  if (!coveredByFileFee && prices.disbursal_charge > 0 && !plan.disbursal_charge_ledger_id) {
    try {
      const line = await postDealerCharge({
        dealerCode: plan.dealer_code,
        chargeType: "disbursal",
        amount: prices.disbursal_charge,
        description: `Disbursal charge · ${plan.file_no} · ${prices.access_months} months access`,
        planId: plan.id,
        leadId,
        postedBy: null,
      });
      if (line) {
        charged = prices.disbursal_charge;
        await db
          .update(otherFinancePlans)
          .set({ disbursal_charge_amount: String(charged), disbursal_charge_ledger_id: line.id, updated_at: new Date() })
          .where(eq(otherFinancePlans.id, plan.id));
      }
    } catch (err) {
      if (!(err instanceof InsufficientFundsError)) console.error("[other-finance] disbursal charge after Step 5 failed:", err);
      await logEvent(leadId, `Other/Self Finance · Disbursal charge ₹${prices.disbursal_charge} pending — wallet did not cover it at dispatch`, { plan_id: plan.id, file_no: plan.file_no });
    }
  }

  const fresh = await requirePlan(plan.id);
  void notifyPlanActive(fresh, { emi: schedule.emi, months: schedule.rows.length, firstDue, accessUntil: until, charged });
  await logEvent(
    leadId,
    `Other/Self Finance · Battery ${serial ?? ""} dispatched from Step 5 — file active: ${schedule.rows.length} EMIs of ₹${schedule.emi.toLocaleString("en-IN")} from ${firstDue}`,
    { plan_id: plan.id, file_no: plan.file_no, rate_pct: rate, loan: loanAmt },
  );
  return { adopted: true, plan: fresh };
}

/** Best-effort sweep for one dealer: every not-yet-active file whose lead is already dispatched. Never throws. */
export async function adoptDispatchedForDealer(dealerCode: string): Promise<void> {
  try {
    const rows = await db
      .select({ lead_id: otherFinancePlans.lead_id, payment_method: leads.payment_method })
      .from(otherFinancePlans)
      .innerJoin(leads, eq(leads.id, otherFinancePlans.lead_id))
      .where(
        and(
          eq(otherFinancePlans.dealer_code, dealerCode),
          notInArray(otherFinancePlans.status, [...FINAL_PLAN_STATES, "rejected"]),
          inArray(sql`lower(${leads.kyc_status})`, [...DISPATCHED_LEAD_STATES]),
        ),
      );
    for (const r of rows) {
      if (!isOtherFinance(r.payment_method)) continue;
      try {
        await adoptDispatchedSale(r.lead_id);
      } catch (err) {
        console.error("[other-finance] adopt dispatched sale failed:", r.lead_id, err);
      }
    }
  } catch (err) {
    console.warn("[other-finance] adopt sweep skipped:", err instanceof Error ? err.message : err);
  }
}
