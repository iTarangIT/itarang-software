// GET /api/pjp/last-visit?account=|lead=  — the revisit card: last visit + what was pending.
import { withErrorHandler, errorResponse } from "@/lib/api-utils";
import { notConfigured, ok, pjpOn, requirePjpViewer } from "@/lib/pjp/pjpRoute";
import { lastVisitCard } from "@/lib/pjp/pjpStore";

export const dynamic = "force-dynamic";

export const GET = withErrorHandler(async (req: Request) => {
    await requirePjpViewer();
    if (!(await pjpOn())) return notConfigured();
    const sp = new URL(req.url).searchParams;
    const account = sp.get("account");
    const lead = sp.get("lead");
    if (!account && !lead) return errorResponse("Pass ?account= or ?lead=", 400);
    return ok(await lastVisitCard({ account_id: account, dealer_lead_id: lead }));
});
