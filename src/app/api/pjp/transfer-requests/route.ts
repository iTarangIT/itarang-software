// POST /api/pjp/transfer-requests — E-402: the ASM asks for a dealer whose lead
// someone else owns, from the Add stop sheet. The owner and the Sales Head /
// Partner / CEO get a bell + email with Approve / Decline; once approved the
// ASM adds the stop himself. 503 not_configured until E-402 is applied.
import { z } from "zod";
import { withErrorHandler } from "@/lib/api-utils";
import { notConfigured, ok, pjpOn, requirePjpWriter } from "@/lib/pjp/pjpRoute";
import { PJP_PURPOSES, ISO_DATE_RE } from "@/lib/pjp/pjpRules";
import { TRANSFER_NOTE_MAX } from "@/lib/leads/transferRequestRules";
import { createTransferRequest, hasTransferRequests } from "@/lib/leads/transferRequests";

export const dynamic = "force-dynamic";

const Body = z.object({
    lead_id: z.string().trim().min(1).max(255),
    note: z.string().trim().max(TRANSFER_NOTE_MAX).nullish(),
    planned_date: z.string().regex(ISO_DATE_RE).nullish(),
    purpose: z.enum(PJP_PURPOSES).nullish(),
});

export const POST = withErrorHandler(async (req: Request) => {
    const user = await requirePjpWriter();
    if (!(await pjpOn()) || !(await hasTransferRequests())) return notConfigured();
    const body = Body.parse(await req.json());
    const out = await createTransferRequest({
        user,
        leadId: body.lead_id,
        note: body.note ?? null,
        context: { source: "pjp", planned_date: body.planned_date ?? null, purpose: body.purpose ?? null },
    });
    return ok(out, out.created ? 201 : 200);
});
