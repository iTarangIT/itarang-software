/**
 * GET /api/dealer/other-finance/collections?view=week|month|overdue|paid[&from=YYYY-MM-DD&to=YYYY-MM-DD]
 * With from/to (the page's week picker) every EMI due in the window is listed,
 * paid or not; `summary` = due · collected · pending for the window.
 */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { adoptDispatchedForDealer } from "@/lib/other-finance/adopt-dispatch";
import { istDate, resolveRange } from "@/lib/other-finance/collections-rules";
import { collections, type CollectionsView } from "@/lib/other-finance/payments";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (req: Request) => {
  const { dealerCode } = await dealerCaller();
  // Files whose battery already went out through the lead's Step 5 become active here.
  await adoptDispatchedForDealer(dealerCode);
  const sp = new URL(req.url).searchParams;
  const v = sp.get("view");
  const view: CollectionsView = v === "month" || v === "overdue" || v === "paid" ? v : "week";
  const range = sp.get("from") || sp.get("to") ? resolveRange(sp.get("from"), sp.get("to"), istDate()) : null;
  return ok({ view, ...(await collections(dealerCode, view, new Date(), range)) });
});
