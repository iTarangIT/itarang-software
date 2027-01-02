/**
 * Other/Self Finance — verification runs on its own when the dealer submits
 * KYC (Kartik review, 10 Dec 2026). The dealer never presses "Run".
 *
 *   - Aadhaar: a DigiLocker link is created and sent to the customer by SMS and
 *     WhatsApp; the dealer sees it on screen, can share it and send a new one.
 *     The result is fetched the moment the customer allows it (callback), and
 *     by polling (dealer screen + cron).
 *   - PAN: from the same DigiLocker link; by number when DigiLocker has none.
 *     Once the Aadhaar is in, the dealer can send a link for the PAN alone.
 *   - Bank / RC: doc-checks.ts, side by side.
 *   - Credit report: the existing advanceFile path.
 *   - Only the checks the Sales Head requires for this dealer run (E-409); the
 *     list is frozen on the file at Submit.
 *
 * Every SUCCESSFUL check is charged once (step mode) through
 * chargeVerificationOnce; a check that already succeeded is never re-run.
 * All best-effort: nothing here throws back into the Submit request.
 */
import { and, desc, eq, gte, inArray, isNotNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { digilockerTransactions, kycVerifications, leads, otherFinancePlans, otherFinanceVerifications } from "@/lib/db/schema";
import { isOtherFinance } from "@/lib/leads/payment-method";
import { CHECK_KEYS, checksAtSubmit, planChecks, type CheckKey } from "./rules";
import { STALE_RUN_MS, type DocCheck } from "./check-rules";
import { canSendNewPhoto, panPassed, panSession, readNewPhoto, resetForNewPhoto, runDocChecks, runPanFromDigilocker, takePanFromDigilocker } from "./doc-checks";
import { chargeVerificationOnce, isSubmitted } from "./verification-charge";
import type { LinkDocs } from "./link-rules";

const LIVE_DIGI = ["initiated", "link_sent", "link_opened", "consent_given"];

async function primaryRows(leadId: string) {
  return db
    .select({ type: kycVerifications.verification_type, status: kycVerifications.status, applicant: kycVerifications.applicant })
    .from(kycVerifications)
    .where(eq(kycVerifications.lead_id, leadId));
}

const succeeded = (rows: Awaited<ReturnType<typeof primaryRows>>, type: string) =>
  rows.some((r) => r.type === type && (r.applicant ?? "primary") === "primary" && r.status === "success");

async function log(leadId: string, action: string, detail: Record<string, unknown> = {}) {
  try {
    const { recordKycEvent } = await import("@/lib/kyc/kycEventLog");
    await recordKycEvent({ leadId, action, actor: { id: null, name: "System", role: "system", type: "system" }, detail });
  } catch {}
}

/** The newest DigiLocker session for the customer that can still be used. */
export async function liveDigilocker(leadId: string) {
  const [txn] = await db
    .select()
    .from(digilockerTransactions)
    .where(and(eq(digilockerTransactions.lead_id, leadId), inArray(digilockerTransactions.status, LIVE_DIGI)))
    .orderBy(desc(digilockerTransactions.created_at))
    .limit(1);
  if (!txn) return null;
  if (txn.expires_at && new Date(txn.expires_at).getTime() < Date.now()) return null;
  return txn;
}

export interface AutoVerifyResult {
  ran: string[];
  skipped: Array<{ type: string; reason: string }>;
  digilocker: { url: string | null; transactionId: string | null } | null;
}

/** The checks this lead's file needs. */
export async function requiredChecksFor(leadId: string): Promise<CheckKey[]> {
  const [{ getPlanByLead }, { effectivePrices }] = await Promise.all([import("./files"), import("./settings")]);
  const plan = await getPlanByLead(leadId);
  return plan ? planChecks(plan, await effectivePrices(plan.dealer_code)) : [...CHECK_KEYS];
}

/** Leads this process is on: the credit report must not start before the PAN is read. */
const running = new Set<string>();

/**
 * Start every required check that has not succeeded yet. Safe to call again.
 * `newLink`: replace the open DigiLocker link; it closes only once the new one
 * exists, so the PAN is never without a link and checked by number meanwhile.
 */
export async function runAutoVerification(leadId: string, opts: { callbackBase: string | null; newLink?: boolean }): Promise<AutoVerifyResult> {
  running.add(leadId);
  try {
    return await startEverything(leadId, opts);
  } finally {
    running.delete(leadId);
  }
}

async function startEverything(leadId: string, opts: { callbackBase: string | null; newLink?: boolean }): Promise<AutoVerifyResult> {
  const out: AutoVerifyResult = { ran: [], skipped: [], digilocker: null };
  const [lead] = await db.select({ pm: leads.payment_method }).from(leads).where(eq(leads.id, leadId)).limit(1);
  if (!isOtherFinance(lead?.pm)) return out;
  const [rows, checks] = await Promise.all([primaryRows(leadId), requiredChecksFor(leadId)]);

  // The link and the number checks do not wait for each other.
  const sendLink = async () => {
    // Aadhaar — DigiLocker link to the customer (no second session while one is live).
    if (!checks.includes("aadhaar")) {
      out.skipped.push({ type: "aadhaar", reason: "not required for this dealer" });
    } else if (succeeded(rows, "aadhaar")) {
      out.skipped.push({ type: "aadhaar", reason: "already verified" });
    } else {
      const live = await liveDigilocker(leadId);
      if (live && !opts.newLink) {
        out.digilocker = { url: live.short_url || live.digilocker_url, transactionId: live.id };
        out.skipped.push({ type: "aadhaar", reason: "link already sent" });
      } else if (!opts.callbackBase) {
        out.skipped.push({ type: "aadhaar", reason: "no public callback URL configured" });
      } else {
        try {
          const { executeDigilockerInitiate } = await import("@/lib/kyc/digilocker");
          const withPan = checks.includes("pan") && !succeeded(rows, "pan");
          const r = await executeDigilockerInitiate(leadId, { callbackBase: opts.callbackBase, notificationChannel: "sms", linkValidityHours: 48, stampCoupon: false, withPan });
          if (r.status < 300) {
            const fresh = await liveDigilocker(leadId);
            if (live && fresh && fresh.id !== live.id) await db.update(digilockerTransactions).set({ status: "expired", expires_at: new Date(), updated_at: new Date() }).where(and(eq(digilockerTransactions.id, live.id), inArray(digilockerTransactions.status, LIVE_DIGI)));
            out.digilocker = { url: fresh?.short_url || fresh?.digilocker_url || null, transactionId: fresh?.id ?? null };
            out.ran.push("aadhaar");
            if (fresh && out.digilocker.url) await tellAboutLink(leadId, { url: out.digilocker.url, docs: (await panSession(leadId)).route === "waiting" ? "Aadhaar and PAN" : "Aadhaar", expiresAt: fresh.expires_at ?? new Date(Date.now() + 48 * 3_600_000), sms: !!fresh.sms_delivered_at });
          } else {
            const msg = (r.body?.error as { message?: string } | undefined)?.message ?? `HTTP ${r.status}`;
            out.skipped.push({ type: "aadhaar", reason: msg });
          }
        } catch (err) {
          out.skipped.push({ type: "aadhaar", reason: err instanceof Error ? err.message : String(err) });
        }
      }
    }
  };
  // PAN comes through the same link, so it follows the link.
  const runs = await Promise.all([
    runDocChecks(leadId, checks.filter((c) => c !== "pan")),
    sendLink().then(() => runDocChecks(leadId, checks.filter((c) => c === "pan"))),
  ]);
  for (const r of runs) {
    out.ran.push(...r.ran);
    out.skipped.push(...r.skipped);
  }

  await chargeSucceededChecks(leadId);

  // Credit report (and the file's own state machine).
  try {
    const { afterConsentOrSubmit } = await import("./hooks");
    await afterConsentOrSubmit(leadId, "document");
  } catch {}

  await log(
    leadId,
    `Other/Self Finance · Verification started automatically on Submit (${out.ran.join(", ") || "nothing new"})`,
    { ran: out.ran, skipped: out.skipped },
  );
  return out;
}

/** A link is made (the SMS went with it): WhatsApp to the customer, a bell to the dealer. Never throws. */
export async function tellAboutLink(leadId: string, link: { url: string; docs: LinkDocs; expiresAt: Date | string; sms: boolean }): Promise<void> {
  try {
    const { getPlanByLead } = await import("./files");
    const plan = await getPlanByLead(leadId);
    if (!plan) return;
    const { sendLinkOnWhatsApp } = await import("./verification-link-wa");
    const whatsapp = await sendLinkOnWhatsApp(plan, { ...link, expiresAt: new Date(link.expiresAt) });
    const { notifyVerificationLink } = await import("./notify");
    await notifyVerificationLink(plan, link.docs, { sms: link.sms, whatsapp: whatsapp === "sent" });
  } catch (err) {
    console.error(`[other-finance] telling about the link of ${leadId} failed:`, err);
  }
}

/** Results already told by this process: the callback, the dealer's screen and the cron can all bring the same one. */
const told = new Set<string>();

/** The customer finished a link: dealer, Sales Head and CEO hear what it gave. Never throws. */
async function tellResult(leadId: string, once: string, docs: Array<"aadhaar" | "pan">): Promise<void> {
  if (told.has(once)) return;
  told.add(once);
  try {
    const { getPlanByLead } = await import("./files");
    const [plan, rows] = await Promise.all([getPlanByLead(leadId), primaryRows(leadId)]);
    if (!plan) return;
    const { notifyVerificationResult } = await import("./notify");
    const results = docs
      .filter((d) => rows.some((r) => r.type === d && (r.applicant ?? "primary") === "primary" && ["success", "failed", "awaiting_action"].includes(r.status ?? "")))
      .map((d) => ({ doc: d === "aadhaar" ? ("Aadhaar" as const) : ("PAN" as const), verified: succeeded(rows, d) }));
    await notifyVerificationResult(plan, results);
  } catch (err) {
    console.error(`[other-finance] telling the result of ${leadId} failed:`, err);
  }
}

/** The PAN came on its own link (kyc/pan-link.ts): the same steps as after the shared link. Never throws. */
export async function afterPanLink(leadId: string, once: string): Promise<void> {
  try {
    const [lead] = await db.select({ pm: leads.payment_method }).from(leads).where(eq(leads.id, leadId)).limit(1);
    if (!isOtherFinance(lead?.pm)) return;
    await chargeSucceededChecks(leadId);
    await retryReportAfterPan(leadId);
    const { refreshByLead } = await import("./files");
    await refreshByLead(leadId);
    await tellResult(leadId, once, ["pan"]);
  } catch (err) {
    console.error(`[other-finance] after the PAN link of ${leadId} failed:`, err);
  }
}

/** Files whose checks may still run: submitted, and not finished or turned down. */
const RESUME_STATUSES = ["checks_pending", "report_pending", "document_requested", "needs_decision", "approved"];

/**
 * Start whatever is still due on a submitted file: a check cut off by a restart,
 * one the provider did not answer, one whose number has arrived since. Cheap when
 * nothing is due — the dealer's screen calls it on every refresh. Never throws.
 */
export async function resumeChecks(leadId: string): Promise<void> {
  if (running.has(leadId)) return;
  running.add(leadId);
  try {
    const [{ getPlanByLead, getVerification }, { effectivePrices }] = await Promise.all([import("./files"), import("./settings")]);
    const plan = await getPlanByLead(leadId);
    if (!plan || !isSubmitted(plan) || !RESUME_STATUSES.includes(plan.status)) return;
    // Only what was agreed at Submit starts by itself. A PAN added later comes from
    // the customer's link (the dealer's "Send PAN link"), not from a paid check by number.
    const checks = checksAtSubmit(plan, await effectivePrices(plan.dealer_code));
    const r = await runDocChecks(leadId, checks);
    if (r.ran.length) {
      await chargeSucceededChecks(leadId);
      if (r.ran.includes("pan")) await retryReportAfterPan(leadId);
      await log(leadId, `Other/Self Finance · Checks run again automatically (${r.ran.join(", ")})`, { ran: r.ran, skipped: r.skipped });
    }
    // The credit report never started, or stopped half way, because the process did.
    const v = plan.status === "checks_pending" && checks.includes("credit_report") ? await getVerification(plan.id) : null;
    const { STALE_REPORT_MS } = await import("./credit-report");
    const old = (at: Date | string, ms: number) => Date.now() - new Date(at).getTime() > ms;
    const reportStuck = !!v && !["done", "failed"].includes(v.credit_report_status ?? "") && old(plan.updated_at, STALE_RUN_MS) && old(v.updated_at, v.credit_report_status === "running" ? STALE_REPORT_MS : STALE_RUN_MS);
    if (r.ran.length || reportStuck) {
      const { afterConsentOrSubmit } = await import("./hooks");
      await afterConsentOrSubmit(leadId, "document");
    } else if (plan.status === "needs_decision") {
      // Waiting for Aadhaar and PAN: the last one may have passed, or a reviewer accepted it.
      const { refreshByLead } = await import("./files");
      await refreshByLead(leadId);
    }
  } catch (err) {
    console.error(`[other-finance] resuming the checks of ${leadId} failed:`, err);
  } finally {
    running.delete(leadId);
  }
}

/** A submitted Other/Self Finance file with no good answer yet for this PAN / bank / RC check. */
export async function mayReuploadForCheck(leadId: string, type: string): Promise<boolean> {
  const { getPlanByLead } = await import("./files");
  const plan = await getPlanByLead(leadId);
  return !!plan && isSubmitted(plan) && RESUME_STATUSES.includes(plan.status) && (await canSendNewPhoto(leadId, type));
}

/** Resolves once the new photo is on file; reading it and the check go on behind. */
export async function rerunWithNewPhoto(leadId: string, type: string, file: { url: string; name: string; size: number; by: string }): Promise<void> {
  const docType = await resetForNewPhoto(leadId, type as DocCheck, file);
  void readNewPhoto(leadId, type as DocCheck, docType)
    .then(() => resumeChecks(leadId))
    .catch((err) => console.error(`[other-finance] ${type} check with a new photo for ${leadId} failed:`, err));
}

/** Cron task: the same for submitted files nobody has open. */
export async function resumeWaitingFiles(limit = 50): Promise<{ checked: number }> {
  const rows = await db
    .select({ lead_id: otherFinancePlans.lead_id })
    .from(otherFinancePlans)
    .where(and(inArray(otherFinancePlans.status, RESUME_STATUSES), isNotNull(otherFinancePlans.required_checks), gte(otherFinancePlans.updated_at, new Date(Date.now() - 7 * 86_400_000))))
    .orderBy(desc(otherFinancePlans.updated_at))
    .limit(limit);
  for (const r of rows) await resumeChecks(r.lead_id);
  return { checked: rows.length };
}

/** The credit report needs a PAN: one that failed before the PAN passed gets another go. */
async function retryReportAfterPan(leadId: string): Promise<void> {
  if (!(await panPassed(leadId))) return;
  await db
    .update(otherFinanceVerifications)
    .set({ credit_report_status: "not_run", credit_report_error: null, updated_at: new Date() })
    .where(and(eq(otherFinanceVerifications.lead_id, leadId), eq(otherFinanceVerifications.credit_report_status, "failed"), eq(otherFinanceVerifications.credit_report_mode, "auto")));
  const { afterConsentOrSubmit } = await import("./hooks");
  await afterConsentOrSubmit(leadId, "document");
}

/** Charge every primary check that has succeeded and is not paid yet (idempotent; step mode only). */
export async function chargeSucceededChecks(leadId: string): Promise<number> {
  let total = 0;
  try {
    const rows = await primaryRows(leadId);
    for (const t of ["aadhaar", "pan", "bank", "rc"]) {
      if (succeeded(rows, t)) total += await chargeVerificationOnce(leadId, t);
    }
  } catch (err) {
    console.error(`[other-finance] charging succeeded checks for ${leadId} failed:`, err);
  }
  return total;
}

/** Should a new DigiLocker link ask for the PAN too? Any finance kind, until the PAN is verified. */
export async function linkAsksForPan(leadId: string): Promise<boolean> {
  const [[lead], [pan]] = await Promise.all([
    db.select({ pm: leads.payment_method }).from(leads).where(eq(leads.id, leadId)).limit(1),
    db
      .select({ status: kycVerifications.status, action: kycVerifications.admin_action })
      .from(kycVerifications)
      .where(and(eq(kycVerifications.lead_id, leadId), eq(kycVerifications.verification_type, "pan"), eq(kycVerifications.applicant, "primary")))
      .orderBy(desc(kycVerifications.updated_at))
      .limit(1),
  ]);
  if (isOtherFinance(lead?.pm)) return (await requiredChecksFor(leadId)).includes("pan");
  return pan?.status !== "success" && pan?.action !== "accepted";
}

/** The customer allowed DigiLocker and the Aadhaar is in: take the PAN from the same session. Never throws. */
export async function panAfterDigilocker(leadId: string): Promise<void> {
  try {
    const [lead] = await db.select({ pm: leads.payment_method }).from(leads).where(eq(leads.id, leadId)).limit(1);
    if (!isOtherFinance(lead?.pm)) {
      await takePanFromDigilocker(leadId);
      return;
    }
    if ((await requiredChecksFor(leadId)).includes("pan") && (await runPanFromDigilocker(leadId))) {
      await chargeSucceededChecks(leadId);
      await retryReportAfterPan(leadId);
    }
  } catch (err) {
    console.error(`[kyc] PAN after DigiLocker for ${leadId} failed:`, err);
  }
}

/**
 * Fetch the Aadhaar result if the customer finished DigiLocker. Called by the
 * dealer's link card (every few seconds while open) and by the maintenance
 * cron. On a result: charge it, refresh the file.
 */
export async function pollDigilockerResult(leadId: string): Promise<{ status: string | null; aadhaar: string | null }> {
  const live = await liveDigilocker(leadId);
  if (live) {
    try {
      const { executeDigilockerStatus } = await import("@/lib/kyc/digilocker");
      const r = await executeDigilockerStatus(leadId, live.id);
      const fetched = (r.body?.data as { documentFetched?: boolean } | undefined)?.documentFetched === true;
      if (fetched) {
        await panAfterDigilocker(leadId);
        await tellResult(leadId, live.id, (await requiredChecksFor(leadId)).filter((c): c is "aadhaar" | "pan" => c === "aadhaar" || c === "pan"));
      }
    } catch (err) {
      console.error(`[other-finance] DigiLocker poll for ${leadId} failed:`, err);
    }
  }
  const rows = await primaryRows(leadId);
  const aadhaar = rows.find((r) => r.type === "aadhaar" && (r.applicant ?? "primary") === "primary")?.status ?? null;
  if (aadhaar === "success" || aadhaar === "failed") {
    if (aadhaar === "success") await chargeSucceededChecks(leadId);
    try {
      const { refreshByLead } = await import("./files");
      await refreshByLead(leadId);
    } catch {}
  }
  const [latest] = await db
    .select({ status: digilockerTransactions.status })
    .from(digilockerTransactions)
    .where(eq(digilockerTransactions.lead_id, leadId))
    .orderBy(desc(digilockerTransactions.created_at))
    .limit(1);
  return { status: latest?.status ?? null, aadhaar };
}

/** Cron task: every Other/Self Finance lead with a live DigiLocker session (≤ 48 h old). */
export async function pollPendingDigilockers(limit = 50): Promise<{ polled: number }> {
  const since = new Date(Date.now() - 48 * 3_600_000);
  const txns = await db
    .select({ lead_id: digilockerTransactions.lead_id, created_at: digilockerTransactions.created_at, pm: leads.payment_method })
    .from(digilockerTransactions)
    .innerJoin(leads, eq(leads.id, digilockerTransactions.lead_id))
    .where(inArray(digilockerTransactions.status, LIVE_DIGI))
    .orderBy(desc(digilockerTransactions.created_at))
    .limit(limit * 4);
  const leadIds = [...new Set(txns.filter((t) => isOtherFinance(t.pm) && t.created_at >= since).map((t) => t.lead_id))].slice(0, limit);
  for (const id of leadIds) await pollDigilockerResult(id);
  return { polled: leadIds.length };
}
