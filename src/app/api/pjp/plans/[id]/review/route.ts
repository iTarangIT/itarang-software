// POST /api/pjp/plans/[id]/review { action: approved | changes_requested, note? } — E-403.
// Who: the ASM's manager (reporting line) or sales_head / business_head / ceo / admin. Never the owner.
// A send-back needs a note. The bell's one-click Approve posts here.
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { withErrorHandler } from "@/lib/api-utils";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/auth-utils";
import { PJP_VIEW_ROLES, notConfigured, ok, pjpOn } from "@/lib/pjp/pjpRoute";
import { reviewPlanSchema } from "@/lib/pjp/pjpSchemas";
import { canReview, hasPjpReview, reviewPlan } from "@/lib/pjp/pjpReview";
import { notifyWeekReviewed } from "@/lib/pjp/pjpNotify";
import { UUID_RE, rowsOf } from "@/lib/pjp/pjpStore";

export const dynamic = "force-dynamic";

export const POST = withErrorHandler(async (req: Request, ctx: { params: { id: string } }) => {
    const user = await requireRole([...PJP_VIEW_ROLES, "partner"]);
    if (!(await pjpOn()) || !(await hasPjpReview())) return notConfigured();
    const id = ctx.params.id;
    if (!UUID_RE.test(id)) return NextResponse.json({ success: false, error: { code: "not_found", message: "Plan not found." } }, { status: 404 });
    const owner = rowsOf<{ owner: string }>(await db.execute(sql`SELECT owner_user_id AS owner FROM pjp_plans WHERE id = ${id}::uuid`))[0]?.owner;
    if (!owner) return NextResponse.json({ success: false, error: { code: "not_found", message: "Plan not found." } }, { status: 404 });
    if (!(await canReview(user, owner))) {
        return NextResponse.json({ success: false, error: { code: "forbidden", message: "Only the ASM's manager, the Sales Head, Business Head, CEO or Admin can review this plan." } }, { status: 403 });
    }
    const body = reviewPlanSchema.parse(await req.json());
    const plan = await reviewPlan(id, body.action, body.note ?? null, { id: user.id, name: (user as { name?: string | null }).name ?? null });
    await notifyWeekReviewed(plan, body.action, body.note?.trim() || null, { id: user.id, name: (user as { name?: string | null }).name ?? null });
    return ok({ plan });
});
