/** GET /api/dealer/other-finance/stock — batteries the dealer can put on a plan (live stock). */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { listDealerBatteries } from "@/lib/inventory/dealer-stock";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async () => {
  const { dealerCode } = await dealerCaller();
  const rows = await listDealerBatteries({ dealerId: dealerCode });
  return ok({
    batteries: rows.map((r) => ({
      serial: r.serial_number,
      model: r.model_name,
      type: r.model_type,
      price: r.price == null ? null : Number(r.price),
      voltage_v: r.voltage_v ?? null,
      capacity_ah: r.capacity_ah ?? null,
      warranty_months: r.warranty_months ?? null,
    })),
  });
});
