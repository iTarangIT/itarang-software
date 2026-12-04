// PATCH /api/pjp/stops/[id]  { op: drop | move | purpose | remark | outcome, ... }
// Today's stop: only drop (with a reason) and outcome. Open day: everything. Past: nothing (409).
import { withErrorHandler } from "@/lib/api-utils";
import { db } from "@/lib/db";
import { notConfigured, ok, pjpOn, requirePjpWriter } from "@/lib/pjp/pjpRoute";
import { patchStopSchema } from "@/lib/pjp/pjpSchemas";
import { dropStop, moveStop, recordOutcome, setPurpose, setRemark } from "@/lib/pjp/pjpStore";

export const dynamic = "force-dynamic";

export const PATCH = withErrorHandler(async (req: Request, ctx: { params: { id: string } }) => {
    const user = await requirePjpWriter();
    if (!(await pjpOn())) return notConfigured();
    const id = ctx.params.id;
    const body = patchStopSchema.parse(await req.json());
    const actor = { id: user.id, source: "crm" as const };
    const result = await db.transaction(async (tx) => {
        switch (body.op) {
            case "drop":
                return dropStop(tx, id, user.id, { reason: body.reason, remark: body.remark }, actor);
            case "move":
                return { stop: await moveStop(tx, id, user.id, body.to_date, actor) };
            case "purpose":
                return { stop: await setPurpose(tx, id, user.id, body.purpose, body.remark, actor) };
            case "remark":
                return { stop: await setRemark(tx, id, user.id, body.remark, actor) };
            case "outcome":
                return recordOutcome(tx, id, user.id, { answers: body.answers, next_visit_date: body.next_visit_date }, actor);
        }
    });
    return ok(result);
});
