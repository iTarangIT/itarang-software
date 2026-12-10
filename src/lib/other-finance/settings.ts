/**
 * Other Finance — prices and global defaults (docs/other-finance-plan-v3.html §4, §9.3).
 *
 * One `app_settings` blob, key `other_finance_prices`, edited at Settings →
 * Other Finance by Admin / Sales Head. A dealer row in
 * `other_finance_dealer_configs` may override the per-file prices, the access
 * period, the overdue days and the minimum score (NULL = use the default).
 *
 * The ₹ amounts are PLACEHOLDERS until Kartik fixes them (doc §14 open items
 * 1–2): ₹40 processing + ₹60 disbursal = the doc's worked example (₹100 per
 * file, ₹1,000 = 10 files). Same get-never-throws / set-merges contract as
 * src/lib/kyc/auto-approval-settings.ts.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { appSettings, otherFinanceDealerConfigs } from "@/lib/db/schema";
import { mergePrices, type ChargeMode, type VerificationType, type EffectivePrices, type OtherFinancePrices, normalizeOtherFinancePrices, DEFAULT_OTHER_FINANCE_PRICES, OTHER_FINANCE_SETTINGS_KEY } from "./rules";

export * from "./rules";

/** Read the global defaults. Never throws. */
export async function getOtherFinancePrices(): Promise<OtherFinancePrices> {
  try {
    const [row] = await db
      .select({ value: appSettings.value })
      .from(appSettings)
      .where(eq(appSettings.key, OTHER_FINANCE_SETTINGS_KEY))
      .limit(1);
    return normalizeOtherFinancePrices(row?.value);
  } catch (err) {
    console.error("[other-finance] failed to read prices:", err);
    return { ...DEFAULT_OTHER_FINANCE_PRICES };
  }
}

export async function setOtherFinancePrices(patch: Record<string, unknown>): Promise<OtherFinancePrices> {
  const current = await getOtherFinancePrices();
  const next = normalizeOtherFinancePrices(patch, current);
  const now = new Date();
  await db
    .insert(appSettings)
    .values({ key: OTHER_FINANCE_SETTINGS_KEY, value: next, updated_at: now })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: next, updated_at: now } });
  return next;
}

// ── Per-dealer configuration ─────────────────────────────────────────────────

export type DealerConfigRow = typeof otherFinanceDealerConfigs.$inferSelect;

// 10 Dec 2026 — Other/Self Finance is ON for every dealer (house dealers and the
// iTarang sales people acting under them included) unless Admin switches a
// dealer OFF at Settings → Other Finance. It used to be opt-in per dealer.
export const DEFAULT_DEALER_CONFIG = {
  enabled: true,
  auto_credit_report: true,
  auto_approve: false,
  customer_reminders: false,
} as const;

/** The dealer's row, or the defaults (enabled) when none exists. */
export async function getDealerConfig(dealerCode: string): Promise<DealerConfigRow> {
  const [row] = await db
    .select()
    .from(otherFinanceDealerConfigs)
    .where(eq(otherFinanceDealerConfigs.dealer_code, dealerCode))
    .limit(1);
  if (row) return row;
  const now = new Date();
  return {
    dealer_code: dealerCode,
    ...DEFAULT_DEALER_CONFIG,
    overdue_days: null,
    processing_charge: null,
    disbursal_charge: null,
    access_months: null,
    min_credit_score: null,
    required_docs: null,
    reminder_settings: null,
    alert_prefs: null,
    charge_mode: null,
    full_file_charge: null,
    verification_prices: null,
    updated_by: null,
    created_at: now,
    updated_at: now,
  };
}

export interface DealerConfigPatch {
  enabled?: boolean;
  auto_credit_report?: boolean;
  auto_approve?: boolean;
  customer_reminders?: boolean;
  overdue_days?: number | null;
  processing_charge?: number | null;
  disbursal_charge?: number | null;
  access_months?: number | null;
  min_credit_score?: number | null;
  required_docs?: string[] | null;
  /** E-405 — reminder channels + kinds; null = defaults (SMS on, WhatsApp on, every kind). */
  reminder_settings?: ReminderSettings | null;
  /** E-405 — which battery alerts reach the dealer; null = defaults (offline + out of city on). */
  alert_prefs?: AlertPrefs | null;
  /** E-408 — 'step' | 'full_file'; null = Settings default. */
  charge_mode?: ChargeMode | null;
  full_file_charge?: number | null;
  /** E-408 — partial per-check overrides; null = universal prices. */
  verification_prices?: Partial<Record<VerificationType, number>> | null;
}

export interface ReminderSettings { sms: boolean; whatsapp: boolean; kinds: string[] }
export interface AlertPrefs { offline: boolean; out_of_city: boolean; deep_discharge: boolean; over_temp: boolean; health: boolean }
export const DEFAULT_REMINDER_SETTINGS: ReminderSettings = { sms: true, whatsapp: true, kinds: ["due_3d", "due_today", "overdue_1", "overdue_3", "overdue_7", "received"] };
export const DEFAULT_ALERT_PREFS: AlertPrefs = { offline: true, out_of_city: true, deep_discharge: false, over_temp: false, health: false };
export function reminderSettingsOf(cfg: { reminder_settings?: unknown } | null | undefined): ReminderSettings {
  const r = (cfg?.reminder_settings ?? {}) as Partial<ReminderSettings>;
  return { sms: r.sms ?? DEFAULT_REMINDER_SETTINGS.sms, whatsapp: r.whatsapp ?? DEFAULT_REMINDER_SETTINGS.whatsapp, kinds: Array.isArray(r.kinds) ? r.kinds.filter((k) => typeof k === "string") : DEFAULT_REMINDER_SETTINGS.kinds };
}
export function alertPrefsOf(cfg: { alert_prefs?: unknown } | null | undefined): AlertPrefs {
  const r = (cfg?.alert_prefs ?? {}) as Partial<AlertPrefs>;
  return { ...DEFAULT_ALERT_PREFS, ...Object.fromEntries(Object.entries(r).filter(([, v]) => typeof v === "boolean")) } as AlertPrefs;
}

export async function setDealerConfig(
  dealerCode: string,
  patch: DealerConfigPatch,
  updatedBy: string | null,
): Promise<DealerConfigRow> {
  const now = new Date();
  const toNum = (v: number | null | undefined) =>
    v === undefined ? undefined : v === null ? null : String(Math.max(0, Number(v) || 0));
  const toInt = (v: number | null | undefined) =>
    v === undefined ? undefined : v === null ? null : Math.max(0, Math.round(Number(v) || 0));
  const values = {
    enabled: patch.enabled,
    auto_credit_report: patch.auto_credit_report,
    auto_approve: patch.auto_approve,
    customer_reminders: patch.customer_reminders,
    overdue_days: toInt(patch.overdue_days),
    processing_charge: toNum(patch.processing_charge),
    disbursal_charge: toNum(patch.disbursal_charge),
    access_months: toInt(patch.access_months),
    min_credit_score: toInt(patch.min_credit_score),
    required_docs: patch.required_docs === undefined ? undefined : patch.required_docs,
    reminder_settings: patch.reminder_settings === undefined ? undefined : patch.reminder_settings,
    alert_prefs: patch.alert_prefs === undefined ? undefined : patch.alert_prefs,
    charge_mode: patch.charge_mode === undefined ? undefined : patch.charge_mode,
    full_file_charge: toNum(patch.full_file_charge),
    verification_prices: patch.verification_prices === undefined ? undefined : patch.verification_prices,
    updated_by: updatedBy,
    updated_at: now,
  };
  const set = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined));
  await db
    .insert(otherFinanceDealerConfigs)
    .values({ dealer_code: dealerCode, ...set })
    .onConflictDoUpdate({ target: otherFinanceDealerConfigs.dealer_code, set });
  return getDealerConfig(dealerCode);
}

/** The prices that apply to ONE dealer: global defaults with the dealer's overrides. */
export async function effectivePrices(dealerCode: string, cfg?: DealerConfigRow): Promise<EffectivePrices> {
  const [global, dealer] = await Promise.all([getOtherFinancePrices(), cfg ? Promise.resolve(cfg) : getDealerConfig(dealerCode)]);
  return mergePrices(global, dealer);
}

