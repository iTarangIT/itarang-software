// GET /api/pjp/team?week=YYYY-MM-DD[&member=<user id>] — E-403: the manager's PJP summary (E).
// One row per ASM in the viewer's team scope: review status, planned vs target, new vs
// repeat, outcomes, and the day-wise stops with previous visit + the day's lead activity.
// An ASM gets their own row only.
import { withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { teamScopeFor } from "@/lib/team/teamLeads";
import { PJP_VIEW_ROLES, notConfigured, ok, pjpOn } from "@/lib/pjp/pjpRoute";
import { ISO_DATE_RE, istToday, weekOf } from "@/lib/pjp/pjpRules";
import { hasPjpReview, teamWeek } from "@/lib/pjp/pjpReview";

export const dynamic = "force-dynamic";

export const GET = withErrorHandler(async (req: Request) => {
    const user = await requireRole([...PJP_VIEW_ROLES, "partner"]);
    if (!(await pjpOn())) return notConfigured();
    const sp = new URL(req.url).searchParams;
    const week = sp.get("week");
    const start = weekOf(week && ISO_DATE_RE.test(week) ? week : istToday()).start;
    const member = (sp.get("member") ?? "").trim();
    const scope = await teamScopeFor(user);
    let rows = await teamWeek(user, scope, start);
    if (member) rows = rows.filter((r) => r.owner.id === member);
    return ok({ week_start: start, today: istToday(), rows, review_enabled: await hasPjpReview(), all: scope.all, me: user.id });
});
