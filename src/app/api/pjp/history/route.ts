// GET /api/pjp/history?plan=<id> — the week's changes (plan + every stop), newest first.
import { withErrorHandler, errorResponse } from "@/lib/api-utils";
import { notConfigured, ok, pjpOn, requirePjpViewer } from "@/lib/pjp/pjpRoute";
import { getPlan, weekHistory } from "@/lib/pjp/pjpStore";
import { ISO_DATE_RE, weekOf } from "@/lib/pjp/pjpRules";

export const dynamic = "force-dynamic";

export const GET = withErrorHandler(async (req: Request) => {
    const user = await requirePjpViewer();
    if (!(await pjpOn())) return notConfigured();
    const start = new URL(req.url).searchParams.get("start");
    if (!start || !ISO_DATE_RE.test(start)) return errorResponse("Pass ?start=YYYY-MM-DD", 400);
    const plan = await getPlan(user.id, weekOf(start).start);
    if (!plan) return ok({ rows: [] });
    return ok({ rows: await weekHistory(plan.id) });
});
