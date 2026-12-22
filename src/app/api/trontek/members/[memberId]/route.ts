// E-410 / E-411 — change one person in the Trontek team. A manager: their own
// executives only. Management (and iTarang staff): any manager or executive.
//   PATCH  { whatsapp: true, mobile } | { whatsapp: false }
//   PATCH  { edit: { name, employeeId, mobile, territory, email?, managerId? } }
//   PATCH  { restore: true }   → management only
//   DELETE { moveTeamTo? }     → moveTeamTo: who takes over a manager's team
import { z } from "zod";

import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { normalizeMobile } from "@/lib/leads/dealer-check-settings-rules";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { editMember, removeMember, restoreMember } from "@/lib/trontek/editTeam";
import { trontekScopeFor } from "@/lib/trontek/scope";
import { scopeCoversExecutive } from "@/lib/trontek/scopeRules";
import { TeamError, trontekOrgId } from "@/lib/trontek/team";
import { allowWhatsapp, stopWhatsapp } from "@/lib/trontek/whatsappTeam";

export const dynamic = "force-dynamic";

const mobile = z.string().transform((v) => normalizeMobile(v)).refine((v) => v !== null, "Enter a 10-digit mobile number");

const whatsappSchema = z.discriminatedUnion("whatsapp", [
  z.object({ whatsapp: z.literal(false) }),
  z.object({ whatsapp: z.literal(true), mobile }),
]);
const editSchema = z.object({
  name: z.string().trim().min(2, "Enter the person's name").max(120),
  employeeId: z.string().trim().min(1, "Enter the employee ID").max(40),
  mobile,
  territory: z.string().trim().max(200).default(""),
  // A sales executive's email may be left blank (it is needed only for a login).
  email: z
    .union([z.literal(""), z.string().trim().toLowerCase().max(150).email("Enter a valid email. It is the login ID")])
    .optional()
    .transform((v) => v || undefined),
  managerId: z.string().uuid("Pick the manager this person reports to").optional(),
});
const removeSchema = z.object({ moveTeamTo: z.string().uuid("Pick who takes over the team").optional() });

/** The caller and the person, once the caller's own login is known to cover them. */
async function target(ctx: { params: Promise<{ memberId: string }> }) {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const orgId = await trontekOrgId();
  const { memberId } = await ctx.params;
  const scope = await trontekScopeFor(user);
  if (!scope || !z.string().uuid().safeParse(memberId).success || !scopeCoversExecutive(scope, memberId)) {
    throw new TeamError("That person is not in your team.", 404);
  }
  return { by: user.id, orgId, id: memberId, all: scope.kind === "all" };
}

export const PATCH = withErrorHandler(async (req: Request, ctx: { params: Promise<{ memberId: string }> }) => {
  const { by, orgId, id, all } = await target(ctx);
  const body = await req.json().catch(() => null);

  if (body?.restore === true) {
    if (!all) return errorResponse("Only Trontek management can restore someone.", 403);
    await restoreMember({ orgId, id, by });
    return successResponse({ ok: true });
  }
  if (body?.edit) {
    const e = editSchema.safeParse(body.edit);
    if (!e.success) return errorResponse(e.error.issues[0]?.message ?? "Check the details", 400);
    // A manager cannot hand their executive to another team.
    await editMember({ orgId, id, by, ...e.data, mobile: e.data.mobile as string, managerId: all ? e.data.managerId : undefined });
    return successResponse({ ok: true });
  }
  const parsed = whatsappSchema.safeParse(body);
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check the details", 400);
  if (parsed.data.whatsapp) await allowWhatsapp({ executiveId: id, mobile: parsed.data.mobile as string, by });
  else await stopWhatsapp(id, by);
  return successResponse({ ok: true });
});

export const DELETE = withErrorHandler(async (req: Request, ctx: { params: Promise<{ memberId: string }> }) => {
  const { by, orgId, id } = await target(ctx);
  const parsed = removeSchema.safeParse((await req.json().catch(() => null)) ?? {});
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check the details", 400);
  return successResponse(await removeMember({ orgId, id, by, moveTeamTo: parsed.data.moveTeamTo }));
});
