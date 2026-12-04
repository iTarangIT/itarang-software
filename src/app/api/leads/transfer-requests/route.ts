// GET /api/leads/transfer-requests?scope=mine|decide|all — E-402.
//   mine   = what I asked for (open + last 30 days)
//   decide = open requests I may decide (my leads, my team's leads, or every
//            one for Sales Head / Partner / CEO / Admin)
//   all    = decide + recently closed ones, for the page's history
import { withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { LEADS_PAGE_ROLES } from "@/lib/leads/access";
import { hasTransferRequests, listTransferRequests } from "@/lib/leads/transferRequests";
import { ok } from "@/lib/pjp/pjpRoute";

export const dynamic = "force-dynamic";

export const GET = withErrorHandler(async (req: Request) => {
    const user = await requireRole([...LEADS_PAGE_ROLES]);
    const raw = new URL(req.url).searchParams.get("scope");
    const scope = raw === "mine" || raw === "all" ? raw : "decide";
    const enabled = await hasTransferRequests();
    return ok({ enabled, rows: enabled ? await listTransferRequests(user, scope) : [] });
});
