/**
 * /api/admin/other-finance/dealers/[code]
 *   GET  → switches, prices, wallet, ledger, files
 *   PUT  { enabled?, auto_credit_report?, auto_approve?, customer_reminders?, overdue_days?, processing_charge?, disbursal_charge?, access_months?, min_credit_score?, required_docs? }
 *   POST { amount, reason } → manual credit (Add credit)
 */
import { z } from "zod";
import { adminCaller, dealerNames, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { effectivePrices, getDealerConfig, setDealerConfig } from "@/lib/other-finance/settings";
import { getOrCreateDealerWallet, ledger, n, postManualCredit, walletSummary } from "@/lib/other-finance/wallet";
import { plansForDealer, advanceWaitingFiles } from "@/lib/other-finance/files";
import { fileRows } from "@/lib/other-finance/views";
import { notifyRechargeReceived } from "@/lib/other-finance/notify";

export const dynamic = "force-dynamic";

async function snapshot(code: string) {
  const cfg = await getDealerConfig(code);
  const [prices, wallet, lines, plans, names] = await Promise.all([effectivePrices(code, cfg), walletSummary(code), ledger(code, { limit: 200 }), plansForDealer(code), dealerNames([code])]);
  const d = names.get(code);
  return { dealer: { code, name: d?.company ?? code, owner: d?.owner ?? null, phone: d?.phone ?? null }, config: cfg, prices, wallet, ledger: lines, files: await fileRows(plans) };
}

export const GET = ofRoute(async (_req: Request, ctx: { params: Promise<{ code: string }> }) => {
  await adminCaller();
  const { code } = await ctx.params;
  return ok(await snapshot(decodeURIComponent(code)));
});

const nullableNum = (min: number, max: number) => z.coerce.number().min(min).max(max).optional().nullable();

export const PUT = ofRoute(async (req: Request, ctx: { params: Promise<{ code: string }> }) => {
  const admin = await adminCaller();
  const { code: raw } = await ctx.params;
  const code = decodeURIComponent(raw);
  const patch = z
    .object({
      enabled: z.boolean().optional(),
      auto_credit_report: z.boolean().optional(),
      auto_approve: z.boolean().optional(),
      customer_reminders: z.boolean().optional(),
      overdue_days: nullableNum(1, 90),
      processing_charge: nullableNum(0, 5000),
      disbursal_charge: nullableNum(0, 5000),
      access_months: nullableNum(1, 60),
      min_credit_score: nullableNum(300, 900),
      // E-408 — null = Settings default / universal price
      charge_mode: z.enum(["step", "full_file"]).optional().nullable(),
      full_file_charge: nullableNum(0, 20000),
      verification_prices: z
        .object({
          aadhaar: z.coerce.number().min(0).max(5000).optional(),
          pan: z.coerce.number().min(0).max(5000).optional(),
          bank: z.coerce.number().min(0).max(5000).optional(),
          rc: z.coerce.number().min(0).max(5000).optional(),
        })
        .optional()
        .nullable(),
      required_docs: z.array(z.string().trim().min(1).max(60)).max(20).optional().nullable(),
      reminder_settings: z
        .object({ sms: z.boolean(), whatsapp: z.boolean(), kinds: z.array(z.enum(["due_3d", "due_today", "overdue_1", "overdue_3", "overdue_7", "received"])).max(6) })
        .optional()
        .nullable(),
      alert_prefs: z.object({ offline: z.boolean(), out_of_city: z.boolean(), deep_discharge: z.boolean(), over_temp: z.boolean(), health: z.boolean() }).optional().nullable(),
    })
    .parse(await readJson(req));
  await setDealerConfig(code, patch, admin.id);
  if (patch.enabled) await getOrCreateDealerWallet(code);
  return ok(await snapshot(code));
});

export const POST = ofRoute(async (req: Request, ctx: { params: Promise<{ code: string }> }) => {
  const admin = await adminCaller();
  const { code: raw } = await ctx.params;
  const code = decodeURIComponent(raw);
  const { amount, reason } = z.object({ amount: z.coerce.number().positive().max(500000), reason: z.string().trim().min(3, "Say why").max(300) }).parse(await readJson(req));
  const line = await postManualCredit({ dealerCode: code, amount, reason, description: `Credit by iTarang (${admin.name ?? admin.role}): ${reason}`, postedBy: admin.id });
  const advanced = await advanceWaitingFiles(code);
  const firstLead = advanced.find((a) => a.plan)?.plan.lead_id ?? null;
  void notifyRechargeReceived(code, amount, n(line?.balance_after ?? 0), firstLead);
  return ok({ ledger_id: line?.id ?? null, balance_after: n(line?.balance_after ?? 0), advanced: advanced.length, ...(await snapshot(code)) }, 201);
});
