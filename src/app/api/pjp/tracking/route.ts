// GET /api/pjp/tracking — PJP changes across weeks and ASMs (5 Dec).
// ?from&to&dateBy=planned|changed&member&q&action&source ; ?format=csv downloads.
// Scope: the Team pages' teamScopeFor (own plan / team / everyone). Who may
// open it = who may open the Team pages, so an ASM, Sales Manager, Sales
// Head, Partner, CEO and Admin all land here from their own menus.
import { requireRole } from "@/lib/auth-utils";
import { successResponse, withErrorHandler } from "@/lib/api-utils";
import { LEADS_PAGE_ROLES } from "@/lib/leads/access";
import { notConfigured, pjpOn } from "@/lib/pjp/pjpRoute";
import { listPjpHistory, pjpHistoryCsv, trackingFiltersFromParams, trackingPeople, TRACKING_EXPORT_LIMIT } from "@/lib/pjp/pjpTracking";
import { csvResponse } from "@/lib/team/teamCsv";
import { teamScopeFor } from "@/lib/team/teamLeads";

export const dynamic = "force-dynamic";

export const GET = withErrorHandler(async (req: Request) => {
    const user = await requireRole([...LEADS_PAGE_ROLES]);
    if (!(await pjpOn())) return notConfigured();
    const sp = new URL(req.url).searchParams;
    const scope = await teamScopeFor(user);
    const filters = trackingFiltersFromParams(sp);
    if (sp.get("format") === "csv") {
        const r = await listPjpHistory(scope, filters, TRACKING_EXPORT_LIMIT);
        return csvResponse(pjpHistoryCsv(r.rows, r.truncated), `pjp-tracking-${filters.from}-to-${filters.to}.csv`);
    }
    const [r, people] = await Promise.all([listPjpHistory(scope, filters), trackingPeople(scope)]);
    return successResponse({ ...r, filters, people, all: scope.all, me: user.id });
});
