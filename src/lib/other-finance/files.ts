/**
 * Other Finance — the file (one per lead) and the step 3 → 6 state machine
 * (doc §2 rows 3–6, §3, §4.3).
 *
 *   checks_pending ──consent done──▶ doc checks
 *        │                              │
 *        │           wallet short ◀─────┼─────▶ waiting_wallet  (recharge → back here)
 *        │                              │
 *        │     auto report ─────────────┼─────▶ run report ──▶ needs_decision
 *        │     manual (Admin button) ───┴─────▶ report_pending ──▶ needs_decision
 *        ▼
 *   needs_decision ──Admin──▶ approved | document_requested | rejected
 *   approved ──plan + OTP + dispatch──▶ active ──last EMI──▶ closed
 *
 * `advanceFile` is idempotent: every caller (web consent routes, WhatsApp
 * finalize, recharge webhook, Admin button, the Admin list) may call it any
 * time; it only ever moves the file forward or leaves it where it is.
 */
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  kycDocumentSkips,
  kycDocuments,
  kycVerifications,
  leads,
  otherFinanceDealerConfigs,
  otherFinancePlans,
  otherFinanceVerifications,
} from "@/lib/db/schema";
import { askedDocs, customerDocLabelFor, getCustomerDocConfig } from "@/lib/kyc/customer-doc-config";
import { OfError, conflict, notFound } from "./errors";
import { identityOfLead } from "./identity";
import { identityMissing } from "./identity-rules";
import { notifyFileSubmitted, notifyNeedsDecision, notifyWalletShort } from "./notify";
import { effectivePrices, getDealerConfig, type DealerConfigRow, type EffectivePrices } from "./settings";
import { checksAfterSwitchOff, planChecks, type CheckKey } from "./rules";
import { canCover, getOrCreateDealerWallet, n } from "./wallet";

export type PlanRow = typeof otherFinancePlans.$inferSelect;
export type VerificationRow = typeof otherFinanceVerifications.$inferSelect;

export const OPEN_STATUSES = ["checks_pending", "waiting_wallet", "report_pending", "needs_decision", "document_requested", "approved", "active"] as const;
export const PRE_DECISION_STATUSES = ["checks_pending", "waiting_wallet", "report_pending", "document_requested"] as const;

export interface DocResult {
  doc_type: string;
  label: string;
  /** verified = the matching KYC verification card passed (or the document itself was marked verified). */
  status: "verified" | "ok" | "missing" | "skipped" | "failed" | "pending";
  reason?: string | null;
}

/** A doc counts as clean for auto-approval. */
export function docIsClean(d: DocResult): boolean {
  return d.status === "verified" || d.status === "ok" || d.status === "skipped";
}

/**
 * Customer doc key → the KYC verification card that proves it. A passed card
 * marks the document verified even when the file came in another way
 * (e.g. Aadhaar through DigiLocker has no front/back upload).
 */
const CARD_FOR_DOC: Record<string, string> = {
  aadhaar_front: "aadhaar",
  aadhaar_back: "aadhaar",
  pan_card: "pan",
  passport_photo: "face_match",
  cheque_1: "bank",
  rc_copy: "rc",
};

const CARD_PASSED = new Set(["success", "verified", "completed", "accepted", "approved"]);
const DOC_VERIFIED = new Set(["verified", "success", "approved", "accepted"]);

// ── Lookups ──────────────────────────────────────────────────────────────────

export async function getPlan(planId: string): Promise<PlanRow | null> {
  const [row] = await db.select().from(otherFinancePlans).where(eq(otherFinancePlans.id, planId)).limit(1);
  return row ?? null;
}

export async function getPlanByLead(leadId: string): Promise<PlanRow | null> {
  const [row] = await db.select().from(otherFinancePlans).where(eq(otherFinancePlans.lead_id, leadId)).limit(1);
  return row ?? null;
}

export async function requirePlan(planId: string): Promise<PlanRow> {
  const p = await getPlan(planId);
  if (!p) throw notFound("Other/Self Finance file");
  return p;
}

export async function getVerification(planId: string): Promise<VerificationRow | null> {
  const [row] = await db.select().from(otherFinanceVerifications).where(eq(otherFinanceVerifications.plan_id, planId)).limit(1);
  return row ?? null;
}

/** The dealer may use Other Finance (per-dealer switch, doc §9.2). */
export async function dealerEnabled(dealerCode: string): Promise<boolean> {
  const [row] = await db
    .select({ enabled: otherFinanceDealerConfigs.enabled })
    .from(otherFinanceDealerConfigs)
    .where(eq(otherFinanceDealerConfigs.dealer_code, dealerCode))
    .limit(1);
  return !!row?.enabled;
}

async function nextFileNo(): Promise<string> {
  const [row] = await db.execute<{ n: string }>(sql`SELECT nextval('other_finance_file_seq')::text AS n`);
  const seq = Number((row as { n?: string } | undefined)?.n ?? 0);
  return `OF-${new Date().getFullYear()}-${String(seq).padStart(5, "0")}`;
}

// ── Open ─────────────────────────────────────────────────────────────────────

export interface OpenFileArgs {
  leadId: string;
  dealerCode: string;
  channel: "web" | "whatsapp";
  createdBy?: string | null;
}

/**
 * Step 1: the dealer picked "Other Finance". One file per lead — a second call
 * returns the existing row. Refused when the dealer is not enabled.
 */
export async function openFile(args: OpenFileArgs): Promise<PlanRow> {
  const existing = await getPlanByLead(args.leadId);
  if (existing) return existing;
  const cfg = await getDealerConfig(args.dealerCode);
  if (!cfg.enabled) throw new OfError("Other/Self Finance is not enabled for this dealer. Ask iTarang to switch it on.", 403, "dealer_not_enabled");

  const fileNo = await nextFileNo();
  // E-408 — stamp the dealer's current charge mode (re-stamped at Submit while nothing is charged).
  const { effectivePrices } = await import("./settings");
  const chargeMode = (await effectivePrices(args.dealerCode, cfg)).charge_mode;
  const [plan] = await db
    .insert(otherFinancePlans)
    .values({
      file_no: fileNo,
      lead_id: args.leadId,
      dealer_code: args.dealerCode,
      status: "checks_pending",
      channel: args.channel,
      charge_mode: chargeMode,
      created_by: args.createdBy ?? null,
    })
    .onConflictDoNothing({ target: otherFinancePlans.lead_id })
    .returning();
  const row = plan ?? (await getPlanByLead(args.leadId));
  if (!row) throw new OfError("Could not open the file", 500, "open_failed");
  await db
    .insert(otherFinanceVerifications)
    .values({ plan_id: row.id, lead_id: args.leadId, credit_report_mode: cfg.auto_credit_report ? "auto" : "manual" })
    .onConflictDoNothing({ target: otherFinanceVerifications.plan_id });
  return row;
}

// ── Document checks ──────────────────────────────────────────────────────────

/** Required list (dealer override or the global customer KYC list) vs what the lead has. */
export async function computeDocResults(leadId: string, cfg?: DealerConfigRow | null, checks?: CheckKey[]): Promise<DocResult[]> {
  const required =
    Array.isArray(cfg?.required_docs) && (cfg!.required_docs as unknown[]).length > 0
      ? (cfg!.required_docs as string[])
      : askedDocs(await getCustomerDocConfig());
  const [docs, skips, cards] = await Promise.all([
    db
      .select({
        doc_type: kycDocuments.doc_type,
        file_url: kycDocuments.file_url,
        verification_status: kycDocuments.verification_status,
        failed_reason: kycDocuments.failed_reason,
        doc_for: kycDocuments.doc_for,
        uploaded_at: kycDocuments.uploaded_at,
      })
      .from(kycDocuments)
      .where(eq(kycDocuments.lead_id, leadId))
      .orderBy(desc(kycDocuments.uploaded_at)),
    db
      .select({ doc_type: kycDocumentSkips.doc_type, reason: kycDocumentSkips.reason })
      .from(kycDocumentSkips)
      .where(and(eq(kycDocumentSkips.lead_id, leadId), eq(kycDocumentSkips.doc_for, "customer"), isNull(kycDocumentSkips.cleared_at)))
      .catch(() => [] as Array<{ doc_type: string; reason: string | null }>),
    db
      .select({
        type: kycVerifications.verification_type,
        status: kycVerifications.status,
        admin_action: kycVerifications.admin_action,
        failed_reason: kycVerifications.failed_reason,
      })
      .from(kycVerifications)
      .where(and(eq(kycVerifications.lead_id, leadId), sql`coalesce(${kycVerifications.applicant}, 'primary') = 'primary'`))
      .orderBy(desc(kycVerifications.updated_at))
      .catch(() => [] as Array<{ type: string; status: string | null; admin_action: string | null; failed_reason: string | null }>),
  ]);
  // Latest row per card type. Passed = provider success or an Admin / system accept;
  // a human reject wins over an older success because rows are newest-first.
  const cardState = new Map<string, { passed: boolean; rejected: boolean; reason: string | null }>();
  for (const c of cards) {
    if (cardState.has(c.type)) continue;
    const action = (c.admin_action ?? "").toLowerCase();
    const st = (c.status ?? "").toLowerCase();
    cardState.set(c.type, {
      passed: action === "accepted" || (action !== "rejected" && CARD_PASSED.has(st)),
      rejected: action === "rejected",
      reason: c.failed_reason ?? null,
    });
  }
  const byType = new Map<string, (typeof docs)[number]>();
  for (const d of docs) {
    if ((d.doc_for ?? "customer") !== "customer" && d.doc_for !== null) continue;
    if (!byType.has(d.doc_type)) byType.set(d.doc_type, d);
  }
  const skipped = new Map(skips.map((s) => [s.doc_type, s.reason]));
  return required.map((key) => {
    const d = byType.get(key);
    const label = customerDocLabelFor(key);
    const cardType = CARD_FOR_DOC[key];
    const card = cardType ? cardState.get(cardType) : undefined;
    if (card?.rejected) return { doc_type: key, label, status: "failed", reason: card.reason ?? "Verification card rejected" };
    if (card?.passed) return { doc_type: key, label, status: "verified", reason: null };
    if (!d || !d.file_url) {
      if (skipped.has(key)) return { doc_type: key, label, status: "skipped", reason: skipped.get(key) ?? null };
      return { doc_type: key, label, status: "missing" };
    }
    const vs = (d.verification_status ?? "").toLowerCase();
    if (vs === "failed" || vs === "rejected") return { doc_type: key, label, status: "failed", reason: d.failed_reason ?? null };
    if (DOC_VERIFIED.has(vs)) return { doc_type: key, label, status: "verified" };
    // E-409 — no check will ever run on this document, so "received" is its final state.
    if (checks && cardType && cardType !== "face_match" && !checks.includes(cardType as CheckKey)) return { doc_type: key, label, status: "ok" };
    if (vs === "pending" || vs === "" || vs === "processing") return { doc_type: key, label, status: "pending" };
    return { doc_type: key, label, status: "ok" };
  });
}

// ── Advance ──────────────────────────────────────────────────────────────────

export interface AdvanceResult {
  plan: PlanRow;
  verification: VerificationRow | null;
  stage:
    | "not_open"
    | "waiting_consent"
    | "waiting_wallet"
    | "report_pending"
    | "report_ran"
    | "report_failed"
    | "needs_decision"
    | "no_change";
  message?: string;
}

interface Ctx {
  plan: PlanRow;
  verification: VerificationRow;
  cfg: DealerConfigRow;
  prices: EffectivePrices;
}

async function loadCtx(planId: string): Promise<Ctx> {
  const plan = await requirePlan(planId);
  let verification = await getVerification(planId);
  const cfg = await getDealerConfig(plan.dealer_code);
  if (!verification) {
    await db
      .insert(otherFinanceVerifications)
      .values({ plan_id: plan.id, lead_id: plan.lead_id, credit_report_mode: cfg.auto_credit_report ? "auto" : "manual" })
      .onConflictDoNothing({ target: otherFinanceVerifications.plan_id });
    verification = (await getVerification(planId))!;
  }
  const prices = await effectivePrices(plan.dealer_code, cfg);
  return { plan, verification, cfg, prices };
}

async function setPlanStatus(planId: string, status: string, extra: Partial<PlanRow> = {}) {
  await db
    .update(otherFinancePlans)
    .set({ status, updated_at: new Date(), ...extra })
    .where(eq(otherFinancePlans.id, planId));
}

async function patchVerification(planId: string, patch: Partial<VerificationRow>) {
  await db
    .update(otherFinanceVerifications)
    .set({ ...patch, updated_at: new Date() })
    .where(eq(otherFinanceVerifications.plan_id, planId));
}

/**
 * Move the file as far as it can go without a human. Safe to call repeatedly.
 * `trigger` only changes the wording of the first notification.
 */
export async function advanceFile(planId: string, opts: { trigger?: "consent" | "recharge" | "admin" | "document" | "poll" } = {}): Promise<AdvanceResult> {
  const ctx = await loadCtx(planId);
  const { plan, cfg, prices } = ctx;
  let { verification } = ctx;
  const checks = planChecks(plan, prices);

  // Waiting on a decision: documents uploaded / cards passed after the report
  // ran must still show up, and a now-clean file approves itself.
  if (plan.status === "needs_decision") {
    const docResults = await computeDocResults(plan.lead_id, cfg, checks);
    await patchVerification(plan.id, { doc_results: docResults });
    const v = (await getVerification(plan.id))!;
    const auto = await tryAutoApprove(plan, v, prices);
    if (auto) return auto;
    return { plan, verification: v, stage: "no_change" };
  }

  if (!(PRE_DECISION_STATUSES as readonly string[]).includes(plan.status)) {
    return { plan, verification, stage: "no_change" };
  }

  // Gate 1 — consent (web OTP / signed consent, or the WhatsApp consent step).
  const { isConsentCompleted } = await import("@/lib/kyc/admin-workflow");
  if (!(await isConsentCompleted(plan.lead_id))) {
    return { plan, verification, stage: "waiting_consent", message: "Customer consent is not complete yet." };
  }

  // Gate 2 — document results (always refreshed; free).
  const docResults = await computeDocResults(plan.lead_id, cfg, checks);
  await patchVerification(plan.id, { doc_results: docResults });
  const firstPass = !verification.results_ready_at && verification.credit_report_runs === 0 && plan.status === "checks_pending";
  if (firstPass && opts.trigger !== "poll") {
    void notifyFileSubmitted(plan, { mode: verification.credit_report_mode === "manual" ? "manual" : "auto" });
  }

  // Credit report already done → straight to decision.
  if (verification.credit_report_status === "done") {
    return finishToDecision(plan, verification, cfg, prices);
  }

  // Document re-check after "Ask for a document": the report already ran (or
  // was never going to run automatically) — surface to Admin again, free.
  if (plan.status === "document_requested") {
    const stillMissing = docResults.some((d) => d.status === "missing");
    if (stillMissing) return { plan, verification, stage: "no_change", message: "Requested document not uploaded yet." };
    return finishToDecision(plan, verification, cfg, prices);
  }

  // E-409 — the Sales Head switched the credit report off for this dealer: the
  // file goes to the dealer once it is submitted (fee taken) and the Aadhaar
  // check, when required, has answered. PAN / Bank / RC have already run by then.
  if (!checks.includes("credit_report")) {
    const { fullFileFeeDue, isSubmitted } = await import("./verification-charge");
    if (!isSubmitted(plan) || fullFileFeeDue(plan, prices)) {
      return { plan, verification, stage: "no_change", message: "Waiting for KYC Submit." };
    }
    if (checks.includes("aadhaar") && !(await aadhaarAnswered(plan.lead_id))) {
      return { plan, verification, stage: "no_change", message: "Waiting for the customer to finish the Aadhaar (DigiLocker) link." };
    }
    return finishToDecision(plan, verification, cfg, prices);
  }

  // The pull failed but the score was then pulled by hand on the KYC review page.
  if (verification.credit_report_status === "failed") {
    const { fullFileFeeDue, isSubmitted } = await import("./verification-charge");
    if (isSubmitted(plan) && !fullFileFeeDue(plan, prices)) {
      const { adoptManualReport } = await import("./credit-report");
      if (await adoptManualReport(plan, verification, cfg, prices)) {
        return { plan: await requirePlan(plan.id), verification: await getVerification(plan.id), stage: "report_ran" };
      }
    }
  }

  // Gate 3 — manual mode: the Admin button runs the report (doc §3.2).
  if (verification.credit_report_mode === "manual") {
    if (plan.status !== "report_pending") await setPlanStatus(plan.id, "report_pending");
    const fresh = await requirePlan(plan.id);
    return { plan: fresh, verification, stage: "report_pending", message: "Waiting for Admin / Sales Head to run the credit report." };
  }

  // A failed automatic pull is NOT retried by consent / recharge / poll
  // triggers (the failure was the bureau, not money) — Admin / Sales Head
  // re-runs it from the button (trigger "admin"), with a reason if needed.
  if (verification.credit_report_status === "failed" && opts.trigger !== "admin") {
    if (plan.status !== "report_pending") await setPlanStatus(plan.id, "report_pending");
    const fresh = await requirePlan(plan.id);
    return { plan: fresh, verification, stage: "report_failed", message: verification.credit_report_error ?? "Last credit pull failed — run it again from the Admin button." };
  }

  // Gate 4 — wallet must cover the processing charge before the report runs.
  // E-408: a full-file file is paid once at KYC Submit — no report before that,
  // and nothing more to cover after it.
  const { fullFileFeeDue, isFullFilePlan } = await import("./verification-charge");
  const fullFile = isFullFilePlan(plan);
  if (fullFileFeeDue(plan, prices)) {
    return { plan, verification, stage: "no_change", message: "Waiting for KYC Submit — the one-time file fee is taken then." };
  }
  const alreadyCharged = fullFile || !!plan.processing_charge_ledger_id;
  if (!alreadyCharged) {
    const cover = await canCover(plan.dealer_code, prices.processing_charge);
    if (!cover.ok) {
      const wasWaiting = plan.status === "waiting_wallet";
      await setPlanStatus(plan.id, "waiting_wallet");
      await patchVerification(plan.id, { credit_report_status: "waiting_wallet" });
      if (!wasWaiting) {
        void notifyWalletShort(plan, cover.balance, prices.processing_charge);
        const { logFileStep } = await import("./tracking");
        await logFileStep(plan.lead_id, `Waiting for the dealer's wallet recharge — balance ₹${cover.balance}, needed ₹${prices.processing_charge}`);
      }
      const fresh = await requirePlan(plan.id);
      verification = (await getVerification(plan.id))!;
      return { plan: fresh, verification, stage: "waiting_wallet", message: `Wallet ${n(cover.balance)} < ${prices.processing_charge}` };
    }
  }

  // Gate 5 — run it.
  const { runCreditReport } = await import("./credit-report");
  const r = await runCreditReport(plan.id, { by: null, byName: "System", mode: "auto" });
  const fresh = await requirePlan(plan.id);
  verification = (await getVerification(plan.id))!;
  if (!r.ok) return { plan: fresh, verification, stage: "report_failed", message: r.error };
  return { plan: fresh, verification, stage: fresh.status === "needs_decision" ? "needs_decision" : "report_ran" };
}

/** Results are in → shared with the dealer straight away (9 Dec: no approval step). */
export async function finishToDecision(plan: PlanRow, verification: VerificationRow, cfg: DealerConfigRow, prices: EffectivePrices): Promise<AdvanceResult> {
  const now = new Date();
  const wasDeciding = plan.status === "needs_decision";
  // Fresh document view — the report may have run long after the last check.
  const docResults = await computeDocResults(plan.lead_id, cfg, planChecks(plan, prices));
  await patchVerification(plan.id, { doc_results: docResults });
  if (!wasDeciding) {
    await setPlanStatus(plan.id, "needs_decision");
    await patchVerification(plan.id, { results_ready_at: verification.results_ready_at ?? now });
  }
  const fresh = await requirePlan(plan.id);
  const v = (await getVerification(plan.id))!;

  const auto = await tryAutoApprove(fresh, v, prices);
  if (auto) return auto;
  if (!wasDeciding) void notifyNeedsDecision(fresh, v.credit_score ?? null);
  return { plan: fresh, verification: v, stage: "needs_decision" };
}

/**
 * 9 Dec 2026 — no iTarang approval step for Other/Self Finance: once the
 * results are in (credit report done, documents checked) they go straight to
 * the dealer, who lends on his own judgment. (31 Dec 2026: Aadhaar and PAN must
 * both be verified first.) The file is released as
 * "approved" by System with a summary of what was found, whatever the score or
 * the document results — the dealer sees every check on his file page.
 * (Replaces the 8 Dec auto-approve, which held low-score / failed-document
 * files for an Admin / Sales Head decision.)
 */
async function tryAutoApprove(plan: PlanRow, v: VerificationRow, prices: EffectivePrices): Promise<AdvanceResult | null> {
  if (plan.status !== "needs_decision" || v.decision) return null;
  // 31 Dec 2026 — the plan opens only once Aadhaar and PAN are both verified. The
  // file waits here; the customer's link (or a reviewer's Accept) moves it on.
  const waitsFor = identityMissing(await identityOfLead(plan.lead_id));
  if (waitsFor) return { plan, verification: v, stage: "needs_decision", message: `Waiting for ${waitsFor} verification.` };
  const scoreText =
    !planChecks(plan, prices).includes("credit_report")
      ? "credit report not required"
      : v.credit_score == null
      ? "no credit score"
      : `score ${v.credit_score}${v.credit_score < prices.min_credit_score ? ` (below the usual ${prices.min_credit_score})` : ""}`;
  const { decideFile } = await import("./decision");
  try {
    await decideFile(plan.id, {
      decision: "approved",
      reason: `Verification results shared with the dealer: ${scoreText}. Document checks show under Verification checks.`,
      by: null,
      byName: "System",
    });
  } catch (err) {
    // A concurrent caller already released it — fine, read what is there.
    console.warn("[other-finance] release to dealer skipped:", err instanceof Error ? err.message : err);
  }
  const fresh = await requirePlan(plan.id);
  return { plan: fresh, verification: await getVerification(plan.id), stage: "needs_decision", message: "Shared with the dealer" };
}

/** The Aadhaar check has a result (passed, failed, or decided by hand). */
async function aadhaarAnswered(leadId: string): Promise<boolean> {
  const rows = await db
    .select({ status: kycVerifications.status, admin_action: kycVerifications.admin_action })
    .from(kycVerifications)
    .where(and(eq(kycVerifications.lead_id, leadId), eq(kycVerifications.verification_type, "aadhaar"), sql`coalesce(${kycVerifications.applicant}, 'primary') = 'primary'`));
  return rows.some((r) => !!r.admin_action || r.status === "failed" || CARD_PASSED.has((r.status ?? "").toLowerCase()));
}

/** Re-check one lead's file after a document upload / card result. Never throws. */
export async function refreshByLead(leadId: string): Promise<void> {
  try {
    const plan = await getPlanByLead(leadId);
    if (!plan) return;
    // E-409 — a submitted file without a credit report waits here for its Aadhaar result.
    const waitingForAadhaar = plan.status === "checks_pending" && Array.isArray(plan.required_checks) && !plan.required_checks.includes("credit_report");
    // A failed pull may have been replaced by one run by hand (never pulls again by itself).
    const reportFailed = plan.status === "report_pending";
    if (plan.status !== "needs_decision" && !waitingForAadhaar && !reportFailed) return;
    await advanceFile(plan.id, { trigger: "document" });
  } catch (err) {
    console.error("[other-finance] refresh after document failed:", err);
  }
}

/**
 * After the Sales Head saved a dealer's checks: files already submitted and still
 * waiting drop the checks that are now off, and move on when nothing else holds
 * them. Files already with the dealer are not touched. Returns how many were released.
 */
export async function applyChecksToWaitingFiles(dealerCode: string): Promise<{ changed: number; released: number }> {
  const out = { changed: 0, released: 0 };
  const { checks } = await effectivePrices(dealerCode);
  for (const plan of await plansForDealer(dealerCode, PRE_DECISION_STATUSES)) {
    try {
      const left = checksAfterSwitchOff(plan, checks);
      if (!left && plan.status !== "report_pending") continue;
      if (left) {
        // No credit report any more: the file no longer waits for the report or its money.
        const reportDropped = !left.includes("credit_report") && ["report_pending", "waiting_wallet"].includes(plan.status);
        const updated = await db
          .update(otherFinancePlans)
          .set({ required_checks: left, updated_at: new Date(), ...(reportDropped ? { status: "checks_pending" } : {}) })
          .where(and(eq(otherFinancePlans.id, plan.id), eq(otherFinancePlans.status, plan.status)))
          .returning({ id: otherFinancePlans.id });
        if (!updated.length) continue; // moved on in the meantime
        out.changed += 1;
      }
      if (plan.status === "document_requested") continue; // iTarang asked for a document: only the upload moves it
      const r = await advanceFile(plan.id, { trigger: "poll" });
      if (r.plan.status === "approved") out.released += 1;
    } catch (err) {
      console.error("[other-finance] applying the dealer's checks failed:", plan.id, err);
    }
  }
  return out;
}

/** After a recharge: every file of the dealer that was waiting on the wallet. */
export async function advanceWaitingFiles(dealerCode: string): Promise<AdvanceResult[]> {
  const rows = await db
    .select({ id: otherFinancePlans.id })
    .from(otherFinancePlans)
    .where(and(eq(otherFinancePlans.dealer_code, dealerCode), eq(otherFinancePlans.status, "waiting_wallet")))
    .orderBy(otherFinancePlans.created_at);
  const out: AdvanceResult[] = [];
  for (const r of rows) {
    try {
      // E-409 — a file submitted on WhatsApp with a short wallet starts its checks (and pays) now.
      const { resumeSubmit } = await import("./submit");
      const resumed = await resumeSubmit(r.id);
      if (resumed) {
        if (resumed === "started") out.push({ plan: await requirePlan(r.id), verification: null, stage: "no_change", message: "Checks started" });
        continue;
      }
      out.push(await advanceFile(r.id, { trigger: "recharge" }));
    } catch (err) {
      console.error("[other-finance] advance after recharge failed:", r.id, err);
    }
  }
  return out;
}

/** Called by the consent-completion routes and WhatsApp finalize. No-op when the lead has no OF file. */
export async function advanceByLead(leadId: string, trigger: "consent" | "document" = "consent"): Promise<AdvanceResult | null> {
  const plan = await getPlanByLead(leadId);
  if (!plan) return null;
  return advanceFile(plan.id, { trigger });
}

/** Lead → dealer code + customer bits for file rows. */
export async function leadSummary(leadId: string) {
  const [lead] = await db
    .select({
      id: leads.id,
      dealer_id: leads.dealer_id,
      full_name: leads.full_name,
      owner_name: leads.owner_name,
      phone: leads.phone,
      mobile: leads.mobile,
      reference_id: leads.reference_id,
      payment_method: leads.payment_method,
      city: leads.city,
      kyc_status: leads.kyc_status,
    })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);
  if (!lead) return null;
  return {
    ...lead,
    customer_name: (lead.full_name || lead.owner_name || "").trim() || null,
    customer_phone: lead.phone || lead.mobile || null,
  };
}

/** Admin "Open" needs the plan + verification + wallet in one go. */
export async function planWithContext(planId: string) {
  const plan = await requirePlan(planId);
  const [verification, lead, wallet, prices, cfg] = await Promise.all([
    getVerification(planId),
    leadSummary(plan.lead_id),
    getOrCreateDealerWallet(plan.dealer_code),
    effectivePrices(plan.dealer_code),
    getDealerConfig(plan.dealer_code),
  ]);
  return { plan, verification, lead, wallet_balance: n(wallet.balance), prices, config: cfg };
}

/** Guard used by routes that act on one dealer's file. */
export function assertPlanDealer(plan: PlanRow, dealerCode: string | null) {
  if (!dealerCode || plan.dealer_code !== dealerCode) throw conflict("This file belongs to another dealer");
}

export async function plansForDealer(dealerCode: string, statuses?: readonly string[]) {
  const where = [eq(otherFinancePlans.dealer_code, dealerCode)];
  if (statuses?.length) where.push(inArray(otherFinancePlans.status, [...statuses]));
  return db
    .select()
    .from(otherFinancePlans)
    .where(and(...where))
    .orderBy(desc(otherFinancePlans.created_at));
}
