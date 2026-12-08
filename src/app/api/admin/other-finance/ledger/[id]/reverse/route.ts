/** POST /api/admin/other-finance/ledger/[id]/reverse { reason } — Admin reverses one wallet line (a wrong charge). */
import { z } from "zod";
import { adminCaller, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { reverseLedgerLine } from "@/lib/other-finance/wallet";

export const dynamic = "force-dynamic";

export const POST = ofRoute(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const admin = await adminCaller();
  const { id } = await ctx.params;
  const { reason } = z.object({ reason: z.string().trim().min(3, "Say why").max(300) }).parse(await readJson(req));
  return ok(await reverseLedgerLine({ ledgerId: id, reason, postedBy: admin.id }));
});
