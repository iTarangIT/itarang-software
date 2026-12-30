/**
 * Plan confirmation OTP to the customer (doc §5 step 10).
 *   POST { prefer?: "whatsapp"|"sms"|"call" } → send   ·   PUT { code } → verify
 */
import { z } from "zod";
import { dealerCaller, fail, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { assertPlanDealer, requirePlan } from "@/lib/other-finance/files";
import { confirmPlanOtp, sendPlanOtp } from "@/lib/other-finance/plan";

export const dynamic = "force-dynamic";

export const POST = ofRoute(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode, user } = await dealerCaller();
  const { id } = await ctx.params;
  assertPlanDealer(await requirePlan(id), dealerCode);
  const { prefer } = z.object({ prefer: z.enum(["whatsapp", "sms", "call"]).optional() }).parse(await readJson(req));
  const r = await sendPlanOtp(id, prefer, { id: user.id });
  if (!r.ok) return fail(r.error, r.status ?? 400, "otp_send_failed");
  return ok(r);
});

export const PUT = ofRoute(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode, user } = await dealerCaller();
  const { id } = await ctx.params;
  assertPlanDealer(await requirePlan(id), dealerCode);
  const { code } = z.object({ code: z.string().trim().regex(/^\d{4,8}$/, "Enter the code the customer received") }).parse(await readJson(req));
  const r = await confirmPlanOtp(id, code, user.id);
  if (!r.ok) return fail(r.error, r.status ?? 400, "otp_wrong", { attemptsLeft: r.attemptsLeft });
  return ok(r);
});
