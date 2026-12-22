/** POST /api/admin/other-finance/files/[id]/recheck — re-run the gates (consent → documents → wallet → report). */
import { adminCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { advanceFile } from "@/lib/other-finance/files";

export const dynamic = "force-dynamic";

export const POST = ofRoute(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  await adminCaller();
  const { id } = await ctx.params;
  return ok(await advanceFile(id, { trigger: "admin" }));
});
