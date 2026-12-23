// /api/admin/targets — the sales target register (E-303, review R-17).
//
//   GET  ?month=YYYY-MM          register + actual vs target, working-day
//                                context, the people who can be given targets,
//                                and what the caller may do
//   GET  ?awaiting=1             ID 189: "Targets waiting for your approval"
//                                (posted, not pushed yet) for the Sales dashboard
//   GET  ?history=<user>&month=  ID 189: every version of a person's targets
//   POST { action, ... }         add_person | add_metric | remove | update |
//                                set_actual | post (= send_for_review, submit) |
//                                send_to_member (= approve_push)
//
// Per-action permissions live in src/lib/targets/service.ts (ID 189: only the
// CEO adds people and metrics, posts, and removes his targets; the Sales Head /
// Admin add the stretch and push posted targets) and are enforced there, not
// just here. "remove" is soft: the row is kept with its history. The CEO's unposted
// drafts are left out of every answer to anyone but the CEO.
//
// Trontek executives (ASM logins too) are not in this register: Trontek sets and
// sends their targets, and iTarang views them on /trontek/targets (23 Dec 2026).

import { sql } from "drizzle-orm";

import { requireRole } from "@/lib/auth-utils";
import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { db } from "@/lib/db";
import { runTargetAction, targetsTouched, TargetBodySchema } from "@/lib/targets/actions";
import {
    awaitingPush,
    listTargets,
    TARGET_VIEW_ROLES,
    targetCan,
    TargetError,
    targetHistory,
    targetViewerFor,
    workingDayContext,
} from "@/lib/targets/service";
import { touchesTrontek, trontekExecutiveIds } from "@/lib/trontek/targets";

export const dynamic = "force-dynamic";

const TRONTEK_TARGET = "Trontek sets its own sales executives' targets. You can view them on Trontek targets.";
const MONTH = /^\d{4}-\d{2}$/;

export const GET = withErrorHandler(async (req: Request) => {
    const user = await requireRole(TARGET_VIEW_ROLES);
    const sp = new URL(req.url).searchParams;
    const r = (user.role ?? "").toLowerCase();
    const viewer = targetViewerFor(r);
    const trontek = await trontekExecutiveIds();
    if (sp.get("awaiting")) return successResponse(await awaitingPush([...trontek]));
    const m = sp.get("month") ?? "";
    const month = MONTH.test(m) ? m : new Date().toISOString().slice(0, 7);
    const historyOf = sp.get("history");
    if (historyOf && trontek.has(historyOf)) return errorResponse(TRONTEK_TARGET, 403);
    if (historyOf) return successResponse({ month, rows: await targetHistory({ month, userId: historyOf, viewer }) });
    const [rows, context, people] = await Promise.all([
        listTargets({ month, viewer }),
        workingDayContext(month),
        db.execute(sql`
            SELECT id::text AS user_id, name, role FROM users
             WHERE is_active = TRUE AND LOWER(role) IN ('asm', 'inside_sales_rep')
             ORDER BY name NULLS LAST
        `),
    ]);
    return successResponse({
        month,
        rows: rows.filter((t) => !trontek.has(t.user_id)),
        context,
        people: (people as unknown as Array<{ user_id: string }>).filter((p) => !trontek.has(p.user_id)),
        can: targetCan(r),
    });
});

export const POST = withErrorHandler(async (req: Request) => {
    const user = await requireRole(TARGET_VIEW_ROLES);
    const actor = { id: user.id, role: String(user.role ?? "") };
    const body = TargetBodySchema.parse(await req.json());
    const { ids, userId } = targetsTouched(body);
    if (await touchesTrontek(ids, userId)) return errorResponse(TRONTEK_TARGET, 403);
    try {
        return successResponse(await runTargetAction(body, actor));
    } catch (e) {
        if (e instanceof TargetError) return errorResponse(e.message, 400);
        throw e;
    }
});
