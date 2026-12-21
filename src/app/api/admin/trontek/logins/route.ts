// E-410 — CRM logins for Trontek managers and management, set up by iTarang.
//   POST  { memberId } → create the login; the temporary password is answered ONCE.
//   PATCH { memberId } → set a new temporary password, answered once.
import { z } from "zod";

import { successResponse, withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { createTrontekLogin, resetTrontekLogin } from "@/lib/trontek/logins";
import { TeamError, TRONTEK_ADMIN_ROLES, trontekOrgId } from "@/lib/trontek/team";

export const dynamic = "force-dynamic";

const schema = z.object({ memberId: z.string().uuid() });

async function target(req: Request) {
  const actor = await requireRole(TRONTEK_ADMIN_ROLES);
  const orgId = await trontekOrgId();
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) throw new TeamError("That person is not in the Trontek team.", 404);
  return { orgId, memberId: parsed.data.memberId, by: actor.id };
}

export const POST = withErrorHandler(async (req: Request) =>
  successResponse(await createTrontekLogin(await target(req)), 201),
);

export const PATCH = withErrorHandler(async (req: Request) =>
  successResponse(await resetTrontekLogin(await target(req))),
);
