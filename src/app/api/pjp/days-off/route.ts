// POST /api/pjp/days-off { date, reason | null } — mark an open day Off (or working again).
import { withErrorHandler } from "@/lib/api-utils";
import { db } from "@/lib/db";
import { notConfigured, ok, pjpOn, requirePjpWriter } from "@/lib/pjp/pjpRoute";
import { dayOffSchema } from "@/lib/pjp/pjpSchemas";
import { setDayOff } from "@/lib/pjp/pjpStore";

export const dynamic = "force-dynamic";

export const POST = withErrorHandler(async (req: Request) => {
    const user = await requirePjpWriter();
    if (!(await pjpOn())) return notConfigured();
    const body = dayOffSchema.parse(await req.json());
    const plan = await db.transaction((tx) => setDayOff(tx, user.id, body.date, body.reason, { id: user.id, source: "crm" }));
    return ok({ plan });
});
