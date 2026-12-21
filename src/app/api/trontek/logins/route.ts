// E-410 — Trontek management looks after its sales managers' logins.
//   POST  { memberId } → create the login; the temporary password is answered ONCE.
//   PATCH { memberId } → set a new temporary password, answered once.
// Managers only: a management login is set up by iTarang on /admin/trontek.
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
  if (scope?.kind !== "all") throw new TeamError("Only Trontek management can do this.", 403);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) throw new TeamError("That person is not a Trontek sales manager.", 404);
  return { orgId, memberId: parsed.data.memberId, by: user.id, managersOnly: true };
}

export const POST = withErrorHandler(async (req: Request) =>
  successResponse(await createTrontekLogin(await target(req)), 201),
);

export const PATCH = withErrorHandler(async (req: Request) =>
  successResponse(await resetTrontekLogin(await target(req))),
);
