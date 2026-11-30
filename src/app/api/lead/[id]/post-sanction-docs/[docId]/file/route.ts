/**
 * GET /api/lead/[id]/post-sanction-docs/[docId]/file — open one post-sanction
 * file. Same access rule as the list (dealer of the file, the salesperson who
 * sent it, iTarang staff, the lender), so nobody depends on the generic file
 * proxy knowing who the salesperson is.
 */
import { NextRequest, NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";

import { db } from "@/lib/db";
import { leadPostSanctionDocs } from "@/lib/db/schema";
import { requireAuth } from "@/lib/auth-utils";
import { postSanctionAccessFor, postSanctionFacts } from "@/lib/leads/post-sanction-docs";
import { readStoredDocument } from "@/lib/storage/readStoredDocument";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; docId: string }> },
) {
  const { id: leadId, docId } = await params;
  const user = await requireAuth();
  const notFound = () => NextResponse.json({ ok: false, error: "File not found" }, { status: 404 });
  if (!/^[0-9a-f-]{36}$/i.test(docId)) return notFound();
  const facts = await postSanctionFacts(leadId);
  if (!facts) return notFound();
  const access = await postSanctionAccessFor(user, facts);
  if (access === "none") return notFound();
  let doc: { file_url: string; file_name: string | null; mime_type: string | null } | undefined;
  try {
    [doc] = await db
      .select({
        file_url: leadPostSanctionDocs.file_url,
        file_name: leadPostSanctionDocs.file_name,
        mime_type: leadPostSanctionDocs.mime_type,
      })
      .from(leadPostSanctionDocs)
      .where(
        and(
          eq(leadPostSanctionDocs.id, docId),
          eq(leadPostSanctionDocs.lead_id, leadId),
          isNull(leadPostSanctionDocs.removed_at),
        ),
      )
      .limit(1);
  } catch {
    return notFound();
  }
  if (!doc) return notFound();
  try {
    const stored = await readStoredDocument(doc.file_url);
    const name = (doc.file_name || stored.filename || "file").replace(/["\r\n]/g, "");
    const download = req.nextUrl.searchParams.get("download") === "1";
    return new NextResponse(new Uint8Array(stored.buffer), {
      headers: {
        "Content-Type": doc.mime_type || stored.contentType || "application/octet-stream",
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${name}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    console.error("[post-sanction-docs] file read failed:", err);
    return NextResponse.json({ ok: false, error: "The file could not be opened." }, { status: 502 });
  }
}
