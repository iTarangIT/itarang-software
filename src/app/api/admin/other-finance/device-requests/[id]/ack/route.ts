/** POST /api/admin/other-finance/device-requests/[id]/ack { ok: boolean, message? } — Admin marks the device result by hand (until the IoT adapter ACKs). */
import { z } from "zod";
import { adminCaller, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { ackRequest } from "@/lib/other-finance/device-requests";

export const dynamic = "force-dynamic";

export const POST = ofRoute(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const user = await adminCaller();
  const { id } = await ctx.params;
  const b = z.object({ ok: z.boolean(), message: z.string().trim().max(500).optional().nullable() }).parse(await readJson(req));
  return ok({ request: await ackRequest(id, { ok: b.ok, message: b.message ?? null, by: user.id }) });
});
