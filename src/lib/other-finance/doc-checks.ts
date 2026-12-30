/**
 * Other/Self Finance — runs the PAN / bank / RC checks on their own (30 Dec 2026).
 *
 *   1. find the numbers: typed on the lead, else read from the uploaded photo;
 *   2. run the checks side by side, each claimed first so it never runs twice;
 *   3. a missing number is SAID on the row (it used to stay "Pending" for ever);
 *   4. a provider that did not answer is tried again (check-rules.ts).
 *
 * PAN comes from the customer's DigiLocker, through the same link as Aadhaar.
 * The number is checked with the PAN service only when DigiLocker cannot give it.
 *
 * Charging and moving the file on stay with the callers (auto-verify.ts).
 */
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { panLinkLive, panLinkOf } from "@/lib/kyc/pan-link-rules";
import { db } from "@/lib/db";
import { digilockerTransactions, kycDocuments, kycVerifications, leads, personalDetails } from "@/lib/db/schema";
import { isPan } from "@/lib/kyc/panMask";
import { DOC_CHECKS, hasInput, isTransientAnswer, missingReason, nextStep, panDetailsOf, panFileOf, panRoute, STALE_RUN_MS, type PanRoute, type CheckInputs, type CheckRow, type DocCheck } from "./check-rules";
import type { CheckKey } from "./rules";

/** The uploaded documents that carry each number, best first. */
export const DOCS_FOR_CHECK: Record<DocCheck, string[]> = { pan: ["pan_card"], bank: ["cheque_1", "bank_statement"], rc: ["rc_copy"] };

/** Marks a PAN the dealer sent a new photo for: checked by number, not left waiting for DigiLocker. */
const DEALER_UPLOAD = "dealer_upload";
const VIA_DIGILOCKER = "decentro_digilocker";

type Row = CheckRow & { id: string; api_provider: string | null };
export interface ChecksRun {
  ran: string[];
  skipped: Array<{ type: string; reason: string }>;
}

const isDocCheck = (t: string): t is DocCheck => (DOC_CHECKS as readonly string[]).includes(t);
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const primaryRow = (leadId: string, type: DocCheck) =>
  and(eq(kycVerifications.lead_id, leadId), eq(kycVerifications.verification_type, type), eq(kycVerifications.applicant, "primary"));

async function rowFor(leadId: string, type: DocCheck): Promise<Row | null> {
  const [r] = await db
    .select({
      id: kycVerifications.id,
      status: kycVerifications.status,
      api_provider: kycVerifications.api_provider,
      admin_action: kycVerifications.admin_action,
      retry_count: kycVerifications.retry_count,
      updated_at: kycVerifications.updated_at,
      api_request: kycVerifications.api_request,
      api_response: kycVerifications.api_response,
    })
    .from(kycVerifications)
    .where(primaryRow(leadId, type))
    .orderBy(desc(kycVerifications.updated_at))
    .limit(1);
  return r ?? null;
}

async function typedInputs(leadId: string): Promise<CheckInputs> {
  const [[pd], [lead]] = await Promise.all([
    db
      .select({ pan: personalDetails.pan_no, account: personalDetails.bank_account_number, ifsc: personalDetails.bank_ifsc, rc: personalDetails.vehicle_rc })
      .from(personalDetails)
      .where(eq(personalDetails.lead_id, leadId))
      .limit(1),
    db.select({ rc: leads.vehicle_rc, draft: leads.kyc_draft_data }).from(leads).where(eq(leads.id, leadId)).limit(1),
  ]);
  const draftPan = text((lead?.draft as { borrowerForm?: { pan_no?: unknown } } | null)?.borrowerForm?.pan_no);
  return {
    pan: text(pd?.pan) || (isPan(draftPan) ? draftPan.toUpperCase() : null),
    account: text(pd?.account) || null,
    ifsc: text(pd?.ifsc) || null,
    rc: text(pd?.rc) || text(lead?.rc) || null,
  };
}

async function uploadedDocs(leadId: string): Promise<Set<string>> {
  const docs = await db
    .select({ type: kycDocuments.doc_type })
    .from(kycDocuments)
    .where(and(eq(kycDocuments.lead_id, leadId), eq(kycDocuments.doc_for, "customer"), isNotNull(kycDocuments.file_url)));
  return new Set(docs.map((d) => d.type));
}

/** One row before the photos are read side by side, or each reader would add its own. */
async function ensurePersonalDetails(leadId: string): Promise<void> {
  await db.execute(sql`INSERT INTO personal_details (id, lead_id) SELECT ${crypto.randomUUID()}, ${leadId} WHERE NOT EXISTS (SELECT 1 FROM personal_details WHERE lead_id = ${leadId})`);
}

async function savePan(leadId: string, pan: string): Promise<void> {
  await ensurePersonalDetails(leadId);
  await db.update(personalDetails).set({ pan_no: pan }).where(eq(personalDetails.lead_id, leadId));
}

/** Read the numbers for one check from its photo(s). Saved on personal_details by runKycOcr. */
export async function readFromPhoto(leadId: string, type: DocCheck, uploaded: Set<string>): Promise<void> {
  const { runKycOcr } = await import("@/lib/kyc/ocr-extract");
  for (const docType of DOCS_FOR_CHECK[type].filter((d) => uploaded.has(d))) {
    const r = await runKycOcr(leadId, { docType, docFor: "customer" });
    if (!r.success) console.warn(`[other-finance/checks] ${leadId}: ${docType} could not be read: ${r.error}`);
    if (hasInput(type, await typedInputs(leadId))) return;
  }
}

/** Take the check for this process. False = somebody else has it. */
async function claim(leadId: string, type: DocCheck, row: Row | null): Promise<boolean> {
  const now = new Date();
  if (!row) {
    const made = await db
      .insert(kycVerifications)
      .values({
        id: `KYCVER-OF-${leadId}-${type}`,
        lead_id: leadId,
        verification_type: type,
        applicant: "primary",
        status: "in_progress",
        api_provider: "decentro",
        retry_count: 1,
        submitted_at: now,
        created_at: now,
        updated_at: now,
      })
      .onConflictDoNothing({ target: kycVerifications.id })
      .returning({ id: kycVerifications.id });
    return made.length > 0;
  }
  const status = row.status;
  const taken = await db
    .update(kycVerifications)
    .set({ status: "in_progress", failed_reason: null, retry_count: status === "failed" || status === "in_progress" ? (row.retry_count ?? 0) + 1 : 1, updated_at: now })
    .where(
      and(
        eq(kycVerifications.id, row.id),
        sql`${kycVerifications.status} IS NOT DISTINCT FROM ${status}`,
        status === "in_progress" ? sql`${kycVerifications.updated_at} < ${new Date(now.getTime() - STALE_RUN_MS).toISOString()}::timestamptz` : undefined,
      ),
    )
    .returning({ id: kycVerifications.id });
  return taken.length > 0;
}

async function close(leadId: string, type: DocCheck, status: "failed" | "awaiting_action", reason: string, response: Record<string, unknown>) {
  const now = new Date();
  await db
    .update(kycVerifications)
    .set({ status, failed_reason: reason, api_response: response, completed_at: status === "failed" ? now : null, updated_at: now })
    .where(primaryRow(leadId, type));
}

/** The latest DigiLocker link of the customer, and whether it brings the PAN. */
export async function panSession(leadId: string): Promise<{ route: PanRoute; txnId: string | null; decentroTxnId: string | null; fetchedAt: Date | null }> {
  const [[txn], [aadhaar]] = await Promise.all([
    db
      .select({ id: digilockerTransactions.id, decentro: digilockerTransactions.decentro_txn_id, status: digilockerTransactions.status, expires_at: digilockerTransactions.expires_at, updated_at: digilockerTransactions.updated_at })
      .from(digilockerTransactions)
      .where(eq(digilockerTransactions.lead_id, leadId))
      .orderBy(desc(digilockerTransactions.created_at))
      .limit(1),
    db
      .select({ request: kycVerifications.api_request })
      .from(kycVerifications)
      .where(and(eq(kycVerifications.lead_id, leadId), eq(kycVerifications.verification_type, "aadhaar"), eq(kycVerifications.applicant, "primary")))
      .orderBy(desc(kycVerifications.updated_at))
      .limit(1),
  ]);
  const withPan = (aadhaar?.request as { with_pan?: unknown } | null | undefined)?.with_pan;
  return { route: panRoute(txn, withPan, new Date()), txnId: txn?.id ?? null, decentroTxnId: txn?.decentro ?? null, fetchedAt: txn ? new Date(txn.updated_at) : null };
}

/** Is this PAN waiting for the customer, like Aadhaar? */
export function panWaits(route: PanRoute, provider: string | null | undefined): boolean {
  return route === "waiting" && provider !== DEALER_UPLOAD;
}

/** The PAN is on its way through DigiLocker. The credit report still needs a number now, so read it. */
async function leavePanToDigilocker(leadId: string, row: Row | null): Promise<void> {
  if (row?.status === "initiating" && row.api_provider === VIA_DIGILOCKER) return;
  await ensurePersonalDetails(leadId);
  let { pan } = await typedInputs(leadId);
  if (!pan) {
    await readFromPhoto(leadId, "pan", await uploadedDocs(leadId));
    pan = (await typedInputs(leadId)).pan;
  }
  if (pan) await savePan(leadId, pan);
  const now = new Date();
  const fields = { status: "initiating", api_provider: VIA_DIGILOCKER, failed_reason: null, api_response: null, retry_count: 0, completed_at: null, updated_at: now };
  if (row) {
    await db.update(kycVerifications).set(fields).where(and(eq(kycVerifications.id, row.id), sql`${kycVerifications.status} IS NOT DISTINCT FROM ${row.status}`));
  } else {
    await db
      .insert(kycVerifications)
      .values({ id: `KYCVER-OF-${leadId}-pan`, lead_id: leadId, verification_type: "pan", applicant: "primary", submitted_at: now, created_at: now, ...fields })
      .onConflictDoNothing({ target: kycVerifications.id });
  }
}

/** Read the PAN card from the customer's DigiLocker. Null = it is not there, or could not be read. */
export async function readDigilockerPan(decentroTxnId: string): Promise<{ pan: string | null; answer: Record<string, unknown> | null }> {
  try {
    const { digilockerIssuedFiles, digilockerPanData } = await import("@/lib/decentro");
    const file = panFileOf(await digilockerIssuedFiles(decentroTxnId));
    if (!file) return { pan: null, answer: null };
    const res = await digilockerPanData(decentroTxnId, file.uri);
    const details = panDetailsOf(res, file.pan);
    if (!details) console.warn(`[other-finance/checks] DigiLocker gave no PAN details: ${res?.responseKey ?? res?.message ?? "no detail"}`);
    return { pan: details?.pan ?? file.pan, answer: details?.answer ?? null };
  } catch (err) {
    console.error("[other-finance/checks] reading the PAN from DigiLocker failed:", err);
    return { pan: null, answer: null };
  }
}

async function checkPan(leadId: string, typed: string | null) {
  const { executePanVerification } = await import("@/lib/kyc/pan-verification");
  const session = await panSession(leadId);
  const digi = session.route === "ready" && session.decentroTxnId ? await readDigilockerPan(session.decentroTxnId) : null;
  const panNumber = digi?.pan ?? typed;
  if (!panNumber) return { missing: "The customer's DigiLocker has no PAN card. Upload a photo of the PAN card." };
  await savePan(leadId, panNumber);
  return executePanVerification(leadId, { panNumber, digilocker: digi?.answer ?? undefined });
}

async function callProvider(leadId: string, type: DocCheck, i: CheckInputs) {
  if (type === "pan") return checkPan(leadId, i.pan);
  if (type === "rc") {
    const { executeRcVerification } = await import("@/lib/kyc/rc-verification");
    return executeRcVerification(leadId, { rcNumber: i.rc! });
  }
  const { runNbfcDocVerification } = await import("@/lib/nbfc/run-verification");
  return runNbfcDocVerification({ leadId, docKey: "bank", docFor: "primary" });
}

/** Run one claimed check; a provider that does not answer gets one more try straight away. */
async function runClaimed(leadId: string, type: DocCheck, inputs: CheckInputs): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = (await callProvider(leadId, type, inputs)) as { status?: unknown; error?: unknown; missing?: string };
      if (r.missing) {
        await close(leadId, type, "awaiting_action", r.missing, { missing_input: true });
        return;
      }
      // A refusal before the provider was asked (wrong format, not configured) writes no row itself.
      if (typeof r.status === "number") {
        const e = r.error as string | { message?: string } | undefined;
        await close(leadId, type, "failed", (typeof e === "string" ? e : e?.message) || "The check could not run.", { refused: true });
        return;
      }
      const row = await rowFor(leadId, type);
      if (attempt >= 2 || row?.status !== "failed" || !isTransientAnswer(row.api_response)) return;
    } catch (err) {
      console.error(`[other-finance/checks] ${type} for ${leadId}, try ${attempt}:`, err);
      if (attempt >= 2) {
        await close(leadId, type, "failed", "The check service did not answer.", { transient: true });
        return;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}

/** Start every PAN / bank / RC check that is due. Safe to call any time, from anywhere. */
export async function runDocChecks(leadId: string, required: CheckKey[]): Promise<ChecksRun> {
  const out: ChecksRun = { ran: [], skipped: [] };
  const now = new Date();
  const wanted = DOC_CHECKS.filter((t) => required.includes(t));
  const due: Array<{ type: DocCheck; row: Row | null }> = [];
  const waitingForInput: DocCheck[] = [];
  const session = wanted.includes("pan") ? await panSession(leadId) : null;
  for (const { type, row } of await Promise.all(wanted.map(async (type) => ({ type, row: await rowFor(leadId, type) })))) {
    const step = nextStep(type, row, now);
    if (step === "done") out.skipped.push({ type, reason: row?.status === "success" ? "already verified" : "already answered" });
    else if (step === "wait") out.skipped.push({ type, reason: "running" });
    // The customer has a link for the PAN alone: a check by number now would replace it.
    else if (type === "pan" && panLinkLive(panLinkOf(row?.api_request), now)) out.skipped.push({ type, reason: "waiting for the customer's DigiLocker" });
    else if (type === "pan" && session && panWaits(session.route, row?.api_provider)) {
      await leavePanToDigilocker(leadId, row);
      out.skipped.push({ type, reason: "waiting for the customer's DigiLocker" });
    }
    else {
      due.push({ type, row });
      if (step === "needs_input") waitingForInput.push(type);
    }
  }
  if (!due.length) return out;

  await ensurePersonalDetails(leadId);
  const [typed, uploaded] = await Promise.all([typedInputs(leadId), uploadedDocs(leadId)]);
  await Promise.all(
    due.map(async ({ type, row }) => {
      try {
        let inputs = typed;
        const fromDigilocker = type === "pan" && session?.route === "ready";
        // Already told the dealer what is missing: only a number that arrived since moves it on.
        if (waitingForInput.includes(type) && !hasInput(type, inputs)) {
          out.skipped.push({ type, reason: "number missing" });
          return;
        }
        if (!(await claim(leadId, type, row))) {
          out.skipped.push({ type, reason: "running" });
          return;
        }
        if (!hasInput(type, inputs) && !fromDigilocker) {
          await readFromPhoto(leadId, type, uploaded);
          inputs = await typedInputs(leadId);
          // Reading can be slow: the time limit of the run starts at the provider call.
          await db.update(kycVerifications).set({ updated_at: new Date() }).where(primaryRow(leadId, type));
        }
        if (!hasInput(type, inputs) && !fromDigilocker) {
          const reason = missingReason(type, inputs, DOCS_FOR_CHECK[type].some((d) => uploaded.has(d)));
          await close(leadId, type, "awaiting_action", reason, { missing_input: true });
          out.skipped.push({ type, reason });
          return;
        }
        await runClaimed(leadId, type, inputs);
        out.ran.push(type);
      } catch (err) {
        // The claim goes stale and the next call starts the check again.
        out.skipped.push({ type, reason: err instanceof Error ? err.message : String(err) });
        console.error(`[other-finance/checks] ${type} for ${leadId} failed:`, err);
      }
    }),
  );
  return out;
}

/** The customer just allowed DigiLocker: read their PAN, also over an earlier failed check. True = it ran. */
export async function runPanFromDigilocker(leadId: string): Promise<boolean> {
  const row = await rowFor(leadId, "pan");
  if (row?.status === "success" || row?.status === "in_progress" || row?.admin_action) return false;
  if ((await panSession(leadId)).route !== "ready") return false;
  if (!(await claim(leadId, "pan", row))) return false;
  await runClaimed(leadId, "pan", await typedInputs(leadId));
  return true;
}

export const NO_DIGILOCKER_PAN = "The customer's DigiLocker gave no PAN card. Check the PAN by its number.";

/**
 * iTarang Finance files: the PAN from the same DigiLocker link as the Aadhaar.
 * Unlike runPanFromDigilocker nothing paid runs on its own when DigiLocker has no
 * PAN — the row says so and the reviewer checks the number. Once per session.
 */
export async function takePanFromDigilocker(leadId: string): Promise<boolean> {
  const row = await rowFor(leadId, "pan");
  if (row?.status === "success" || row?.admin_action) return false;
  if (row?.status === "in_progress" && Date.now() - new Date(row.updated_at).getTime() < STALE_RUN_MS) return false;
  const session = await panSession(leadId);
  if (session.route !== "ready" || !session.decentroTxnId || !session.fetchedAt) return false;
  // Answered since the customer allowed it (from DigiLocker, or by the reviewer's own check).
  const settled = row?.status === "failed" || (row?.api_provider === VIA_DIGILOCKER && row.status === "pending");
  if (row && settled && new Date(row.updated_at) > session.fetchedAt) return false;
  if (!(await claim(leadId, "pan", row))) return false;
  try {
    const digi = await readDigilockerPan(session.decentroTxnId);
    if (digi.answer && digi.pan) {
      const { executePanVerification } = await import("@/lib/kyc/pan-verification");
      const r = await executePanVerification(leadId, { panNumber: digi.pan, digilocker: digi.answer });
      if (!("error" in r)) return true;
    } else if (digi.pan) {
      await savePan(leadId, digi.pan);
    }
  } catch (err) {
    console.error(`[kyc] PAN from DigiLocker for ${leadId} failed:`, err);
  }
  await db
    .update(kycVerifications)
    .set({ status: "pending", api_provider: VIA_DIGILOCKER, failed_reason: NO_DIGILOCKER_PAN, updated_at: new Date() })
    .where(and(primaryRow(leadId, "pan"), eq(kycVerifications.status, "in_progress")));
  return false;
}

/**
 * The dealer uploaded a new photo for a check that has no good result: forget the
 * old number. The row says "in progress" at once, so nobody runs the check on the
 * old number while readNewPhoto reads the new one.
 */
export async function resetForNewPhoto(leadId: string, type: DocCheck, file: { url: string; name: string; size: number; by: string }): Promise<string> {
  const now = new Date();
  const existing = await db
    .select({ id: kycDocuments.id, type: kycDocuments.doc_type, url: kycDocuments.file_url })
    .from(kycDocuments)
    .where(and(eq(kycDocuments.lead_id, leadId), eq(kycDocuments.doc_for, "customer")));
  const kinds = DOCS_FOR_CHECK[type];
  const doc = existing.find((d) => kinds.includes(d.type) && d.url) ?? existing.find((d) => d.type === kinds[0]);
  const fields = { file_url: file.url, file_name: file.name, file_size: file.size, verification_status: "pending", doc_status: "uploaded", failed_reason: null, ocr_data: null, uploaded_by: file.by, uploaded_at: now, updated_at: now };
  if (doc) await db.update(kycDocuments).set(fields).where(eq(kycDocuments.id, doc.id));
  else await db.insert(kycDocuments).values({ id: `KYCDOC-${crypto.randomUUID()}`, lead_id: leadId, doc_type: kinds[0], doc_for: "customer", ...fields });
  await db
    .update(personalDetails)
    .set(type === "pan" ? { pan_no: null } : type === "rc" ? { vehicle_rc: null } : { bank_account_number: null, bank_ifsc: null })
    .where(eq(personalDetails.lead_id, leadId));
  await db
    .update(kycVerifications)
    .set({ status: "in_progress", api_provider: DEALER_UPLOAD, failed_reason: null, api_request: null, api_response: null, retry_count: 0, completed_at: null, updated_at: now })
    .where(primaryRow(leadId, type));
  return doc?.type ?? kinds[0];
}

export async function readNewPhoto(leadId: string, type: DocCheck, docType: string): Promise<void> {
  await ensurePersonalDetails(leadId);
  try {
    await readFromPhoto(leadId, type, new Set([docType]));
  } finally {
    await db.update(kycVerifications).set({ status: "initiating", updated_at: new Date() }).where(and(primaryRow(leadId, type), eq(kycVerifications.status, "in_progress")));
  }
}

export async function panPassed(leadId: string): Promise<boolean> {
  return (await rowFor(leadId, "pan"))?.status === "success";
}

/** May the dealer send a new photo for this check? Only while it has no good answer. */
export async function canSendNewPhoto(leadId: string, type: string): Promise<boolean> {
  if (!isDocCheck(type)) return false;
  const row = await rowFor(leadId, type);
  return !!row && !row.admin_action && (row.status === "failed" || row.status === "awaiting_action");
}
