/**
 * GET  /api/dealer/other-finance/files/[id]/verification-link
 *   The customer's Aadhaar (DigiLocker) link + live status of every check, for
 *   the dealer's link card. Polls DigiLocker on the way (the result updates on
 *   its own once the customer finishes).
 * POST { action: "new_link" } — only when no usable link exists (expired /
 *   failed) and Aadhaar is not verified yet. The dealer can never re-run a
 *   check that already succeeded, and nothing here charges the wallet — a
 *   check is charged once, on success (E-408).
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { digilockerTransactions, kycVerifications, leads } from "@/lib/db/schema";
import { dealerCaller, fail, ofRoute, ok } from "@/lib/other-finance/api";
import { isConsentCompleted } from "@/lib/kyc/admin-workflow";
import { DOC_CHECKS, nextStep, type DocCheck } from "@/lib/other-finance/check-rules";
import { panSession, panWaits } from "@/lib/other-finance/doc-checks";
import { assertPlanDealer, getVerification, requirePlan, type PlanRow } from "@/lib/other-finance/files";
import { liveDigilocker, pollDigilockerResult, requiredChecksFor, resumeChecks, runAutoVerification } from "@/lib/other-finance/auto-verify";
import { logFileStep } from "@/lib/other-finance/tracking";
import { isSubmitted } from "@/lib/other-finance/verification-charge";

export const dynamic = "force-dynamic";

/** What a passed check found, for the dealer. */
function resultLine(type: string, r: { score: string | null; pan_name: string | null; bank_name: string | null; chassis: string | null }): string | null {
  if (type === "cibil") return Number(r.score) > 0 ? `Score ${Math.round(Number(r.score))}` : "No score at the credit bureau";
  if (type === "pan") return r.pan_name ? `Name on PAN: ${r.pan_name}` : null;
  if (type === "bank") return r.bank_name ? `Account holder: ${r.bank_name}` : null;
  if (type === "rc") return r.chassis ? `Chassis: ${r.chassis}` : null;
  return null;
}

async function view(plan: PlanRow, poll: boolean) {
  const leadId = plan.lead_id;
  const digi = poll ? await pollDigilockerResult(leadId) : null;
  // Picks up a check that was cut off or not answered; the next refresh shows it.
  if (poll) void resumeChecks(leadId);
  const answer = kycVerifications.api_response;
  const isDoc = sql`${kycVerifications.verification_type} IN ('pan', 'bank', 'rc')`;
  const [[lead], live, rows, required, report, consentDone, pan] = await Promise.all([
    db.select({ name: leads.owner_name, phone: leads.phone, contact: leads.owner_contact }).from(leads).where(eq(leads.id, leadId)).limit(1),
    liveDigilocker(leadId),
    db
      .select({
        type: kycVerifications.verification_type,
        status: kycVerifications.status,
        failed_reason: kycVerifications.failed_reason,
        updated_at: kycVerifications.updated_at,
        provider: kycVerifications.api_provider,
        admin_action: kycVerifications.admin_action,
        retry_count: kycVerifications.retry_count,
        score: kycVerifications.match_score,
        api_request: sql<unknown>`CASE WHEN ${isDoc} THEN ${kycVerifications.api_request} END`,
        api_response: sql<unknown>`CASE WHEN ${isDoc} THEN ${answer} END`,
        pan_name: sql<string | null>`${answer}->'data'->>'pan_name'`,
        bank_name: sql<string | null>`coalesce(${answer}->>'beneficiaryName', ${answer}->'data'->>'beneficiaryName')`,
        chassis: sql<string | null>`coalesce(${answer}->'data'->>'chassisNumber', ${answer}->'data'->>'chassis_number')`,
      })
      .from(kycVerifications)
      .where(and(eq(kycVerifications.lead_id, leadId), eq(kycVerifications.applicant, "primary")))
      .orderBy(desc(kycVerifications.updated_at)),
    requiredChecksFor(leadId),
    getVerification(plan.id),
    isConsentCompleted(leadId),
    panSession(leadId),
  ]);
  const submitted = isSubmitted(plan) || rows.length > 0 || !!live;
  const open = !["rejected", "cancelled", "closed", "active"].includes(plan.status);
  const now = new Date();
  // E-409 — only the checks this file needs.
  const needed = ["aadhaar", "pan", "bank", "rc", "cibil"].filter((t) => required.some((r) => r === (t === "cibil" ? "credit_report" : t)));
  const checks = needed.map((t) => {
    const r = rows.find((x) => x.type === t);
    let status = r?.status ?? "not_started";
    let reason = r?.failed_reason ?? null;
    if (submitted && open && (DOC_CHECKS as readonly string[]).includes(t)) {
      const step = nextStep(t as DocCheck, r, now);
      // Like Aadhaar: pending until the customer opens the link.
      if (t === "pan" && step !== "done" && step !== "wait" && panWaits(pan.route, r?.provider)) [status, reason] = ["initiating", null];
      else if (step === "run" || step === "wait") [status, reason] = ["in_progress", null];
    }
    if (t === "cibil" && status !== "success" && submitted && open) {
      if (plan.status === "waiting_wallet") [status, reason] = ["not_started", "Waiting for your wallet recharge."];
      else if (!consentDone) [status, reason] = ["not_started", "Waiting for the customer's consent."];
      else if (report?.credit_report_status === "running" || (plan.status === "checks_pending" && report?.credit_report_mode === "auto")) [status, reason] = ["in_progress", null];
      else if (report?.credit_report_status === "failed") [status, reason] = ["failed", reason ?? report.credit_report_error];
      else if (report?.credit_report_mode === "manual") reason = "iTarang runs the credit report for your dealership.";
    }
    return { type: t, status, reason, at: r?.updated_at ?? null, result: r && status === "success" ? resultLine(t, r) : null };
  });
  const statusOf = (t: string) => checks.find((c) => c.type === t)?.status;
  const aadhaarNeeded = required.includes("aadhaar");
  // A new link starts the Aadhaar over, so never after it has passed.
  const canReplace = aadhaarNeeded && statusOf("aadhaar") !== "success";
  return {
    plan_id: plan.id,
    lead_id: leadId,
    submitted,
    customer: { name: lead?.name ?? null, phone: lead?.phone || lead?.contact || null },
    link: live ? { url: live.short_url || live.digilocker_url, status: live.status, expires_at: live.expires_at, sent_at: live.link_sent_at } : null,
    digilocker_status: digi?.status ?? live?.status ?? null,
    aadhaar_needed: aadhaarNeeded,
    aadhaar_verified: statusOf("aadhaar") === "success",
    // The same DigiLocker link gives the PAN: shown until the PAN is verified, like Aadhaar.
    pan_link: required.includes("pan") && statusOf("pan") !== "success" && (pan.route === "waiting" || (pan.route === "old" && canReplace)),
    /** The open link was made before we asked for the PAN: it cannot bring it. */
    pan_needs_new_link: pan.route === "old" && canReplace,
    can_new_link: aadhaarNeeded && !live && statusOf("aadhaar") !== "success",
    checks,
  };
}

export const GET = ofRoute(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode } = await dealerCaller();
  const { id } = await ctx.params;
  const plan = await requirePlan(id);
  assertPlanDealer(plan, dealerCode);
  return ok(await view(plan, true));
});

export const POST = ofRoute(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { dealerCode, user } = await dealerCaller();
  const { id } = await ctx.params;
  const plan = await requirePlan(id);
  assertPlanDealer(plan, dealerCode);
  const body = (await req.json().catch(() => ({}))) as { action?: string };
  if (body.action === "new_link") {
    const current = await view(plan, false);
    if (!current.submitted) return fail("Submit the KYC first — the link is created then.", 409, "not_submitted");
    const replace = current.pan_link && current.pan_needs_new_link;
    if (!current.can_new_link && !replace) return fail(current.aadhaar_verified ? "Aadhaar is already verified." : "A link is still active — share it on WhatsApp.", 409, "link_live");
    let callbackBase: string | null = null;
    try {
      const { publicOrigin } = await import("@/lib/public-origin");
      callbackBase = publicOrigin({ req: req as never });
    } catch { callbackBase = null; }
    // An open link that cannot bring the PAN makes room for one that can.
    const old = replace && callbackBase ? await liveDigilocker(plan.lead_id) : null;
    if (old) await db.update(digilockerTransactions).set({ status: "expired", expires_at: new Date(), updated_at: new Date() }).where(eq(digilockerTransactions.id, old.id));
    const r = await runAutoVerification(plan.lead_id, { callbackBase });
    if (old && !r.digilocker?.url) await db.update(digilockerTransactions).set({ status: old.status, expires_at: old.expires_at, updated_at: new Date() }).where(eq(digilockerTransactions.id, old.id));
    const aadhaarSkip = r.skipped.find((s) => s.type === "aadhaar");
    if (!r.digilocker?.url && aadhaarSkip) return fail(`Could not create the link: ${aadhaarSkip.reason}`, 502, "link_failed");
    await logFileStep(plan.lead_id, "New Aadhaar link made for the customer", { id: user.id });
    return ok(await view(plan, false));
  }
  return fail("Unknown action", 400);
});
