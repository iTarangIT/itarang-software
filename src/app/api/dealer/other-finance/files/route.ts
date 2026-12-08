/** GET /api/dealer/other-finance/files?status=a,b&lead=<leadId> — file rows for this dealer. */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { adoptDispatchedForDealer } from "@/lib/other-finance/adopt-dispatch";
import { plansForDealer } from "@/lib/other-finance/files";
import { fileRows } from "@/lib/other-finance/views";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (req: Request) => {
  const { dealerCode } = await dealerCaller();
  // Files whose battery already went out through the lead's Step 5 become active here.
  await adoptDispatchedForDealer(dealerCode);
  const url = new URL(req.url);
  const statuses = (url.searchParams.get("status") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const leadId = url.searchParams.get("lead");
  let plans = await plansForDealer(dealerCode, statuses.length ? statuses : undefined);
  if (leadId) plans = plans.filter((p) => p.lead_id === leadId);
  return ok({ files: await fileRows(plans) });
});
