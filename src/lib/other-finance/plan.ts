/**
 * Other Finance — the instalment plan and the dispatch (doc §2 rows 7–12, §5).
 *   savePlan      the dealer's numbers, validated against the approval condition
 *   sendPlanOtp / confirmPlanOtp   the customer confirms the plan
 *   dispatchPlan  ONE transaction: wallet check → battery out (finalizeSale,
 *                 phase "dispatched") → schedule rows → active + access_until →
 *                 disbursal charge. Then notifications + customer message.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { leads, otherFinanceInstallments, otherFinancePayments, otherFinancePlans } from "@/lib/db/schema";
import { listDealerBatteries } from "@/lib/inventory/dealer-stock";
import { finalizeSale } from "@/lib/sales/sale-finalization";
import { OfError, conflict } from "./errors";
import { leadSummary, requirePlan, type PlanRow } from "./files";
import { notifyLowBalance, notifyPlanActive } from "./notify";
import * as otp from "./otp";
import { accessUntil, buildSchedule, defaultFirstDue } from "./schedule";
import { dealerPlanSnapshot, previewPlan, type DealerPlanSnapshot, type PaymentMode, type PlanInput, type PlanPreview } from "./plan-rules";
import { type PlanCondition } from "./decision-rules";

export * from "./plan-rules";
import { identityOfLead } from "./identity";
import { planWaitsFor } from "./identity-rules";
import { effectivePrices } from "./settings";
import { logFileStep } from "./tracking";
import { InsufficientFundsError, assertDealerChargeable, postDealerCharge, walletSummary } from "./wallet";

/** Save (or re-save, before the OTP) the dealer's plan. */
export async function savePlan(planId: string, input: PlanInput, by: string | null, channel: "web" | "whatsapp" = "web"): Promise<{ plan: PlanRow; preview: PlanPreview }> {
  const plan = await requirePlan(planId);
  if (plan.status !== "approved") throw conflict(plan.status === "active" ? "The plan is already active." : "The file is not approved yet.");
  if (plan.otp_verified_at) throw conflict("The customer already confirmed this plan by OTP. Cancel the file to start over.");
  const waitsFor = planWaitsFor(plan, await identityOfLead(plan.lead_id));
  if (waitsFor) throw conflict(`${waitsFor} is not verified yet. You can enter the plan once Aadhaar and PAN are both verified.`);

  const condition = (plan.condition as PlanCondition | null) ?? null;
  const preview = previewPlan(input, condition);
  if (preview.violations.length) throw new OfError(preview.violations[0], 400, "plan_invalid", { violations: preview.violations });

  const serial = input.battery_serial.trim();
  const stock = await listDealerBatteries({ dealerId: plan.dealer_code, includeSerials: [serial] });
  const battery = stock.find((b) => b.serial_number === serial);
  if (!battery) throw new OfError(`Battery ${serial} is not in your available stock`, 400, "battery_not_in_stock");
  if (battery.status !== "available" && plan.battery_serial !== serial) throw new OfError(`Battery ${serial} is ${battery.status}`, 409, "battery_unavailable");

  const firstDue = preview.schedule.rows[0]?.due_date ?? (input.first_due_date?.trim() || defaultFirstDue());
  const dealerPlan = dealerPlanSnapshot(input, preview.schedule);
  const now = new Date();
  await db
    .update(otherFinancePlans)
    .set({
      battery_serial: serial,
      battery_model: battery.model_name ?? battery.model_type ?? null,
      inventory_item_id: battery.id,
      // 9 Dec — the dealer's own plan (method, frequency, exact rows) rides in the
      // plan's snapshot jsonb (no DDL); dispatch writes exactly these rows.
      battery_snapshot: { serial_number: serial, model_name: battery.model_name, model_type: battery.model_type, voltage_v: battery.voltage_v, capacity_ah: battery.capacity_ah, list_price: battery.price, net_amount: battery.net_amount, dealer_plan: dealerPlan },
      selling_price: String(Math.round(input.selling_price)),
      down_payment: String(Math.round(input.down_payment)),
      loan_amount: String(preview.loan),
      interest_pct: String(dealerPlan.method === "none" ? 0 : input.interest_pct),
      tenure_months: preview.schedule.rows.length,
      emi: String(preview.schedule.emi),
      first_due_date: firstDue,
      plan_entered_at: now,
      updated_at: now,
      ...(by ? {} : {}),
    })
    .where(eq(otherFinancePlans.id, planId));
  await logFileStep(plan.lead_id, `Instalment plan saved — loan ₹${preview.loan.toLocaleString("en-IN")}, ${preview.schedule.rows.length} instalments from ₹${preview.schedule.emi.toLocaleString("en-IN")}, battery ${serial}`, { id: by, channel });
  return { plan: await requirePlan(planId), preview };
}

/** The dealer's saved plan rows (plans saved before 9 Dec have none → monthly reducing rebuild). */
export function savedDealerPlan(plan: Pick<PlanRow, "battery_snapshot">): DealerPlanSnapshot | null {
  const dp = (plan.battery_snapshot as { dealer_plan?: DealerPlanSnapshot } | null)?.dealer_plan;
  return dp && Array.isArray(dp.rows) && dp.rows.length ? dp : null;
}

function planComplete(plan: PlanRow): boolean {
  return !!(plan.battery_serial && plan.selling_price && plan.tenure_months && plan.emi && plan.first_due_date && plan.interest_pct != null && plan.down_payment != null);
}

export async function sendPlanOtp(planId: string, prefer?: otp.OtpChannel, by: { id: string | null; channel?: "web" | "whatsapp" } | null = null) {
  const plan = await requirePlan(planId);
  if (plan.status !== "approved") throw conflict("The file is not approved yet.");
  if (!planComplete(plan)) throw conflict("Save the plan first.");
  if (plan.otp_verified_at) throw conflict("The plan is already confirmed.");
  const r = await otp.sendPlanOtp(plan.lead_id, { prefer });
  await logFileStep(plan.lead_id, r.ok ? `Plan code sent to the customer (${r.channel}${r.sendCount > 1 ? `, sent ${r.sendCount} times` : ""})` : `Plan code could not be sent to the customer — ${r.error}`, by);
  return r;
}

export async function confirmPlanOtp(planId: string, code: string, by: string | null, channel: "web" | "whatsapp" = "web") {
  const plan = await requirePlan(planId);
  if (plan.status !== "approved") throw conflict("The file is not approved yet.");
  if (!planComplete(plan)) throw conflict("Save the plan first.");
  if (plan.otp_verified_at) return { ok: true as const, already: true };
  const r = await otp.verifyPlanOtp(plan.lead_id, code, by);
  if (!r.ok) {
    await logFileStep(plan.lead_id, `Plan code from the customer not accepted — ${r.error}`, { id: by, channel });
    return r;
  }
  await db.update(otherFinancePlans).set({ otp_verified_at: new Date(), updated_at: new Date() }).where(eq(otherFinancePlans.id, planId));
  return { ok: true as const, already: false };
}

export interface DispatchArgs {
  by: string;
  byName?: string | null;
  channel: "web" | "whatsapp";
  /** Down payment received now (null = not yet; recorded later as a payment). */
  downPayment?: { amount?: number | null; mode: PaymentMode; reference?: string | null } | null;
}

export interface DispatchResult {
  plan: PlanRow;
  installments: number;
  charged: number;
  access_until: Date;
  warranty_id: string;
}

/** Step 11–12. Everything inside one transaction; the wallet is debited last. */
export async function dispatchPlan(planId: string, args: DispatchArgs): Promise<DispatchResult> {
  const plan = await requirePlan(planId);
  if (plan.status !== "approved") throw conflict(plan.status === "active" ? "Already dispatched." : "The file is not approved yet.");
  if (!planComplete(plan)) throw conflict("Save the plan first.");
  if (!plan.otp_verified_at) throw conflict("The customer has not confirmed the plan by OTP yet.");
  const lead = await leadSummary(plan.lead_id);
  if (!lead) throw new OfError("Lead not found", 404, "not_found");
  const prices = await effectivePrices(plan.dealer_code);
  // E-408: a full-file file paid everything at KYC Submit — no disbursal charge.
  const fullFile = plan.charge_mode === "full_file" || !!plan.full_file_charge_ledger_id;
  const disbursalCharge = fullFile ? 0 : prices.disbursal_charge;
  await assertDealerChargeable(plan.dealer_code, disbursalCharge);

  const saved = savedDealerPlan(plan);
  const schedule = saved
    ? { rows: saved.rows, emi: saved.rows[0]?.amount ?? Number(plan.emi ?? 0) }
    : buildSchedule({
        loan: Number(plan.loan_amount),
        ratePct: Number(plan.interest_pct),
        months: plan.tenure_months!,
        firstDue: plan.first_due_date!,
      });
  const now = new Date();
  const until = accessUntil(now, prices.access_months);

  const result = await db.transaction(async (tx) => {
    const sale = await finalizeSale({
      tx,
      leadId: plan.lead_id,
      batterySerial: plan.battery_serial!,
      chargerSerial: null,
      dealerId: plan.dealer_code,
      customerName: lead.customer_name,
      customerPhone: lead.customer_phone,
      paymentMode: "finance",
      performedBy: args.by,
      soldAt: now,
      phase: "dispatched",
    });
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
    const dp = args.downPayment;
    const dpAmount = dp ? Math.round(Number(dp.amount ?? plan.down_payment) || 0) : 0;
    if (dp && dpAmount > 0) {
      await tx.insert(otherFinancePayments).values({
        plan_id: plan.id,
        kind: "down_payment",
        amount: String(dpAmount),
        mode: dp.mode,
        reference: dp.reference?.trim() || null,
        paid_on: now.toISOString().slice(0, 10),
        recorded_by: args.by,
        recorded_by_name: args.byName ?? null,
        channel: args.channel,
      });
    }
    let charged = 0;
    let ledgerId: string | null = null;
    if (disbursalCharge > 0) {
      const line = await postDealerCharge({
        tx,
        dealerCode: plan.dealer_code,
        chargeType: "disbursal",
        amount: disbursalCharge,
        description: `Disbursal charge · ${plan.file_no} · ${prices.access_months} months access`,
        planId: plan.id,
        leadId: plan.lead_id,
        postedBy: args.by,
      });
      if (line) {
        charged = disbursalCharge;
        ledgerId = line.id;
      }
    }
    await tx
      .update(otherFinancePlans)
      .set({
        status: "active",
        disbursed_at: now,
        access_until: until,
        disbursal_charge_amount: String(charged),
        disbursal_charge_ledger_id: ledgerId,
        updated_at: now,
      })
      .where(eq(otherFinancePlans.id, plan.id));
    await tx.update(leads).set({ kyc_status: "dispatched", updated_at: now }).where(eq(leads.id, plan.lead_id));
    return { charged, warrantyId: sale.warrantyId };
  }).catch((err) => {
    if (err instanceof InsufficientFundsError) throw err;
    throw err;
  });

  const fresh = await requirePlan(planId);
  void notifyPlanActive(fresh, { emi: schedule.emi, months: schedule.rows.length, firstDue: plan.first_due_date!, accessUntil: until, charged: result.charged });
  void (async () => {
    const w = await walletSummary(plan.dealer_code);
    if (w.low) await notifyLowBalance(fresh, w.balance, w.files_left, w.prices.per_file);
  })().catch(() => {});
  void import("./customer-messages").then((m) => m.sendPlanSummaryToCustomer(fresh)).catch(() => {});
  try {
    const { recordKycEvent } = await import("@/lib/kyc/kycEventLog");
    await recordKycEvent({
      leadId: plan.lead_id,
      action: `Other/Self Finance · Plan confirmed by OTP and battery ${plan.battery_serial} dispatched — ${schedule.rows.length} instalments from ₹${schedule.emi.toLocaleString("en-IN")}`,
      actor: { id: args.by, name: args.byName ?? null, role: "dealer", type: "dealer", channel: args.channel },
      detail: { plan_id: plan.id, file_no: plan.file_no },
    });
  } catch {}
  return { plan: fresh, installments: schedule.rows.length, charged: result.charged, access_until: until, warranty_id: result.warrantyId };
}
