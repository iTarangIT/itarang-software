/**
 * E-399 (28 Nov 2026) — post-sanction documents for one loan file.
 *
 *   GET     list + who-may-do-what + the installation-photo / invoice summary
 *   POST    multipart: docType (installation_photo | invoice | other),
 *           label (for "other"), files[] (1–10 per request, ≤50 MB each)
 *   DELETE  ?docId=… — soft-remove (own files; iTarang staff any)
 *
 * Who: the file's dealer (or the house login on a file it pushed out), the
 * iTarang salesperson who sent the file (dealer-check initiator / uploader),
 * Admin / Sales Head / CEO / Business Head; the sanctioning lender reads only.
 * Opens only once the NBFC has sanctioned. Same writer as WhatsApp
 * (src/lib/leads/post-sanction-docs.ts).
 */
import { NextRequest, NextResponse } from "next/server";

import { requireAuth } from "@/lib/auth-utils";
import {
  POST_SANCTION_DOC_LABELS,
  POST_SANCTION_DOC_TYPES,
  POST_SANCTION_MAX_FILES,
  PostSanctionError,
  announcePostSanctionUpload,
  addPostSanctionFiles,
  docTitle,
  isPostSanctionDocType,
  listPostSanctionDocs,
  mayRemove,
  postSanctionAccessFor,
  postSanctionFacts,
  removePostSanctionDoc,
  summarize,
} from "@/lib/leads/post-sanction-docs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(err: unknown) {
  if (err instanceof PostSanctionError) {
    return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
  }
  // next/navigation redirect() from requireAuth — let Next handle it.
  const digest = (err as { digest?: unknown })?.digest;
  if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")) throw err;
  const status = (err as { status?: number })?.status;
  if (status === 401 || status === 403) {
    return NextResponse.json({ ok: false, error: "Forbidden" }, { status });
  }
  console.error("[post-sanction-docs] route error:", err);
  return NextResponse.json({ ok: false, error: "Something went wrong — please try again." }, { status: 500 });
}

async function load(leadId: string) {
  const user = await requireAuth();
  const facts = await postSanctionFacts(leadId);
  if (!facts) throw new PostSanctionError("Application not found", 404);
  const access = await postSanctionAccessFor(user, facts);
  if (access === "none") throw new PostSanctionError("Application not found", 404);
  return { user, facts, access };
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id: leadId } = await params;
    const { user, facts, access } = await load(leadId);
    let docs: Awaited<ReturnType<typeof listPostSanctionDocs>> = [];
    let setUp = true;
    try {
      docs = await listPostSanctionDocs(leadId);
    } catch (err) {
      if (err instanceof PostSanctionError && err.status === 503) setUp = false;
      else throw err;
    }
    const s = summarize(docs);
    return NextResponse.json({
      ok: true,
      setUp,
      leadId,
      customer: facts.customer,
      reference: facts.reference,
      sanctioned: facts.sanctioned,
      access,
      canUpload: setUp && facts.sanctioned && (access === "upload" || access === "manage"),
      maxFiles: POST_SANCTION_MAX_FILES,
      types: POST_SANCTION_DOC_TYPES.map((t) => ({ id: t, label: POST_SANCTION_DOC_LABELS[t] })),
      summary: s,
      docs: docs.map((d) => ({
        id: d.id,
        docType: d.doc_type,
        title: docTitle(d),
        label: d.label,
        fileName: d.file_name,
        mimeType: d.mime_type,
        fileSize: d.file_size,
        uploadedByName: d.uploaded_by_name,
        uploaderRole: d.uploader_role,
        channel: d.channel,
        createdAt: d.created_at,
        viewUrl: `/api/lead/${encodeURIComponent(leadId)}/post-sanction-docs/${d.id}/file`,
        mayRemove: mayRemove(access, user.id, d.uploaded_by),
      })),
    });
  } catch (err) {
    return fail(err);
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id: leadId } = await params;
    const { user, facts, access } = await load(leadId);
    if (access !== "upload" && access !== "manage") {
      throw new PostSanctionError("You can view these documents but not upload.", 403);
    }
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      throw new PostSanctionError("Expected multipart/form-data");
    }
    const docType = String(form.get("docType") ?? "");
    if (!isPostSanctionDocType(docType)) {
      throw new PostSanctionError("Pick what the file is: installation photo, invoice or other.");
    }
    const label = String(form.get("label") ?? "").trim();
    if (docType === "other" && !label) throw new PostSanctionError("Say what the document is (e.g. Delivery challan).");
    const files = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
    if (files.length === 0) throw new PostSanctionError("Choose at least one file.");
    if (files.length > 10) throw new PostSanctionError("Up to 10 files at a time.");
    const incoming = await Promise.all(
      files.map(async (f) => ({ buffer: Buffer.from(await f.arrayBuffer()), name: f.name || "file", mimeType: f.type })),
    );
    const saved = await addPostSanctionFiles({ facts, user, docType, label, files: incoming, channel: "web" });
    await announcePostSanctionUpload({ facts, user, docs: saved, channel: "web" });
    return NextResponse.json({ ok: true, added: saved.length });
  } catch (err) {
    return fail(err);
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id: leadId } = await params;
    const { user, access } = await load(leadId);
    const docId = req.nextUrl.searchParams.get("docId") ?? "";
    if (!/^[0-9a-f-]{36}$/i.test(docId)) throw new PostSanctionError("File not found", 404);
    await removePostSanctionDoc({ leadId, docId, user, access });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}
