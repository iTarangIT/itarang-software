/** POST /api/admin/other-finance/files/[id]/decision — Approve · Approve with a condition · Ask for a document · Reject. */
import { z } from "zod";
import { adminCallerForFile, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { decideFile } from "@/lib/other-finance/decision";

export const dynamic = "force-dynamic";

const body = z.object({
  decision: z.enum(["approved", "approved_with_condition", "ask_document", "rejected"]),
  condition: z
    .object({
      text: z.string().trim().max(300).optional().default(""),
      min_down_pct: z.coerce.number().min(0).max(100).optional().nullable(),
      max_tenure: z.coerce.number().int().min(3).max(24).optional().nullable(),
      max_loan: z.coerce.number().positive().optional().nullable(),
    })
    .optional()
    .nullable(),
  reason: z.string().trim().max(500).optional().nullable(),
  requested_doc: z.string().trim().max(200).optional().nullable(),
});

export const POST = ofRoute(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const admin = await adminCallerForFile(id);
  const data = body.parse(await readJson(req));
  const r = await decideFile(id, { decision: data.decision, condition: data.condition ?? null, reason: data.reason ?? null, requestedDoc: data.requested_doc ?? null, by: admin.id, byName: admin.name });
  return ok(r);
});
