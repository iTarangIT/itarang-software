// GET /api/pjp/stops/[id]/history — every change on this stop (audit_logs), newest first.
import { withErrorHandler, errorResponse } from "@/lib/api-utils";
import { notConfigured, ok, pjpOn, requirePjpViewer } from "@/lib/pjp/pjpRoute";
import { history, loadOwnStop } from "@/lib/pjp/pjpStore";

export const dynamic = "force-dynamic";

export const GET = withErrorHandler(async (_req: Request, ctx: { params: { id: string } }) => {
    const user = await requirePjpViewer();
    if (!(await pjpOn())) return notConfigured();
    const stop = await loadOwnStop(ctx.params.id, user.id);
    if (!stop && user.role === "asm") return errorResponse("Stop not found.", 404);
    return ok({ stop, rows: await history("pjp_stop", ctx.params.id) });
});
