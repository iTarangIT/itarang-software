/** GET / PUT /api/admin/other-finance/settings — the global prices and rules (Settings → Other Finance). */
import { z } from "zod";
import { adminCaller, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { getOtherFinancePrices, setOtherFinancePrices } from "@/lib/other-finance/settings";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async () => {
  await adminCaller();
  return ok({ prices: await getOtherFinancePrices() });
});

export const PUT = ofRoute(async (req: Request) => {
  await adminCaller();
  const patch = z
    .object({
      processing_charge: z.coerce.number().min(0).max(5000).optional(),
      disbursal_charge: z.coerce.number().min(0).max(5000).optional(),
      access_months: z.coerce.number().int().min(1).max(60).optional(),
      overdue_days: z.coerce.number().int().min(1).max(90).optional(),
      low_balance_files: z.coerce.number().int().min(0).max(50).optional(),
      min_credit_score: z.coerce.number().int().min(300).max(900).optional(),
      refund_days_after_dispatch: z.coerce.number().int().min(0).max(90).optional(),
      recharge_min: z.coerce.number().int().min(1).max(100000).optional(),
      report_rerun_days: z.coerce.number().int().min(0).max(365).optional(),
      // E-405
      gst_pct: z.coerce.number().min(0).max(28).optional(),
      renewal_charge: z.coerce.number().min(0).max(5000).optional(),
      device_request_expiry_hours: z.coerce.number().int().min(1).max(168).optional(),
      notice_helpline: z.string().trim().max(40).optional(),
      low_charge_pct: z.coerce.number().int().min(0).max(100).optional(),
      // E-408
      verification_prices: z
        .object({
          aadhaar: z.coerce.number().min(0).max(5000).optional(),
          pan: z.coerce.number().min(0).max(5000).optional(),
          bank: z.coerce.number().min(0).max(5000).optional(),
          rc: z.coerce.number().min(0).max(5000).optional(),
        })
        .optional(),
      full_file_charge: z.coerce.number().min(0).max(20000).optional(),
      default_charge_mode: z.enum(["step", "full_file"]).optional(),
    })
    .parse(await readJson(req));
  return ok({ prices: await setOtherFinancePrices(patch) });
});
