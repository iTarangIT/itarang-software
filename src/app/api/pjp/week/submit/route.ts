// POST /api/pjp/week/submit { week_start } — E-403: the ASM submits the week for review.
// The plan stays live (no gate); the manager / Sales Head get a bell row with Approve.
// 409 { code: conflict } when there is nothing to submit, the week is over, or it is already in review / approved.
import { withErrorHandler } from "@/lib/api-utils";
import { notConfigured, ok, pjpOn, requirePjpWriter } from "@/lib/pjp/pjpRoute";
import { submitWeekSchema } from "@/lib/pjp/pjpSchemas";
import { hasPjpReview, submitWeek, weekView } from "@/lib/pjp/pjpReview";
import { notifyWeekSubmitted } from "@/lib/pjp/pjpNotify";

export const dynamic = "force-dynamic";

export const POST = withErrorHandler(async (req: Request) => {
    const user = await requirePjpWriter();
    if (!(await pjpOn()) || !(await hasPjpReview())) return notConfigured();
    const body = submitWeekSchema.parse(await req.json());
    const r = await submitWeek(user.id, body.week_start, { id: user.id, source: "crm" });
    await notifyWeekSubmitted(r.plan, { stops: r.stops, days: r.days }, { id: user.id, name: (user as { name?: string | null }).name ?? null });
    return ok({ plan: r.plan, stops: r.stops, days: r.days, week: await weekView(user.id, r.plan.period_start) });
});
