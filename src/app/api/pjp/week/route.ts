// GET  /api/pjp/week?start=YYYY-MM-DD  — the ASM's week (plan, days with lock state, stops, counts; suggestions when empty)
// POST /api/pjp/week                   — save a whole week at once (Off days + stops); adds to an existing plan
import { withErrorHandler } from "@/lib/api-utils";
import { notConfigured, ok, pjpOn, requirePjpViewer, requirePjpWriter } from "@/lib/pjp/pjpRoute";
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
    const week = await listWeek(user.id, weekOf(anchor).start);
    // 5 Dec: every week, not only an empty one — the Add stop sheet offers them per day.
    const sugg = user.role === "asm" ? await suggestions(user, week.week_start) : [];
    return ok({ ...week, suggestions: sugg, can_edit: user.role === "asm" });
});

export const POST = withErrorHandler(async (req: Request) => {
    const user = await requirePjpWriter();
    if (!(await pjpOn())) return notConfigured();
    const body = saveWeekSchema.parse(await req.json());
    const r = await saveWeek(user.id, body, { id: user.id, source: "crm" });
    return ok({ plan: r.plan, added: r.added, skipped: r.skipped, week: await listWeek(user.id, r.plan.period_start) });
});
