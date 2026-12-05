// GET  /api/pjp/week?start=YYYY-MM-DD[&owner=<user id>]  — the ASM's week (plan, days with lock state, stops, counts; suggestions when empty)
//      5 Dec: `owner` = a team member's plan, read only (viewedOwner decides who is in scope).
// POST /api/pjp/week                   — save a whole week at once (Off days + stops); adds to an existing plan
import { withErrorHandler } from "@/lib/api-utils";
import { notConfigured, ok, pjpOn, requirePjpViewer, requirePjpWriter, viewedOwner } from "@/lib/pjp/pjpRoute";
import { istToday, weekOf, ISO_DATE_RE } from "@/lib/pjp/pjpRules";
import { saveWeekSchema } from "@/lib/pjp/pjpSchemas";
import { listWeek, saveWeek, suggestions } from "@/lib/pjp/pjpStore";

export const dynamic = "force-dynamic";

export const GET = withErrorHandler(async (req: Request) => {
    const user = await requirePjpViewer();
    if (!(await pjpOn())) return notConfigured();
    const url = new URL(req.url);
    const start = url.searchParams.get("start");
    const anchor = start && ISO_DATE_RE.test(start) ? start : istToday();
    const { ownerId, own } = await viewedOwner(user, url.searchParams.get("owner"));
    const week = await listWeek(ownerId, weekOf(anchor).start);
    const canEdit = own && user.role === "asm";
    // 5 Dec: every week, not only an empty one — the Add stop sheet offers them per day.
    const sugg = canEdit ? await suggestions(user, week.week_start) : [];
    return ok({ ...week, suggestions: sugg, can_edit: canEdit, owner_id: ownerId });
});

export const POST = withErrorHandler(async (req: Request) => {
    const user = await requirePjpWriter();
    if (!(await pjpOn())) return notConfigured();
    const body = saveWeekSchema.parse(await req.json());
    const r = await saveWeek(user.id, body, { id: user.id, source: "crm" });
    return ok({ plan: r.plan, added: r.added, skipped: r.skipped, week: await listWeek(user.id, r.plan.period_start) });
});
