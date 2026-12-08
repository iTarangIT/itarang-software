/** GET /api/admin/other-finance/emi-book?dealer=&status=active|closed&overdue=1 — read-only EMI book across dealers. */
import { adminCaller, dealerNames, ofRoute, ok } from "@/lib/other-finance/api";
import { emiBook, listInstallments, listPayments, ageRows } from "@/lib/other-finance/payments";
import { effectivePrices } from "@/lib/other-finance/settings";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (req: Request) => {
  await adminCaller();
  const url = new URL(req.url);
  const planId = url.searchParams.get("plan");
  if (planId) {
    const [inst, pays] = await Promise.all([listInstallments(planId), listPayments(planId)]);
    const dealer = inst[0] ? null : null;
    void dealer;
    return ok({ schedule: inst, payments: pays });
  }
  const status = url.searchParams.get("status");
  const rows = await emiBook({
    dealerCode: url.searchParams.get("dealer"),
    status: status === "active" || status === "closed" ? status : null,
    overdueOnly: url.searchParams.get("overdue") === "1",
  });
  const names = await dealerNames(rows.map((r) => r.plan.dealer_code));
  const out = rows.map((r) => ({ ...r, dealer_name: names.get(r.plan.dealer_code)?.company ?? r.plan.dealer_code }));
  const totals = {
    files: out.length,
    outstanding: out.reduce((s, r) => s + r.progress.outstanding, 0),
    overdue_files: out.filter((r) => r.progress.overdue_count > 0).length,
    overdue_amount: out.reduce((s, r) => s + r.progress.overdue_amount, 0),
  };
  void ageRows; void effectivePrices;
  return ok({ rows: out, totals });
});
