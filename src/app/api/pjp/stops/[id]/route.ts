// PATCH /api/pjp/stops/[id]  { op: drop | move | purpose | remark | outcome, ... }
// Today's stop: only drop (with a reason) and outcome. Open day: everything. Past: nothing (409).
import { withErrorHandler } from "@/lib/api-utils";
import { db } from "@/lib/db";
import { notConfigured, ok, pjpOn, requirePjpWriter } from "@/lib/pjp/pjpRoute";
import { patchStopSchema } from "@/lib/pjp/pjpSchemas";
import { dropStop, loadOwnStop, moveStop, recordOutcome, setPurpose, setRemark } from "@/lib/pjp/pjpStore";
import { hasPjpReview, saveVisitReport } from "@/lib/pjp/pjpReview";
import { buildVisitReport, extractVisitReport } from "@/lib/pjp/visitReport";
import { assistantConfig } from "@/lib/assistant/config";
import { PjpConflictError } from "@/lib/pjp/pjpRules";

export const dynamic = "force-dynamic";

export const PATCH = withErrorHandler(async (req: Request, ctx: { params: { id: string } }) => {
    const user = await requirePjpWriter();
    if (!(await pjpOn())) return notConfigured();
    const id = ctx.params.id;
    const body = patchStopSchema.parse(await req.json());
    const actor = { id: user.id, source: "crm" as const };
    // E-403 — the typed visit report: extract OUTSIDE the transaction (a model call), then store.
    if (body.op === "visit_report") {
        if (!(await hasPjpReview())) return notConfigured();
        const cur = await loadOwnStop(id, user.id);
        if (!cur) throw new PjpConflictError("Stop nahi mila.");
        const cfg = assistantConfig();
        const extracted = await extractVisitReport({ text: body.text, purpose: cur.purpose, dealerName: cur.dealer_name, apiKey: cfg.apiKey, model: cfg.model });
        const report = buildVisitReport(body.text, extracted, { source: "text", channel: "crm", achieved: body.achieved ?? null });
        const stop = await db.transaction((tx) => saveVisitReport(tx, id, user.id, report, actor));
        return ok({ stop, report });
    }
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
