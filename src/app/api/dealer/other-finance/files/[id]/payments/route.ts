/**
 * EMI payments on one file.
 *   GET                      → instalments (aged) + payments
 *   GET ?preview=<amount>    → oldest-first allocation preview
 *   POST { amount, mode, reference?, paid_on?, receipt_url?, note?, confirm_duplicate? } → record
 *                            (409 possible_duplicate when it looks like an earlier payment)
 *   PATCH { payment_id, mode?, reference?, paid_on?, amount? }       → edit within 48 h
 */
import { z } from "zod";
import { dealerCaller, fail, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { assertPlanDealer, requirePlan } from "@/lib/other-finance/files";
import { ageRows, listInstallments, listPayments, previewAllocation, recordPayment, updatePayment } from "@/lib/other-finance/payments";
import { PAYMENT_MODES } from "@/lib/other-finance/plan-rules";
import { effectivePrices } from "@/lib/other-finance/settings";
import { hasFullAccess } from "@/lib/other-finance/plan-rules";

export const dynamic = "force-dynamic";

const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const GET = ofRoute(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode } = await dealerCaller();
  const { id } = await ctx.params;
  const plan = await requirePlan(id);
  assertPlanDealer(plan, dealerCode);
  const preview = new URL(req.url).searchParams.get("preview");
  if (preview) return ok({ preview: await previewAllocation(id, Number(preview)) });
  const [inst, pays, prices] = await Promise.all([listInstallments(id), listPayments(id), effectivePrices(dealerCode)]);
  return ok({ schedule: ageRows(inst, prices.overdue_days), payments: pays });
});

export const POST = ofRoute(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode, user } = await dealerCaller();
  const { id } = await ctx.params;
  const plan = await requirePlan(id);
  assertPlanDealer(plan, dealerCode);
  if (!hasFullAccess(plan)) return fail("This file is read-only — its 12 months of access have ended.", 403, "access_ended");
  const data = z
    .object({
      amount: z.coerce.number().positive(),
      mode: z.enum(PAYMENT_MODES),
      reference: z.string().trim().max(120).optional().nullable(),
      paid_on: iso.optional().nullable(),
      receipt_url: z.string().trim().max(500).optional().nullable(),
      note: z.string().trim().max(500).optional().nullable(),
      confirm_duplicate: z.boolean().optional(),
    })
    .parse(await readJson(req));
  // 409 possible_duplicate → the modal shows the earlier payment and re-sends with confirm_duplicate.
  const r = await recordPayment(id, { ...data, paidOn: data.paid_on, receiptUrl: data.receipt_url, by: user.id, byName: user.name, channel: "web", confirmDuplicate: data.confirm_duplicate === true });
  return ok(r, 201);
});

export const PATCH = ofRoute(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode, user } = await dealerCaller();
  const { id } = await ctx.params;
  assertPlanDealer(await requirePlan(id), dealerCode);
  const data = z
    .object({
      payment_id: z.string().min(1),
      mode: z.enum(PAYMENT_MODES).optional(),
      reference: z.string().trim().max(120).optional().nullable(),
      paid_on: iso.optional().nullable(),
      amount: z.coerce.number().positive().optional(),
    })
    .parse(await readJson(req));
  const r = await updatePayment(id, data.payment_id, { mode: data.mode, reference: data.reference, paidOn: data.paid_on, amount: data.amount }, user.id);
  return ok(r);
});
