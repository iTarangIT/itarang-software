// E-411 — a Trontek manager switches a salesperson's WhatsApp access on or off.
//   PATCH { whatsapp: true, mobile } | { whatsapp: false }
import { z } from "zod";

import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { normalizeMobile } from "@/lib/leads/dealer-check-settings-rules";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { trontekScopeFor } from "@/lib/trontek/scope";
import { scopeCoversExecutive } from "@/lib/trontek/scopeRules";
import { trontekOrgId } from "@/lib/trontek/team";
import { allowWhatsapp, stopWhatsapp } from "@/lib/trontek/whatsappTeam";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("whatsapp", [
  z.object({ whatsapp: z.literal(false) }),
  z.object({
    whatsapp: z.literal(true),
    mobile: z.string().transform((v) => normalizeMobile(v)).refine((v) => v !== null, "Enter a 10-digit mobile number"),
  }),
]);

export const PATCH = withErrorHandler(async (req: Request, ctx: { params: Promise<{ memberId: string }> }) => {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  await trontekOrgId();
  const { memberId } = await ctx.params;
  const scope = await trontekScopeFor(user);
  if (!scope || !z.string().uuid().safeParse(memberId).success || !scopeCoversExecutive(scope, memberId)) {
    return errorResponse("That person is not in your team.", 404);
  }
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check the details", 400);
  if (parsed.data.whatsapp) await allowWhatsapp({ executiveId: memberId, mobile: parsed.data.mobile as string, by: user.id });
  else await stopWhatsapp(memberId, user.id);
  return successResponse({ ok: true });
});
