/** POST /api/admin/other-finance/files/[id]/run-credit-report { reason? } — the manual button (doc §4.3). */
import { z } from "zod";
import { adminCallerForFile, fail, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { runCreditReport } from "@/lib/other-finance/credit-report";

export const dynamic = "force-dynamic";

export const POST = ofRoute(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const admin = await adminCallerForFile(id);
  const { reason } = z.object({ reason: z.string().trim().max(300).optional().nullable() }).parse(await readJson(req));
  const r = await runCreditReport(id, { by: admin.id, byName: admin.name, mode: "manual", reason: reason ?? null });
  if (!r.ok) return fail(r.error, r.code === "insufficient_funds" || r.code === "wallet" ? 402 : 409, r.code);
  return ok(r);
});
