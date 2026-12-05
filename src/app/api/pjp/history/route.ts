// GET /api/pjp/history?start=YYYY-MM-DD[&owner=<user id>] — the week's changes (plan + every stop), newest first.
// 5 Dec: `owner` = a team member's week (viewedOwner decides who is in scope).
import { withErrorHandler, errorResponse } from "@/lib/api-utils";
import { notConfigured, ok, pjpOn, requirePjpViewer, viewedOwner } from "@/lib/pjp/pjpRoute";
import { getPlan, weekHistory } from "@/lib/pjp/pjpStore";
import { ISO_DATE_RE, weekOf } from "@/lib/pjp/pjpRules";

export const dynamic = "force-dynamic";

export const GET = withErrorHandler(async (req: Request) => {
    const user = await requirePjpViewer();
    if (!(await pjpOn())) return notConfigured();
    const sp = new URL(req.url).searchParams;
    const start = sp.get("start");
    if (!start || !ISO_DATE_RE.test(start)) return errorResponse("Pass ?start=YYYY-MM-DD", 400);
    const { ownerId } = await viewedOwner(user, sp.get("owner"));
    const plan = await getPlan(ownerId, weekOf(start).start);
    if (!plan) return ok({ rows: [] });
    return ok({ rows: await weekHistory(plan.id) });
});
