// POST /api/pjp/stops — plan one dealer on one day (claims an unowned territory lead first when claim_lead_id is set).
// 409 { code: locked | conflict } when the day is locked, the dealer is already on that day, or the claim lost.
import { withErrorHandler } from "@/lib/api-utils";
import { db } from "@/lib/db";
import { notConfigured, ok, pjpOn, requirePjpWriter } from "@/lib/pjp/pjpRoute";
import { addStopSchema } from "@/lib/pjp/pjpSchemas";
import { addStop } from "@/lib/pjp/pjpStore";

export const dynamic = "force-dynamic";

export const POST = withErrorHandler(async (req: Request) => {
    const user = await requirePjpWriter();
    if (!(await pjpOn())) return notConfigured();
    const body = addStopSchema.parse(await req.json());
    const stop = await db.transaction((tx) => addStop(tx, { ownerId: user.id, ...body }, { id: user.id, source: "crm" }));
    return ok({ stop, claimed: Boolean(body.claim_lead_id) }, 201);
});
