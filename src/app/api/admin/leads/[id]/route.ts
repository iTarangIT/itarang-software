/**
 * DELETE /api/admin/leads/[id]
 *
 * E-285 — the admin's half of the multi-party delete. Removes the customer
 * application from the ADMIN dashboards (KYC Review, Product Review) only. The
 * dealer keeps their copy and the lender keeps its file; the application is
 * destroyed only when every party that holds it has deleted it.
 *
 * Allowed to the same roles the KYC / Product Review pages admit — admin, ceo,
 * sales_head and business_head (see middleware "/admin/kyc-review"). They own
 * these queues and may remove the company's copy of a file from them; the wider
 * sales roles (managers, executives) cannot even open the page. Removing here is
 * the admin half of the multi-party delete, not a full purge.
 */
import { eq } from "drizzle-orm";

import { db } from "@/lib/db";
import { leads } from "@/lib/db/schema";
import { requireRole } from "@/lib/auth-utils";
import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { markLeadDeleted } from "@/lib/leads/multi-party-delete";
import { TRONTEK_KYC_VIEW_ONLY, trontekKycViewOnly } from "@/lib/trontek/leads";

export const dynamic = "force-dynamic";

export const DELETE = withErrorHandler(
  async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
    const user = await requireRole(["admin", "ceo", "sales_head", "business_head"]);
    const { id } = await params;

    // E-410: the admin copy is the one Trontek's reviewers work from.
    if (await trontekKycViewOnly(user.role, id)) return errorResponse(TRONTEK_KYC_VIEW_ONLY, 403);

    const [lead] = await db
      .select({ id: leads.id, deleted_by_admin_at: leads.deleted_by_admin_at })
      .from(leads)
      .where(eq(leads.id, id))
      .limit(1);

    if (!lead) return errorResponse("Application not found", 404);
    if (lead.deleted_by_admin_at) return errorResponse("Application already deleted", 404);

    const { purged, state } = await markLeadDeleted({
      leadId: id,
      scope: "admin",
      userId: user.id,
    });

    const waitingOn: string[] = [];
    if (!state.dealerDeletedAt) waitingOn.push("dealer");
    if (state.liveNbfcAssignments > 0) waitingOn.push("NBFC");

    return successResponse({
      success: true,
      purged,
      message: purged
        ? "Application deleted."
        : `Removed from the admin dashboard. Still held by: ${waitingOn.join(" and ")}.`,
    });
  },
);
