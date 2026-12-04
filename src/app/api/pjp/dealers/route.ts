// GET /api/pjp/dealers?q=  — what the ASM can put on the plan: his dealer accounts,
// his own leads, and UNOWNED leads inside his territory (adding one claims it).
import { withErrorHandler } from "@/lib/api-utils";
import { notConfigured, ok, pjpOn, pjpViewer } from "@/lib/pjp/pjpRoute";
import { findDealers } from "@/lib/pjp/pjpStore";

export const dynamic = "force-dynamic";

export const GET = withErrorHandler(async (req: Request) => {
    const user = await pjpViewer();
    if (!(await pjpOn())) return notConfigured();
    const q = new URL(req.url).searchParams.get("q") ?? "";
    return ok(await findDealers(user, q.slice(0, 80), 6));
});
