// GET  /api/pjp/week?start=YYYY-MM-DD[&owner=<user id>]  — the ASM's week (plan, days with lock state, stops, counts; suggestions when empty)
//      5 Dec: `owner` = a team member's plan, read only (viewedOwner decides who is in scope).
// POST /api/pjp/week                   — save a whole week at once (Off days + stops); adds to an existing plan
import { withErrorHandler } from "@/lib/api-utils";
import { notConfigured, ok, pjpOn, requirePjpViewer, requirePjpWriter, viewedOwner } from "@/lib/pjp/pjpRoute";
import { istToday, weekOf, ISO_DATE_RE } from "@/lib/pjp/pjpRules";
import { saveWeekSchema } from "@/lib/pjp/pjpSchemas";
import { saveWeek, suggestions } from "@/lib/pjp/pjpStore";
import { canReview, weekView } from "@/lib/pjp/pjpReview";

export const dynamic = "force-dynamic";

export const GET = withErrorHandler(async (req: Request) => {
    const user = await requirePjpViewer();
    if (!(await pjpOn())) return notConfigured();
    const url = new URL(req.url);
    const start = url.searchParams.get("start");
    const anchor = start && ISO_DATE_RE.test(start) ? start : istToday();
    const { ownerId, own } = await viewedOwner(user, url.searchParams.get("owner"));
    // E-403 (7 Dec): the week comes enriched — new / repeat, previous visit, the day's lead
    // activity, outcome, daily target flags, review state.
    const week = await weekView(ownerId, weekOf(anchor).start);
    const canEdit = own && user.role === "asm";
    // 5 Dec: every week, not only an empty one — the Add stop sheet offers them per day.
    const sugg = canEdit ? await suggestions(user, week.week_start) : [];
    const can_review = !own && week.plan ? await canReview(user, ownerId) : false;
    return ok({ ...week, suggestions: sugg, can_edit: canEdit, can_review, owner_id: ownerId });
});

export const POST = withErrorHandler(async (req: Request) => {
    const user = await requirePjpWriter();
    if (!(await pjpOn())) return notConfigured();
    const body = saveWeekSchema.parse(await req.json());
    const r = await saveWeek(user.id, body, { id: user.id, source: "crm" });
    return ok({ plan: r.plan, added: r.added, skipped: r.skipped, week: await weekView(user.id, r.plan.period_start) });
});
