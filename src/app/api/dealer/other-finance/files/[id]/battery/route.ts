/**
 * GET /api/dealer/other-finance/files/[id]/battery — the Battery tab: telemetry
 * snapshot, 7-day trail (logged, ID 181), alerts, immobiliser state, device
 * request eligibility + history. 403 after the access period (renew first).
 */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { assertPlanDealer, requirePlan } from "@/lib/other-finance/files";
import { batterySnapshot } from "@/lib/other-finance/battery";
import { accessState } from "@/lib/other-finance/access-rules";
import { deviceContext, eligibilityOf, requestHistory } from "@/lib/other-finance/device-requests";
import { OFF_REASONS, ON_REASONS, REASON_LABEL, switchOffNotice, switchOnNotice } from "@/lib/other-finance/device-rules";
import { effectivePrices } from "@/lib/other-finance/settings";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode, user } = await dealerCaller();
  const { id } = await ctx.params;
  const plan = await requirePlan(id);
  assertPlanDealer(plan, dealerCode);
  const access = accessState(plan);
  const context = await deviceContext(plan.id);
  const history = await requestHistory(plan.id);
  const prices = await effectivePrices(plan.dealer_code);
  const notice_preview = {
    off: switchOffNotice({ dealer_name: context.dealer_name, dealer_phone: context.dealer_phone, battery_serial: plan.battery_serial ?? "", amount_due: context.oldest_due?.remaining ?? context.outstanding, due_date: context.oldest_due?.due_date ?? null, helpline: prices.notice_helpline }),
    on: switchOnNotice({ dealer_name: context.dealer_name, battery_serial: plan.battery_serial ?? "", helpline: prices.notice_helpline }),
  };
  if (access.read_only) {
    return ok({ access, read_only: true, battery: null, eligibility: { off: eligibilityOf("off", context), on: eligibilityOf("on", context) }, context: slim(context), history, reasons: { off: OFF_REASONS.map((r) => ({ id: r, label: REASON_LABEL[r] })), on: ON_REASONS.map((r) => ({ id: r, label: REASON_LABEL[r] })) }, notice_preview });
  }
  const battery = await batterySnapshot(plan, { full: true, logOpen: { userId: user.id, role: user.role } });
  return ok({
    access,
    read_only: false,
    battery,
    eligibility: { off: eligibilityOf("off", context), on: eligibilityOf("on", context) },
    context: slim(context),
    history,
    reasons: { off: OFF_REASONS.map((r) => ({ id: r, label: REASON_LABEL[r] })), on: ON_REASONS.map((r) => ({ id: r, label: REASON_LABEL[r] })) },
    notice_preview,
    iot_connected: !!process.env.IOT_DATABASE_URL,
  });
});

function slim(c: Awaited<ReturnType<typeof deviceContext>>) {
  return {
    has_device: c.has_device,
    device_id: c.device_id,
    immobilised: c.immobilised,
    overdue_days: c.overdue_days,
    overdue_threshold: c.overdue_threshold,
    outstanding: c.outstanding,
    oldest_due: c.oldest_due,
    last_payment: c.last_payment,
    last_note: c.last_note,
    open_request: c.open_request,
    customer: c.customer,
    customer_phone: c.customer_phone,
    dealer_name: c.dealer_name,
    dealer_phone: c.dealer_phone,
  };
}
