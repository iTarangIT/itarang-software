// Trontek's KYC auto-approval setting: its management and sales managers only.
//   GET | PUT | DELETE ?manager=<member id>   (no manager = the default for all teams)
// A manager always gets their own team, whatever the URL says.
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { db } from "@/lib/db";
import { partnerMembers } from "@/lib/db/schema";
import { kycAutoApprovalPatchSchema } from "@/lib/kyc/auto-approval-schema";
import { TRONTEK_ROLES } from "@/lib/trontek/accessRules";
import { clearTrontekKycSetting, saveTrontekKycSetting, trontekKycSetting } from "@/lib/trontek/kycAutomation";
import { trontekScopeFor } from "@/lib/trontek/scope";

export const dynamic = "force-dynamic";

/** Whose setting this request is about, or a ready refusal. */
async function target(req: Request): Promise<{ managerId: string | null } | { refuse: Response }> {
  const user = await requireRole([...TRONTEK_ROLES]);
  const scope = await trontekScopeFor(user);
  if (!scope) return { refuse: errorResponse("Your login is not linked to the Trontek team yet.", 403) };
  if (scope.kind === "team") return { managerId: scope.managerId };
  const asked = new URL(req.url).searchParams.get("manager");
  if (!asked) return { managerId: null };
  const [manager] = z.string().uuid().safeParse(asked).success
    ? await db
        .select({ id: partnerMembers.id })
        .from(partnerMembers)
        .where(and(eq(partnerMembers.id, asked), eq(partnerMembers.kind, "manager"), eq(partnerMembers.is_active, true)))
        .limit(1)
    : [];
  return manager ? { managerId: manager.id } : { refuse: errorResponse("Manager not found", 404) };
}

export const GET = withErrorHandler(async (req: Request) => {
  const t = await target(req);
  return "refuse" in t ? t.refuse : successResponse(await trontekKycSetting(t.managerId));
});

export const PUT = withErrorHandler(async (req: Request) => {
  const t = await target(req);
  if ("refuse" in t) return t.refuse;
  const patch = kycAutoApprovalPatchSchema.parse(await req.json());
  return successResponse({ settings: await saveTrontekKycSetting(t.managerId, patch), own: true });
});

export const DELETE = withErrorHandler(async (req: Request) => {
  const t = await target(req);
  if ("refuse" in t) return t.refuse;
  if (!t.managerId) return errorResponse("Pick a manager.", 400);
  await clearTrontekKycSetting(t.managerId);
  return successResponse(await trontekKycSetting(t.managerId));
});
