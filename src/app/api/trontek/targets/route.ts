// /api/trontek/targets — monthly targets of Trontek's sales executives (23 Dec 2026).
// Trontek management sets them and sends them to the executive's sales manager, who
// may change a number and sends them to the executive (/asm/performance), accepted as
// they are sent. iTarang's CEO, Sales Head and admin view only. Who may do what:
// targetRules.ts.
//
//   GET  ?month=YYYY-MM          the register, limited to the caller's executives
//   GET  ?history=<user>&month=  every version of one executive's targets
//   POST { action, ... }         management: add_person, add_metric, update, post,
//                                remove; manager: revise { id, value }, send_to_member;
//                                both: set_actual (a custom metric's progress)
import { z } from "zod";

import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { runTargetAction, targetsTouched, TargetBodySchema } from "@/lib/targets/actions";
import { listTargets, reviseTarget, sendToMember, TargetError, targetHistory, targetViewerFor, workingDayContext } from "@/lib/targets/service";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { mayRunTargetAction, trontekTargetCan } from "@/lib/trontek/targetRules";
import {
  managementNumbers, requireManagers, requirePersonInScope, requireTargetsInScope, trontekTargetAccess,
} from "@/lib/trontek/targets";

export const dynamic = "force-dynamic";

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const Revise = z.object({ action: z.literal("revise"), id: z.string().uuid(), value: z.number() });

export const GET = withErrorHandler(async (req: Request) => {
  const access = await trontekTargetAccess(await requireRole([...TRONTEK_PAGE_ROLES]));
  const sp = new URL(req.url).searchParams;
  const m = sp.get("month") ?? "";
  const month = MONTH.test(m) ? m : new Date().toISOString().slice(0, 7);
  const viewer = targetViewerFor(access.actor.role);
  const historyOf = sp.get("history");
  if (historyOf) {
    if (!access.executiveIds.has(historyOf)) return errorResponse("That person is not in your team.", 404);
    return successResponse({ month, rows: await targetHistory({ month, userId: historyOf, viewer }) });
  }
  const [rows, context] = await Promise.all([
    listTargets({ month, userIds: [...access.executiveIds], viewer }),
    workingDayContext(month),
  ]);
  return successResponse({
    month,
    rows,
    context,
    management: await managementNumbers(rows.filter((r) => r.status !== "draft").map((r) => r.id)),
    people: access.people,
    without_login: access.withoutLogin,
    can: trontekTargetCan(access.actor.role),
  });
});

export const POST = withErrorHandler(async (req: Request) => {
  const access = await trontekTargetAccess(await requireRole([...TRONTEK_PAGE_ROLES]));
  const body = z.union([Revise, TargetBodySchema]).parse(await req.json());
  if (!mayRunTargetAction(access.actor.role, body.action)) {
    return errorResponse(
      access.actor.role === "viewer" ? "Trontek sets these targets. You can only view them." : "Your role cannot do this on targets.",
      403,
    );
  }
  try {
    if (body.action === "revise") {
      await requireTargetsInScope(access, [body.id]);
      await reviseTarget(body.id, body.value, access.actor);
      return successResponse({ ok: true });
    }
    const { ids, userId } = targetsTouched(body);
    const owners = await requireTargetsInScope(access, ids);
    if (userId !== null) requirePersonInScope(access, userId);
    if (body.action === "post") await requireManagers(access, owners);
    if (body.action === "send_to_member") return successResponse(await sendToMember(ids, access.actor, { autoAccept: true }));
    return successResponse(await runTargetAction(body, access.actor));
  } catch (e) {
    if (e instanceof TargetError) return errorResponse(e.message, 400);
    throw e;
  }
});
