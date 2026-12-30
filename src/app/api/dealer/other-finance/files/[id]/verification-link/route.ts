/**
 * GET  /api/dealer/other-finance/files/[id]/verification-link
 *   The customer's Aadhaar (DigiLocker) link + live status of every check, for
 *   the dealer's link card. Polls DigiLocker on the way (the result updates on
 *   its own once the customer finishes).
 * POST { action: "resend" }  — same link by SMS again (free: same session).
 * POST { action: "new_link" } — only when no usable link exists (expired /
 *   failed) and Aadhaar is not verified yet. The dealer can never re-run a
 *   check that already succeeded, and nothing here charges the wallet — a
 *   check is charged once, on success (E-408).
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { kycVerifications, leads, personalDetails } from "@/lib/db/schema";
import { dealerCaller, fail, ofRoute, ok } from "@/lib/other-finance/api";
import { assertPlanDealer, requirePlan } from "@/lib/other-finance/files";
import { liveDigilocker, pollDigilockerResult, requiredChecksFor, runAutoVerification } from "@/lib/other-finance/auto-verify";

import { logFileStep } from "@/lib/other-finance/tracking";

export const dynamic = "force-dynamic";

async function view(planId: string, leadId: string, poll: boolean) {
  const digi = poll ? await pollDigilockerResult(leadId) : null;
  const [lead] = await db.select({ name: leads.owner_name, phone: leads.phone, contact: leads.owner_contact, email: leads.owner_email, kyc_status: leads.kyc_status }).from(leads).where(eq(leads.id, leadId)).limit(1);
  const [pd] = await db.select({ email: personalDetails.email }).from(personalDetails).where(eq(personalDetails.lead_id, leadId)).limit(1);
  const live = await liveDigilocker(leadId);
  const rows = await db
    .select({ type: kycVerifications.verification_type, status: kycVerifications.status, applicant: kycVerifications.applicant, failed_reason: kycVerifications.failed_reason, updated_at: kycVerifications.updated_at })
    .from(kycVerifications)
    .where(eq(kycVerifications.lead_id, leadId));
  // E-409 — only the checks this file needs.
  const required = await requiredChecksFor(leadId);
  const aadhaarNeeded = required.includes("aadhaar");
  const checks = ["aadhaar", "pan", "bank", "rc", "cibil"].filter((t) => required.some((r) => r === (t === "cibil" ? "credit_report" : t))).map((t) => {
    const r = rows.find((x) => x.type === t && (x.applicant ?? "primary") === "primary");
    return { type: t, status: r?.status ?? "not_started", reason: r?.failed_reason ?? null, at: r?.updated_at ?? null };
  });
  const aadhaar = checks.find((c) => c.type === "aadhaar")?.status;
  return {
    plan_id: planId,
    lead_id: leadId,
    submitted: rows.length > 0 || !!live,
    customer: { name: lead?.name ?? null, phone: lead?.phone || lead?.contact || null, email: pd?.email || lead?.email || null },
    link: live ? { url: live.short_url || live.digilocker_url, status: live.status, expires_at: live.expires_at, sent_at: live.link_sent_at } : null,
    digilocker_status: digi?.status ?? live?.status ?? null,
    aadhaar_needed: aadhaarNeeded,
    aadhaar_verified: aadhaar === "success",
    can_new_link: aadhaarNeeded && !live && aadhaar !== "success",
    checks,
  };
}

export const GET = ofRoute(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode } = await dealerCaller();
  const { id } = await ctx.params;
  const plan = await requirePlan(id);
  assertPlanDealer(plan, dealerCode);
  return ok(await view(plan.id, plan.lead_id, true));
});

export const POST = ofRoute(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode, user } = await dealerCaller();
  const { id } = await ctx.params;
  const plan = await requirePlan(id);
  assertPlanDealer(plan, dealerCode);
  const body = (await req.json().catch(() => ({}))) as { action?: string };
  if (body.action === "resend") {
    const { executeDigilockerResendSms } = await import("@/lib/kyc/digilocker");
    const r = await executeDigilockerResendSms(plan.lead_id);
    if (r.status >= 300) return fail(((r.body?.error as { message?: string }) ?? {}).message ?? "Could not resend the SMS", r.status, "resend_failed");
    await logFileStep(plan.lead_id, r.body?.success === false ? "Aadhaar link resend: the SMS did not reach the customer" : "Aadhaar link resent to the customer by SMS", { id: user.id });
    return ok(await view(plan.id, plan.lead_id, false));
  }
  if (body.action === "new_link") {
    const current = await view(plan.id, plan.lead_id, false);
    if (!current.submitted) return fail("Submit the KYC first — the link is created then.", 409, "not_submitted");
    if (!current.can_new_link) return fail(current.aadhaar_verified ? "Aadhaar is already verified." : "A link is still active — use Resend.", 409, "link_live");
    let callbackBase: string | null = null;
    try {
      const { publicOrigin } = await import("@/lib/public-origin");
      callbackBase = publicOrigin({ req: req as never });
    } catch { callbackBase = null; }
    const r = await runAutoVerification(plan.lead_id, { callbackBase });
    const aadhaarSkip = r.skipped.find((s) => s.type === "aadhaar");
    if (!r.digilocker?.url && aadhaarSkip) return fail(`Could not create the link: ${aadhaarSkip.reason}`, 502, "link_failed");
    await logFileStep(plan.lead_id, "New Aadhaar link made for the customer", { id: user.id });
    return ok(await view(plan.id, plan.lead_id, false));
  }
  return fail("Unknown action", 400);
});
