/**
 * E-399 (27 Nov 2026) — post-sanction documents, DB side. Pure rules live in
 * ./post-sanction-docs-rules.ts.
 *
 * One writer for the three channels: the web card (dealer portal Step 5 /
 * iTarang House, the salesperson page, the admin lead page) via
 * /api/lead/[id]/post-sanction-docs, and WhatsApp (whatsapp/post-sanction-docs-flow.ts).
 * Files live under leads/<lead id>/post-sanction/… in the documents bucket.
 */
import crypto from "crypto";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";

import { db } from "@/lib/db";
import {
  leadDealerReviews,
  leadPostSanctionDocs,
  leads,
  loanSanctions,
  nbfcLeadAssignments,
  nbfcUsers,
} from "@/lib/db/schema";
import { uploadFileToStorage } from "@/lib/storage";

import {
  POST_SANCTION_DOC_LABELS,
  POST_SANCTION_MAX_BYTES,
  POST_SANCTION_MAX_FILES,
  type PostSanctionAccess,
  type PostSanctionDocType,
  isSanctioned,
  mayRemove,
  postSanctionAccess,
  summarize,
} from "./post-sanction-docs-rules";

export * from "./post-sanction-docs-rules";

export class PostSanctionError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export type PostSanctionDoc = typeof leadPostSanctionDocs.$inferSelect;

/** Postgres "relation does not exist" — E-399 not applied on this database. */
function notSetUp(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string }; message?: string };
  return e?.code === "42P01" || e?.cause?.code === "42P01" || /lead_post_sanction_docs.*does not exist/i.test(String(e?.message ?? ""));
}
const NOT_SET_UP = "Post-sanction documents are not set up on this server yet (migration E-399).";

export interface PostSanctionFacts {
  leadId: string;
  dealerId: string | null;
  customer: string;
  reference: string;
  sanctioned: boolean;
  /** The iTarang salesperson(s) who sent the file + the lead's creator. */
  salespersonIds: string[];
  /** NBFC tenants the file was sent to. */
  tenantIds: string[];
  /** The lender(s) that won / sanctioned — they hear about uploads. */
  lenderTenantIds: string[];
}

export async function postSanctionFacts(leadId: string): Promise<PostSanctionFacts | null> {
  const [lead] = await db
    .select({
      dealer_id: leads.dealer_id,
      uploader_id: leads.uploader_id,
      kyc_status: leads.kyc_status,
      full_name: leads.full_name,
      owner_name: leads.owner_name,
      reference_id: leads.reference_id,
    })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);
  if (!lead) return null;
  const [sanction] = await db
    .select({ id: loanSanctions.id, nbfc_id: loanSanctions.nbfc_id })
    .from(loanSanctions)
    .where(eq(loanSanctions.lead_id, leadId))
    .limit(1);
  let initiators: string[] = [];
  try {
    initiators = (
      await db
        .select({ id: leadDealerReviews.initiated_by_user_id })
        .from(leadDealerReviews)
        .where(eq(leadDealerReviews.lead_id, leadId))
    )
      .map((r) => r.id)
      .filter((x): x is string => !!x);
  } catch {
    /* a DB without E-390: no dealer-check rows */
  }
  const tenants = await db
    .select({ tenant_id: nbfcLeadAssignments.tenant_id, status: nbfcLeadAssignments.status })
    .from(nbfcLeadAssignments)
    .where(eq(nbfcLeadAssignments.lead_id, leadId));
  const selected = tenants.filter((t) => t.status === "selected").map((t) => t.tenant_id);
  const lenderTenantIds = [
    ...new Set([...selected, ...(sanction?.nbfc_id ? [sanction.nbfc_id] : [])].filter((t): t is string => !!t)),
  ];
  return {
    leadId,
    dealerId: lead.dealer_id ?? null,
    customer: lead.full_name || lead.owner_name || "Customer",
    reference: lead.reference_id || leadId,
    sanctioned: isSanctioned({ kycStatus: lead.kyc_status, hasSanctionRow: !!sanction }),
    salespersonIds: [...new Set([...initiators, ...(lead.uploader_id ? [lead.uploader_id] : [])])],
    tenantIds: [...new Set(tenants.map((t) => t.tenant_id).filter((t): t is string => !!t))],
    lenderTenantIds,
  };
}

export interface PostSanctionUser {
  id: string;
  role: string | null;
  name?: string | null;
  email?: string | null;
  dealer_id?: string | null;
}

/** What this user may do on this lead's post-sanction documents. */
export async function postSanctionAccessFor(
  user: PostSanctionUser,
  facts: PostSanctionFacts,
): Promise<PostSanctionAccess> {
  const role = String(user.role ?? "").toLowerCase();
  let dealerOfFile = false;
  if (role === "dealer") {
    // The same "is it this dealer's file / may the house act on it" answer the
    // rest of the dealer portal uses (ID 183).
    const { gateLeadActor } = await import("./actForDealerGuard");
    const gate = await gateLeadActor(
      { id: user.id, role: user.role, name: user.name ?? null, email: user.email ?? null, dealer_id: user.dealer_id ?? null } as Parameters<typeof gateLeadActor>[0],
      { id: facts.leadId, dealer_id: facts.dealerId },
      { write: false },
    ).catch(() => ({ ok: false as const }));
    dealerOfFile = gate.ok;
  }
  let lenderOfFile = false;
  if (role === "nbfc_partner" && facts.tenantIds.length) {
    const [seat] = await db
      .select({ id: nbfcUsers.user_id })
      .from(nbfcUsers)
      .where(and(eq(nbfcUsers.user_id, user.id), inArray(nbfcUsers.tenant_id, facts.tenantIds)))
      .limit(1);
    lenderOfFile = !!seat;
  }
  return postSanctionAccess({
    role,
    userId: user.id,
    dealerOfFile,
    salespersonIds: facts.salespersonIds,
    lenderOfFile,
  });
}

export async function listPostSanctionDocs(leadId: string): Promise<PostSanctionDoc[]> {
  try {
    return await db
      .select()
      .from(leadPostSanctionDocs)
      .where(and(eq(leadPostSanctionDocs.lead_id, leadId), isNull(leadPostSanctionDocs.removed_at)))
      .orderBy(asc(leadPostSanctionDocs.created_at));
  } catch (err) {
    if (notSetUp(err)) throw new PostSanctionError(NOT_SET_UP, 503);
    throw err;
  }
}

export interface IncomingFile {
  buffer: Buffer;
  name: string;
  mimeType: string;
}

function safeName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "file";
}

/** Store files (web) and record them. Checks sanction + the file cap. */
export async function addPostSanctionFiles(opts: {
  facts: PostSanctionFacts;
  user: PostSanctionUser;
  docType: PostSanctionDocType;
  label?: string | null;
  files: IncomingFile[];
  channel: "web" | "whatsapp";
}): Promise<PostSanctionDoc[]> {
  const { facts } = opts;
  if (!facts.sanctioned) throw new PostSanctionError("The loan is not sanctioned yet — post-sanction documents open after sanction.", 409);
  const existing = await listPostSanctionDocs(facts.leadId);
  if (existing.length + opts.files.length > POST_SANCTION_MAX_FILES) {
    throw new PostSanctionError(`Up to ${POST_SANCTION_MAX_FILES} post-sanction files per application.`);
  }
  const stored: { url: string; name: string; mime: string; size: number }[] = [];
  for (const f of opts.files) {
    if (f.buffer.length > POST_SANCTION_MAX_BYTES) throw new PostSanctionError(`${f.name} is over 50 MB.`);
    const fileName = `${opts.docType}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safeName(f.name)}`;
    const up = await uploadFileToStorage({
      fileBuffer: f.buffer,
      fileName,
      folder: `leads/${facts.leadId}/post-sanction`,
      contentType: f.mimeType || "application/octet-stream",
    });
    stored.push({ url: up.url, name: f.name, mime: f.mimeType, size: f.buffer.length });
  }
  return await recordPostSanctionFiles({ ...opts, stored });
}

/** Record files that are already stored (the WhatsApp path saves media itself). */
export async function recordPostSanctionFiles(opts: {
  facts: PostSanctionFacts;
  user: PostSanctionUser;
  docType: PostSanctionDocType;
  label?: string | null;
  stored: { url: string; name: string; mime: string; size: number }[];
  channel: "web" | "whatsapp";
}): Promise<PostSanctionDoc[]> {
  const label = opts.docType === "other" ? (opts.label ?? "").trim().slice(0, 120) || null : null;
  try {
    return await db
      .insert(leadPostSanctionDocs)
      .values(
        opts.stored.map((s) => ({
          lead_id: opts.facts.leadId,
          doc_type: opts.docType,
          label,
          file_url: s.url,
          file_name: s.name,
          mime_type: s.mime?.slice(0, 120) ?? null,
          file_size: s.size,
          uploaded_by: opts.user.id,
          uploaded_by_name: opts.user.name ?? opts.user.email ?? null,
          uploader_role: opts.user.role ?? null,
          channel: opts.channel,
        })),
      )
      .returning();
  } catch (err) {
    if (notSetUp(err)) throw new PostSanctionError(NOT_SET_UP, 503);
    throw err;
  }
}

export async function removePostSanctionDoc(opts: {
  leadId: string;
  docId: string;
  user: PostSanctionUser;
  access: PostSanctionAccess;
}): Promise<void> {
  const [doc] = await db
    .select({ id: leadPostSanctionDocs.id, uploaded_by: leadPostSanctionDocs.uploaded_by })
    .from(leadPostSanctionDocs)
    .where(
      and(
        eq(leadPostSanctionDocs.id, opts.docId),
        eq(leadPostSanctionDocs.lead_id, opts.leadId),
        isNull(leadPostSanctionDocs.removed_at),
      ),
    )
    .limit(1);
  if (!doc) throw new PostSanctionError("File not found", 404);
  if (!mayRemove(opts.access, opts.user.id, doc.uploaded_by)) {
    throw new PostSanctionError("You can remove only the files you uploaded.", 403);
  }
  await db
    .update(leadPostSanctionDocs)
    .set({ removed_at: new Date(), removed_by: opts.user.id })
    .where(eq(leadPostSanctionDocs.id, doc.id));
}

/** Plain summary line, e.g. "Installation photos 2 · Invoice 0 · Other 1". */
export function summaryLine(docs: { doc_type: string }[]): string {
  const s = summarize(docs);
  return [
    `Installation photos ${s.counts.installation_photo}`,
    `Invoice ${s.counts.invoice}`,
    `Other ${s.counts.other}`,
  ].join(" · ");
}

/** "Battery installation photo" / "Invoice" / the typed label. */
export function docTitle(d: { doc_type: string; label: string | null }): string {
  if (d.doc_type === "other" && d.label) return d.label;
  return POST_SANCTION_DOC_LABELS[d.doc_type as PostSanctionDocType] ?? d.doc_type;
}

/**
 * After a batch of uploads: bell + email (notifyPostSanctionDocsUploaded) and
 * a WhatsApp line to the dealer and the salesperson who sent the file (not to
 * whoever uploaded). Best-effort, never throws.
 */
export async function announcePostSanctionUpload(opts: {
  facts: PostSanctionFacts;
  user: PostSanctionUser;
  docs: { doc_type: string; label: string | null }[];
  channel: "web" | "whatsapp";
  /** Phone the WhatsApp upload came from — that chat gets no copy. */
  fromWaPhone?: string | null;
}): Promise<void> {
  const { facts, user, docs, channel } = opts;
  if (docs.length === 0) return;
  try {
    const all = await listPostSanctionDocs(facts.leadId);
    const role = String(user.role ?? "").toLowerCase();
    const uploaderKind: "dealer" | "salesperson" | "itarang" =
      role === "dealer" ? "dealer" : facts.salespersonIds.includes(user.id) ? "salesperson" : "itarang";
    const labels = [...new Set(docs.map((d) => docTitle(d)))];
    const docLabel = labels.join(", ");
    const summary = summaryLine(all);
    const { notifyPostSanctionDocsUploaded } = await import("@/lib/notifications/events");
    await notifyPostSanctionDocsUploaded({
      leadId: facts.leadId,
      count: docs.length,
      docLabel,
      uploaderUserId: user.id,
      uploaderName: user.name ?? user.email ?? null,
      uploaderKind,
      channel,
      salespersonIds: facts.salespersonIds,
      lenderTenantIds: facts.lenderTenantIds.length ? facts.lenderTenantIds : facts.tenantIds,
      summary,
    });
    const { pushPostSanctionUploadNotice } = await import("@/lib/whatsapp/post-sanction-docs-flow");
    await pushPostSanctionUploadNotice({
      leadId: facts.leadId,
      by: user.name ?? user.email ?? "iTarang",
      count: docs.length,
      docLabel,
      summary,
      missing: summarize(all).missing.map((t) => POST_SANCTION_DOC_LABELS[t]),
      skipDealer: uploaderKind === "dealer",
      skipInitiator: uploaderKind === "salesperson",
      fromWaPhone: opts.fromWaPhone ?? null,
    });
  } catch (err) {
    console.error(`[post-sanction-docs] announce for ${facts.leadId} failed:`, err);
  }
}

/**
 * The lender sanctioned: ask the dealer and the salesperson who sent the file
 * for the post-sanction documents — bell + email (notifyPostSanctionDocsRequested)
 * and a WhatsApp prompt with an upload button (pushPostSanctionPrompt).
 * Called from every sanction path; best-effort, never throws.
 */
export async function requestPostSanctionDocs(leadId: string, lenderName: string): Promise<void> {
  try {
    const facts = await postSanctionFacts(leadId);
    const { notifyPostSanctionDocsRequested } = await import("@/lib/notifications/events");
    await notifyPostSanctionDocsRequested({ leadId, lenderName, salespersonIds: facts?.salespersonIds ?? [] });
    const { pushPostSanctionPrompt } = await import("@/lib/whatsapp/post-sanction-docs-flow");
    await pushPostSanctionPrompt(leadId, lenderName);
  } catch (err) {
    console.error(`[post-sanction-docs] request for ${leadId} failed:`, err);
  }
}
