/** POST /api/admin/other-finance/device-requests/[id]/decision { approve: boolean, reason? } — Sales Head / Admin / CEO. */
import { z } from "zod";
import { adminCaller, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { decideRequest } from "@/lib/other-finance/device-requests";
import { STATUS_LABEL } from "@/lib/other-finance/device-rules";

export const dynamic = "force-dynamic";

export const POST = ofRoute(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const user = await adminCaller();
  const { id } = await ctx.params;
  const b = z.object({ approve: z.boolean(), reason: z.string().trim().max(500).optional().nullable() }).parse(await readJson(req));
  const request = await decideRequest(id, { approve: b.approve, reason: b.reason ?? null, by: user.id, byName: user.name });
  return ok({ request, status_label: STATUS_LABEL[request.status as keyof typeof STATUS_LABEL] ?? request.status });
});
