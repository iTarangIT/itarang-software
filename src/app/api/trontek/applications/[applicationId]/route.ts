// E-410 — which Trontek sales executive an onboarding is credited to.
//   GET   → the active executives to pick from.
//   PATCH → correct it, with a reason. Trontek management, iTarang Admin and CEO:
//           a manager could otherwise move dealers between teams, and the Sales
//           Head only views Trontek's dealers.
import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";

import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { db } from "@/lib/db";
import { partnerMembers } from "@/lib/db/schema";
import { notifyTrontekAssigned } from "@/lib/notifications/events";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { correctExecutive, trontekCoversApplication } from "@/lib/trontek/applications";
import { trontekScopeFor } from "@/lib/trontek/scope";
import { trontekOrgId } from "@/lib/trontek/team";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ applicationId: string }> };

const patchSchema = z.object({
  executiveId: z.string().uuid("Pick a sales executive"),
  reason: z.string().trim().min(5, "Say why, in a few words").max(500),
});

async function mayCorrect(user: { id: string; role: string }, applicationId: string) {
  if (user.role === "sales_head") return false;
  const scope = await trontekScopeFor(user);
  return scope?.kind === "all" && (await trontekCoversApplication(user, applicationId));
}

export const GET = withErrorHandler(async (_req: Request, ctx: Ctx) => {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const { applicationId } = await ctx.params;
  if (!(await mayCorrect(user, applicationId))) return errorResponse("Application not found", 404);
  const executives = await db
    .select({ id: partnerMembers.id, name: partnerMembers.full_name, code: partnerMembers.code })
    .from(partnerMembers)
    .where(
      and(eq(partnerMembers.org_id, await trontekOrgId()), eq(partnerMembers.kind, "executive"), eq(partnerMembers.is_active, true)),
    )
    .orderBy(asc(partnerMembers.full_name));
  return successResponse({ executives });
});

export const PATCH = withErrorHandler(async (req: Request, ctx: Ctx) => {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const { applicationId } = await ctx.params;
  if (!(await mayCorrect(user, applicationId))) return errorResponse("Application not found", 404);
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Invalid request", 400);
  const result = await correctExecutive({ applicationId, ...parsed.data, by: user.id });
  if (result.changed) await notifyTrontekAssigned(applicationId);
  return successResponse(result);
});
