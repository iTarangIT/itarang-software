/** GET /api/dealer/other-finance/batteries — Battery Monitoring (doc §6.2): every file inside its access period. */
import { dealerCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { adoptDispatchedForDealer } from "@/lib/other-finance/adopt-dispatch";
import { batteryMonitoring } from "@/lib/other-finance/battery";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async () => {
  const { dealerCode } = await dealerCaller();
  // Files whose battery already went out through the lead's Step 5 become active here.
  await adoptDispatchedForDealer(dealerCode);
  const view = await batteryMonitoring(dealerCode);
  return ok({ ...view, iot_connected: !!process.env.IOT_DATABASE_URL });
});
