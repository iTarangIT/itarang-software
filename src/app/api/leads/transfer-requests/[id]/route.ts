// POST /api/leads/transfer-requests/[id] { action: approve | decline | cancel, note? } — E-402.
// Approve = the lead is reassigned to the requester through reassignLead (same
// touchpoint and rules as a manual reassign). The bell's inline buttons post here.
import { z } from "zod";
import { errorResponse, withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { LEADS_PAGE_ROLES } from "@/lib/leads/access";
import { DECISION_NOTE_MAX } from "@/lib/leads/transferRequestRules";
import { TransferRequestError, decideTransferRequest } from "@/lib/leads/transferRequests";
import { ok } from "@/lib/pjp/pjpRoute";

export const dynamic = "force-dynamic";

const Body = z.object({
    action: z.enum(["approve", "decline", "cancel"]),
    note: z.string().trim().max(DECISION_NOTE_MAX).nullish(),
});

export const POST = withErrorHandler(async (req: Request, ctx: { params: Promise<{ id: string }> | { id: string } }) => {
    const user = await requireRole([...LEADS_PAGE_ROLES]);
    const { id } = await ctx.params;
    if (!/^[0-9a-f-]{36}$/i.test(id ?? "")) return errorResponse("Request id required", 400);
    const body = Body.parse(await req.json().catch(() => ({})));
    try {
        const request = await decideTransferRequest({ id, user, action: body.action, note: body.note ?? null });
        return ok({ request });
    } catch (e) {
        if (e instanceof TransferRequestError) return errorResponse(e.message, e.status);
        throw e;
    }
});
