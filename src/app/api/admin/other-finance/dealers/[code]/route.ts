/**
 * /api/admin/other-finance/dealers/[code]
 *   GET  → switches, prices, wallet, ledger, files
 *   PUT  the dealer's configuration: checks, payment plan, amounts, recharge, WhatsApp
 *        messages + templates, reminders (E-409). Admin / Sales Head / CEO only — no
 *        dealer route writes any of these.
 *   POST { amount, reason } → manual credit (Add credit)
 */
import { z } from "zod";
import { adminCaller, dealerNames, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { CHECK_KEYS, effectivePrices, getDealerConfig, getOtherFinancePrices, mergePrices, rupees, setDealerConfig } from "@/lib/other-finance/settings";
import { getAutoRecharge, saveAutoRecharge } from "@/lib/other-finance/auto-recharge";
import { OfError } from "@/lib/other-finance/errors";
import { chargeLabel } from "@/lib/other-finance/payment-structure";
import { OF_WA_EVENT_KEYS } from "@/lib/other-finance/wa-config";
import { EMI_MESSAGE_KINDS } from "@/lib/emi-messages/rules";
import { getOrCreateDealerWallet, ledger, n, postManualCredit, walletSummary } from "@/lib/other-finance/wallet";
import { plansForDealer, advanceWaitingFiles, applyChecksToWaitingFiles } from "@/lib/other-finance/files";
import { fileRows } from "@/lib/other-finance/views";
import { notifyRechargeReceived } from "@/lib/other-finance/notify";

export const dynamic = "force-dynamic";

async function snapshot(code: string) {
  const cfg = await getDealerConfig(code);
  const [prices, wallet, lines, plans, names, defaults, autoRecharge] = await Promise.all([effectivePrices(code, cfg), walletSummary(code), ledger(code, { limit: 200 }), plansForDealer(code), dealerNames([code]), getOtherFinancePrices(), getAutoRecharge(code)]);
  const d = names.get(code);
  return { dealer: { code, name: d?.company ?? code, owner: d?.owner ?? null, phone: d?.phone ?? null }, config: cfg, prices, defaults, auto_recharge: autoRecharge, wallet, ledger: lines.map((l) => ({ ...l, payment_label: chargeLabel(l) })), files: await fileRows(plans) };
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
  const { auto_recharge, ...patch } = z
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
      // E-409 — null = the default
      required_checks: z.array(z.enum(CHECK_KEYS)).max(CHECK_KEYS.length).optional().nullable(),
      recharge_amount: nullableNum(1, 200000),
      wa_notifications: z.partialRecord(z.enum(OF_WA_EVENT_KEYS), z.boolean()).optional().nullable(),
      wa_templates: z.partialRecord(z.enum([...OF_WA_EVENT_KEYS, ...EMI_MESSAGE_KINDS]), z.enum(["dedicated", "general"])).optional().nullable(),
      auto_recharge: z.object({ enabled: z.boolean(), threshold: z.coerce.number().min(0).max(1000000).nullable() }).optional(),
      required_docs: z.array(z.string().trim().min(1).max(60)).max(20).optional().nullable(),
      reminder_settings: z
        .object({ sms: z.boolean(), whatsapp: z.boolean(), kinds: z.array(z.enum(["due_3d", "due_today", "overdue_1", "overdue_3", "overdue_7", "received"])).max(6) })
        .optional()
        .nullable(),
      alert_prefs: z.object({ offline: z.boolean(), out_of_city: z.boolean(), deep_discharge: z.boolean(), over_temp: z.boolean(), health: z.boolean() }).optional().nullable(),
    })
    .parse(await readJson(req));
  // One recharge must cover at least one file, or the dealer pays and is still stuck.
  if (patch.recharge_amount) {
    const current = await getDealerConfig(code);
    const next = mergePrices(await getOtherFinancePrices(), { ...current, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) });
    if (patch.recharge_amount < next.per_file) throw new OfError(`The recharge amount ${rupees(patch.recharge_amount)} does not cover one file (${rupees(next.per_file)}).`, 400, "recharge_too_small");
  }
  if (auto_recharge?.enabled && !auto_recharge.threshold) throw new OfError("Set the balance below which the wallet recharges.", 400, "threshold_required");
  await setDealerConfig(code, patch, admin.id);
  if (auto_recharge) await saveAutoRecharge(code, auto_recharge);
  if (patch.enabled) await getOrCreateDealerWallet(code);
  // A check switched off also stops holding back files already submitted.
  const waiting = patch.required_checks !== undefined ? await applyChecksToWaitingFiles(code) : { changed: 0, released: 0 };
  return ok({ ...(await snapshot(code)), files_released: waiting.released });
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
