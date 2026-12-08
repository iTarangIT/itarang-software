/** GET /api/dealer/other-finance/collections?view=week|month|overdue|paid */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { adoptDispatchedForDealer } from "@/lib/other-finance/adopt-dispatch";
import { collections, type CollectionsView } from "@/lib/other-finance/payments";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (req: Request) => {
  const { dealerCode } = await dealerCaller();
  // Files whose battery already went out through the lead's Step 5 become active here.
  await adoptDispatchedForDealer(dealerCode);
  const v = new URL(req.url).searchParams.get("view");
  const view: CollectionsView = v === "month" || v === "overdue" || v === "paid" ? v : "week";
  return ok({ view, ...(await collections(dealerCode, view)) });
});
