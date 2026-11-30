/**
 * GET /api/leads/post-sanction-docs — E-399 (28 Nov 2026).
 *
 * The sanctioned loan files a CRM login works post-sanction documents on:
 *   • the iTarang salesperson (ASM / ISR / sales manager / executive): files
 *     they sent in (lead_dealer_reviews.initiated_by_user_id) or uploaded;
 *   • Admin / Sales Head / CEO / Business Head: every sanctioned file.
 * Newest sanction first, 200 max, with the installation-photo / invoice
 * counts. The documents are optional (30 Nov); `?uploaded=1` keeps only files
 * that have at least one upload.
 */
import { NextRequest, NextResponse } from "next/server";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db";
import { requireRole } from "@/lib/auth-utils";
import { POST_SANCTION_PAGE_ROLES, POST_SANCTION_STAFF_ROLES } from "@/lib/leads/post-sanction-docs-rules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = {
  lead_id: string;
  reference_id: string | null;
  customer: string | null;
  dealer_name: string | null;
  kyc_status: string | null;
  lender: string | null;
  sanctioned_at: string | null;
  photos: number;
  invoices: number;
  others: number;
};

export async function GET(req: NextRequest) {
  try {
    const user = await requireRole([...POST_SANCTION_PAGE_ROLES]);
    const staff = POST_SANCTION_STAFF_ROLES.has(String(user.role).toLowerCase());
    const uploadedOnly = req.nextUrl.searchParams.get("uploaded") === "1";

    const mine = staff
      ? sql`TRUE`
      : sql`(l.uploader_id::text = ${user.id} OR EXISTS (
            SELECT 1 FROM lead_dealer_reviews r
            WHERE r.lead_id = l.id AND r.initiated_by_user_id::text = ${user.id}))`;

    const base = (withDocs: boolean) => sql`
      SELECT l.id AS lead_id, l.reference_id,
             COALESCE(NULLIF(l.full_name, ''), l.owner_name) AS customer,
             a.business_entity_name AS dealer_name,
             l.kyc_status,
             s.loan_approved_by AS lender,
             s.sanctioned_at,
             ${withDocs ? sql`COALESCE(d.photos, 0)` : sql`0`}::int AS photos,
             ${withDocs ? sql`COALESCE(d.invoices, 0)` : sql`0`}::int AS invoices,
             ${withDocs ? sql`COALESCE(d.others, 0)` : sql`0`}::int AS others
      FROM leads l
      JOIN LATERAL (
        SELECT ls.loan_approved_by, ls.sanctioned_at FROM loan_sanctions ls
        WHERE ls.lead_id = l.id ORDER BY ls.created_at DESC LIMIT 1
      ) s ON TRUE
      LEFT JOIN accounts a ON a.id = l.dealer_id
      ${
        withDocs
          ? sql`LEFT JOIN (
        SELECT lead_id,
               COUNT(*) FILTER (WHERE doc_type = 'installation_photo') AS photos,
               COUNT(*) FILTER (WHERE doc_type = 'invoice') AS invoices,
               COUNT(*) FILTER (WHERE doc_type = 'other') AS others
        FROM lead_post_sanction_docs WHERE removed_at IS NULL GROUP BY lead_id
      ) d ON d.lead_id = l.id`
          : sql``
      }
      WHERE l.kyc_status IN ('loan_sanctioned', 'dispatched', 'sold') AND ${mine}
      ORDER BY s.sanctioned_at DESC NULLS LAST
      LIMIT 200`;

    let setUp = true;
    let rows: Row[];
    try {
      rows = (await db.execute(base(true))) as unknown as Row[];
    } catch (err) {
      const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
      if (code !== "42P01") throw err;
      setUp = false; // E-399 not applied: list the files, counts unknown
      rows = (await db.execute(base(false))) as unknown as Row[];
    }

    const items = rows
      .map((r) => ({
        leadId: r.lead_id,
        reference: r.reference_id || r.lead_id,
        customer: r.customer || "Customer",
        dealerName: r.dealer_name,
        status: r.kyc_status,
        lender: r.lender,
        sanctionedAt: r.sanctioned_at,
        counts: { installation_photo: Number(r.photos), invoice: Number(r.invoices), other: Number(r.others) },
        fileCount: Number(r.photos) + Number(r.invoices) + Number(r.others),
      }))
      .filter((i) => !uploadedOnly || i.fileCount > 0);

    return NextResponse.json({ ok: true, setUp, staff, items });
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status === 403) return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
    const digest = (err as { digest?: unknown })?.digest;
    if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")) throw err;
    console.error("[leads/post-sanction-docs] list failed:", err);
    return NextResponse.json({ ok: false, error: "Could not load the files." }, { status: 500 });
  }
}
