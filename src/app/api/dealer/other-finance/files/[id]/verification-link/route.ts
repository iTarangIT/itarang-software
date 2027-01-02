/**
 * GET  /api/dealer/other-finance/files/[id]/verification-link
 *   The customer's Aadhaar (DigiLocker) link + live status of every check, for
 *   the dealer's link card. Polls DigiLocker on the way (the result updates on
 *   its own once the customer finishes).
 * POST — a new link, which goes to the customer by SMS and WhatsApp at once:
 *   { action: "new_link" }      Aadhaar (and PAN); replaces the open one, until Aadhaar is verified
 *   { action: "new_pan_link" }  the PAN alone, once Aadhaar needs no link
 *   How often: link-rules.ts. The dealer can never re-run a check that already
 *   succeeded, and nothing here charges the wallet — a check is charged once,
 *   on success (E-408).
 */
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { digilockerTransactions, kycVerifications, leads, otherFinanceCustomerMessages } from "@/lib/db/schema";
import { dealerCaller, fail, ofRoute, ok } from "@/lib/other-finance/api";
import { isConsentCompleted } from "@/lib/kyc/admin-workflow";
import { sendPanLink } from "@/lib/kyc/pan-link";
import { panLinkAllowed, panLinkLive, panLinkOf, panLinkOpen } from "@/lib/kyc/pan-link-rules";
import { DOC_CHECKS, nextStep, type DocCheck } from "@/lib/other-finance/check-rules";
import { panSession, panWaits } from "@/lib/other-finance/doc-checks";
import { assertPlanDealer, getVerification, requirePlan, type PlanRow } from "@/lib/other-finance/files";
import { liveDigilocker, pollDigilockerResult, requiredChecksFor, resumeChecks, runAutoVerification, tellAboutLink } from "@/lib/other-finance/auto-verify";
import { newLinkBlocked } from "@/lib/other-finance/link-rules";
import { normalizeChecks } from "@/lib/other-finance/rules";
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
  const [[lead], live, rows, required, report, consentDone, pan, [wa]] = await Promise.all([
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
    db
      .select({ status: otherFinanceCustomerMessages.status, at: otherFinanceCustomerMessages.created_at })
      .from(otherFinanceCustomerMessages)
      .where(and(eq(otherFinanceCustomerMessages.plan_id, plan.id), eq(otherFinanceCustomerMessages.kind, "verification_link")))
      .orderBy(desc(otherFinanceCustomerMessages.created_at))
      .limit(1),
  ]);
  const submitted = isSubmitted(plan) || rows.length > 0 || !!live;
  const open = !["rejected", "cancelled", "closed", "active"].includes(plan.status);
  const now = new Date();
  // E-409 — only the checks this file needs.
  const needed = ["aadhaar", "pan", "bank", "rc", "cibil"].filter((t) => required.some((r) => r === (t === "cibil" ? "credit_report" : t)));
  const panRow = rows.find((x) => x.type === "pan");
  const panCheck = panRow && { status: panRow.status, adminAction: panRow.admin_action, apiRequest: panRow.api_request, apiResponse: panRow.api_response };
  const ownPan = panLinkOpen(panCheck) ? panLinkOf(panRow?.api_request) : null;
  const ownPanLive = panLinkLive(ownPan, now);
  const startsByItself = isSubmitted(plan) ? normalizeChecks(plan.required_checks) : required;
  const checks = needed.map((t) => {
    const r = rows.find((x) => x.type === t);
    let status = r?.status ?? "not_started";
    let reason = r?.failed_reason ?? null;
    if (submitted && open && (DOC_CHECKS as readonly string[]).includes(t)) {
      const step = nextStep(t as DocCheck, r, now);
      // Like Aadhaar: pending until the customer opens the link.
      if (t === "pan" && ownPanLive && step !== "done") [status, reason] = ["initiating", ownPan?.problem ?? null];
      else if (t === "pan" && step !== "done" && step !== "wait" && panWaits(pan.route, r?.provider)) [status, reason] = ["initiating", null];
      // A PAN not agreed at Submit never starts by itself: the dealer sends its link.
      else if (step === "run" && !startsByItself.includes(t as DocCheck)) [status, reason] = ["not_started", null];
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
  const canPanLink = open && submitted && !canReplace && required.includes("pan") && statusOf("pan") !== "in_progress" && panLinkAllowed(panCheck);
  /** Did the WhatsApp go with the link made at this time? */
  const onWhatsApp = (sentAt: Date | string | null | undefined) => !!wa && wa.status === "sent" && !!sentAt && new Date(wa.at).getTime() >= new Date(sentAt).getTime();
  return {
    plan_id: plan.id,
    lead_id: leadId,
    submitted,
    customer: { name: lead?.name ?? null, phone: lead?.phone || lead?.contact || null },
    link: live ? { url: live.short_url || live.digilocker_url, status: live.status, expires_at: live.expires_at, sent_at: live.link_sent_at, sms: !!live.sms_delivered_at, whatsapp: onWhatsApp(live.link_sent_at) } : null,
    /** The link for the PAN alone. */
    pan_own_link: ownPan && ownPanLive ? { url: ownPan.url, expires_at: ownPan.expires_at, sent_at: ownPan.sent_at, sms: ownPan.sms === "delivered", whatsapp: onWhatsApp(ownPan.sent_at), problem: ownPan.problem ?? null } : null,
    can_pan_link: canPanLink,
    digilocker_status: digi?.status ?? live?.status ?? null,
    aadhaar_needed: aadhaarNeeded,
    aadhaar_verified: statusOf("aadhaar") === "success",
    // The same DigiLocker link gives the PAN: shown until the PAN is verified, like Aadhaar.
    pan_link: required.includes("pan") && statusOf("pan") !== "success" && (pan.route === "waiting" || (pan.route === "old" && canReplace)),
    /** The open link was made before we asked for the PAN: it cannot bring it. */
    pan_needs_new_link: pan.route === "old" && canReplace,
    can_new_link: open && submitted && canReplace,
    checks,
  };
}

/** Links made for this lead in the last day (each one is a new DigiLocker session). */
async function linksSent(leadId: string): Promise<Date[]> {
  const r = await db
    .select({ at: digilockerTransactions.created_at })
    .from(digilockerTransactions)
    .where(and(eq(digilockerTransactions.lead_id, leadId), gte(digilockerTransactions.created_at, new Date(Date.now() - 86_400_000))));
  return r.map((x) => x.at);
}

/** The same for PAN-only links, from the log of messages. */
async function panLinksSent(planId: string): Promise<Date[]> {
  const r = await db
    .select({ at: otherFinanceCustomerMessages.created_at })
    .from(otherFinanceCustomerMessages)
    .where(and(eq(otherFinanceCustomerMessages.plan_id, planId), eq(otherFinanceCustomerMessages.kind, "verification_link"), eq(otherFinanceCustomerMessages.body, "PAN link"), gte(otherFinanceCustomerMessages.created_at, new Date(Date.now() - 86_400_000))));
  return r.map((x) => x.at);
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
  let callbackBase: string | null = null;
  try {
    const { publicOrigin } = await import("@/lib/public-origin");
    callbackBase = publicOrigin({ req: req as never });
  } catch { callbackBase = null; }
  if (body.action === "new_link") {
    const current = await view(plan, false);
    if (!current.submitted) return fail("Submit the KYC first — the link is created then.", 409, "not_submitted");
    if (!current.can_new_link) return fail(current.aadhaar_verified ? "Aadhaar is already verified." : "This file needs no new Aadhaar link.", 409, "no_link_needed");
    const open = await liveDigilocker(plan.lead_id);
    const blocked = newLinkBlocked(await linksSent(plan.lead_id), open, new Date());
    if (blocked) return fail(blocked, 429, "too_soon");
    const r = await runAutoVerification(plan.lead_id, { callbackBase, newLink: true });
    const aadhaarSkip = r.skipped.find((s) => s.type === "aadhaar");
    if (!r.digilocker?.url && aadhaarSkip) return fail(`Could not create the link: ${aadhaarSkip.reason}`, 502, "link_failed");
    await logFileStep(plan.lead_id, "New Aadhaar link made for the customer", { id: user.id });
    return ok(await view(plan, false));
  }
  if (body.action === "new_pan_link") {
    const current = await view(plan, false);
    if (!current.can_pan_link) return fail("This file needs no PAN link now.", 409, "no_link_needed");
    if (!callbackBase) return fail("Could not create the link: no public address is set for this server.", 502, "link_failed");
    const blocked = newLinkBlocked(await panLinksSent(plan.id), null, new Date());
    if (blocked) return fail(blocked, 429, "too_soon");
    const r = await sendPanLink(plan.lead_id, "primary", callbackBase);
    if ("error" in r) return fail(r.error, r.status, "link_failed");
    await tellAboutLink(plan.lead_id, { url: r.url, docs: "PAN", expiresAt: r.expiresAt, sms: r.sms === "delivered" });
    await logFileStep(plan.lead_id, "New PAN link made for the customer", { id: user.id });
    return ok(await view(plan, false));
  }
  return fail("Unknown action", 400);
});
