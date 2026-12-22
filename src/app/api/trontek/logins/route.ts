// E-410 — Trontek management looks after its sales managers' logins, and
// (22 Dec 2026) management or the executive's own manager their sales
// executives' (ASM) logins. iTarang's Sales Head / CEO use /api/admin/trontek/logins.
//   POST  { memberId } → create the login; the temporary password is answered ONCE.
//   PATCH { memberId } → set a new temporary password, answered once.
// A management login is set up by iTarang on /admin/trontek.
import { z } from "zod";

import { successResponse, withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { createTrontekLogin, resetTrontekLogin } from "@/lib/trontek/logins";
import { trontekScopeFor } from "@/lib/trontek/scope";
import { TeamError, trontekOrgId } from "@/lib/trontek/team";

export const dynamic = "force-dynamic";

const schema = z.object({ memberId: z.string().uuid() });

async function target(req: Request) {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const orgId = await trontekOrgId();
  const scope = await trontekScopeFor(user);
  if (!scope) throw new TeamError("Your login is not linked to the Trontek team yet. Please contact iTarang.", 403);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) throw new TeamError("That person is not in your team.", 404);
  const base = { orgId, memberId: parsed.data.memberId, by: user.id };
  // Management: its managers and every executive. A manager: their own executives only.
  return scope.kind === "all"
    ? { ...base, kinds: ["manager", "executive"] as Array<"manager" | "executive"> }
    : { ...base, teamExecutiveIds: scope.executiveIds };
}

export const POST = withErrorHandler(async (req: Request) =>
  successResponse(await createTrontekLogin(await target(req)), 201),
);

export const PATCH = withErrorHandler(async (req: Request) =>
  successResponse(await resetTrontekLogin(await target(req))),
);
