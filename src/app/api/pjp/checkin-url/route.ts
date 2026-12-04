// GET /api/pjp/checkin-url?stop=<id> — where Check-in goes: the GPS + photo capture page for this
// stop's dealer, coming back to the PJP page. Today's planned stops only.
import { withErrorHandler, errorResponse } from "@/lib/api-utils";
import { notConfigured, ok, pjpOn, requirePjpViewer } from "@/lib/pjp/pjpRoute";
import { checkinPath } from "@/lib/pjp/pjpLinks";
import { istToday, lockedDay, opAllowed } from "@/lib/pjp/pjpRules";
import { loadOwnStop } from "@/lib/pjp/pjpStore";

export const dynamic = "force-dynamic";

export const GET = withErrorHandler(async (req: Request) => {
    const user = await requirePjpViewer();
    if (!(await pjpOn())) return notConfigured();
    const id = new URL(req.url).searchParams.get("stop") ?? "";
    const stop = await loadOwnStop(id, user.id);
    if (!stop) return errorResponse("Stop not found.", 404);
    const allowed = opAllowed("checkin", lockedDay(stop.planned_date, istToday()));
    if (!allowed.ok) return errorResponse(allowed.reason, 409);
    if (stop.plan_status !== "planned") return errorResponse("Is stop par check-in ho chuka hai.", 409);
    return ok({ url: checkinPath(stop) });
});
