/**
 * Other Finance — PURE price/wallet rules (no I/O) so they can be unit-tested
 * without a database. settings.ts and wallet.ts re-export them.
 */
export const OTHER_FINANCE_SETTINGS_KEY = "other_finance_prices";

export interface OtherFinancePrices {
  /** ₹ debited when the credit report + document checks run (step 5). */
  processing_charge: number;
  /** ₹ debited when the battery is dispatched (step 11); buys the access period. */
  disbursal_charge: number;
  /** Months of full access per disbursed file. */
  access_months: number;
  /** N — overdue days before a switch-off may be requested (Phase 2). */
  overdue_days: number;
  /** Low-balance alert when fewer than this many files can be processed. */
  low_balance_files: number;
  /** Minimum credit score shown to the dealer / used by auto-approve. */
  min_credit_score: number;
  /** Disbursal charge refunded when a dispatched file is cancelled within this many days. */
  refund_days_after_dispatch: number;
  /** ₹ per wallet recharge for a dealer with no amount of his own (E-409). */
  recharge_default: number;
  /** A second report on the same file inside this window needs a reason. */
  report_rerun_days: number;
  // ── E-405 Phase 2 / 3 ──
  /** GST % included in every price; shown on receipts and the monthly statement. */
  gst_pct: number;
  /** ₹ charged from the wallet to renew a file's access for another access period. 0 = renewal is free. */
  renewal_charge: number;
  /** Hours a device request stays with the Sales Head before it expires. */
  device_request_expiry_hours: number;
  /** Helpline printed in the customer notice before a switch-off. */
  notice_helpline: string;
  /** Battery SOC % below which the optional "please charge" line is offered. */
  low_charge_pct: number;
  // ── E-408 Kartik review (10 Dec 2026) ──
  /** ₹ per individual check, charged once per file on the first SUCCESSFUL result ("step by step" mode). */
  verification_prices: VerificationPrices;
  /** ₹ one-time fee for a complete file (verification → disbursal), charged at KYC Submit ("full file" mode). */
  full_file_charge: number;
  /** Charge mode for dealers the Sales Head has not set one for. */
  default_charge_mode: ChargeMode;
}

export type ChargeMode = "step" | "full_file";
export const CHARGE_MODES: ChargeMode[] = ["step", "full_file"];
/** The individually priced checks. The credit report keeps `processing_charge`. */
export const VERIFICATION_TYPES = ["aadhaar", "pan", "bank", "rc"] as const;
export type VerificationType = (typeof VERIFICATION_TYPES)[number];
export type VerificationPrices = Record<VerificationType, number>;
export const VERIFICATION_LABELS: Record<VerificationType, string> = { aadhaar: "Aadhaar (DigiLocker)", pan: "PAN", bank: "Bank account", rc: "RC" };
export const DEFAULT_VERIFICATION_PRICES: VerificationPrices = { aadhaar: 20, pan: 20, bank: 20, rc: 20 };
/** Every check a file can need: the priced four + the credit report. */
export const CHECK_KEYS = [...VERIFICATION_TYPES, "credit_report"] as const;
export type CheckKey = (typeof CHECK_KEYS)[number];
export const CHECK_LABELS: Record<CheckKey, string> = { ...VERIFICATION_LABELS, credit_report: "Credit report (CIBIL)" };
/** E-409 — the Sales Head's list of checks; anything that is not a list = every check. */
export function normalizeChecks(raw: unknown): CheckKey[] {
  if (!Array.isArray(raw)) return [...CHECK_KEYS];
  return CHECK_KEYS.filter((k) => raw.includes(k));
}
/** 31 Dec 2026 — always asked: the dealer's plan opens only once both are verified. The Sales Head cannot switch them off. */
export const IDENTITY_CHECKS = ["aadhaar", "pan"] as const;
export const isIdentityCheck = (k: CheckKey): boolean => (IDENTITY_CHECKS as readonly string[]).includes(k);
export const withIdentity = (checks: CheckKey[]): CheckKey[] => CHECK_KEYS.filter((k) => checks.includes(k) || isIdentityCheck(k));
/**
 * The checks that apply to ONE file: frozen at KYC Submit, else the dealer's
 * current setting. Files submitted before E-409 were stamped with every check by
 * the migration. (charge_mode is no sign of Submit: openFile stamps it.)
 */
export function planChecks(plan: { required_checks?: unknown } | null | undefined, prices: { checks: CheckKey[] }): CheckKey[] {
  return withIdentity(checksAtSubmit(plan, prices));
}
/**
 * The checks agreed at Submit: what the file pays for. A file submitted without
 * the PAN (switched off for its dealer then) still needs it, at no extra charge.
 */
export function checksAtSubmit(plan: { required_checks?: unknown } | null | undefined, prices: { checks: CheckKey[] }): CheckKey[] {
  return Array.isArray(plan?.required_checks) ? normalizeChecks(plan.required_checks) : prices.checks;
}
/**
 * 30 Dec 2026 — the Sales Head switched checks off while a file was waiting: the
 * file drops them too. Never adds one, so a submitted file is not charged for a
 * check it did not have at Submit. Null = nothing to change.
 */
export function checksAfterSwitchOff(plan: { required_checks?: unknown }, dealerChecks: CheckKey[]): CheckKey[] | null {
  if (!Array.isArray(plan.required_checks)) return null; // not submitted: follows the dealer's setting anyway
  const own = normalizeChecks(plan.required_checks);
  const left = own.filter((k) => dealerChecks.includes(k));
  return left.length === own.length ? null : left;
}
export const isChargeMode = (v: unknown): v is ChargeMode => v === "step" || v === "full_file";

export function normalizeVerificationPrices(raw: unknown, base: VerificationPrices = DEFAULT_VERIFICATION_PRICES): VerificationPrices {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out = { ...base };
  for (const t of VERIFICATION_TYPES) out[t] = num(r[t], base[t]);
  return out;
}

export const DEFAULT_OTHER_FINANCE_PRICES: OtherFinancePrices = {
  processing_charge: 40,
  disbursal_charge: 60,
  access_months: 12,
  overdue_days: 15,
  low_balance_files: 2,
  min_credit_score: 650,
  refund_days_after_dispatch: 7,
  recharge_default: 1000,
  report_rerun_days: 30,
  gst_pct: 18,
  renewal_charge: 0,
  device_request_expiry_hours: 24,
  notice_helpline: "8796278200",
  low_charge_pct: 15,
  verification_prices: { ...DEFAULT_VERIFICATION_PRICES },
  full_file_charge: 300,
  default_charge_mode: "step",
};

const num = (v: unknown, fallback: number, min = 0): number => {
  const x = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(x) && x >= min ? Math.round(x * 100) / 100 : fallback;
};

export function normalizeOtherFinancePrices(
  raw: unknown,
  base: OtherFinancePrices = DEFAULT_OTHER_FINANCE_PRICES,
): OtherFinancePrices {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    processing_charge: num(r.processing_charge, base.processing_charge),
    disbursal_charge: num(r.disbursal_charge, base.disbursal_charge),
    access_months: Math.round(num(r.access_months, base.access_months, 1)),
    overdue_days: Math.round(num(r.overdue_days, base.overdue_days, 1)),
    low_balance_files: Math.round(num(r.low_balance_files, base.low_balance_files, 0)),
    min_credit_score: Math.round(num(r.min_credit_score, base.min_credit_score, 0)),
    refund_days_after_dispatch: Math.round(num(r.refund_days_after_dispatch, base.refund_days_after_dispatch, 0)),
    recharge_default: Math.round(num(r.recharge_default, base.recharge_default, 1)),
    report_rerun_days: Math.round(num(r.report_rerun_days, base.report_rerun_days, 0)),
    gst_pct: num(r.gst_pct, base.gst_pct, 0),
    renewal_charge: num(r.renewal_charge, base.renewal_charge, 0),
    device_request_expiry_hours: Math.round(num(r.device_request_expiry_hours, base.device_request_expiry_hours, 1)),
    notice_helpline: typeof r.notice_helpline === "string" && r.notice_helpline.trim() ? r.notice_helpline.trim().slice(0, 40) : base.notice_helpline,
    low_charge_pct: Math.round(num(r.low_charge_pct, base.low_charge_pct, 0)),
    verification_prices: normalizeVerificationPrices(r.verification_prices, base.verification_prices ?? DEFAULT_VERIFICATION_PRICES),
    full_file_charge: num(r.full_file_charge, base.full_file_charge ?? 300),
    default_charge_mode: isChargeMode(r.default_charge_mode) ? r.default_charge_mode : (base.default_charge_mode ?? "step"),
  };
}


/** Shape of a dealer override row (subset of other_finance_dealer_configs). */
export interface DealerPriceOverrides {
  processing_charge?: string | number | null;
  disbursal_charge?: string | number | null;
  access_months?: number | null;
  overdue_days?: number | null;
  min_credit_score?: number | null;
  /** E-408 — NULL = Settings default_charge_mode. */
  charge_mode?: string | null;
  full_file_charge?: string | number | null;
  /** E-408 — partial map; a missing key = the universal price. */
  verification_prices?: unknown;
  /** E-409 — NULL = every check. */
  required_checks?: unknown;
  /** E-409 — NULL = Settings recharge_default. */
  recharge_amount?: string | number | null;
}

/** The prices that apply to ONE dealer: global defaults with the dealer's overrides. */
export interface EffectivePrices extends OtherFinancePrices {
  /** What one fully disbursed file costs in the dealer's charge mode. */
  per_file: number;
  /** The dealer's charge mode (set by the Sales Head, else the Settings default). */
  charge_mode: ChargeMode;
  /** E-409 — the checks this dealer's files need. */
  checks: CheckKey[];
  /** E-409 — the fixed amount of one wallet recharge; the dealer cannot change it. */
  recharge_amount: number;
  /** Step-by-step total: every required check + credit report (processing) + disbursal. */
  step_total: number;
  /** What a new file needs in the wallet before KYC Submit. */
  upfront: number;
  overridden: Array<keyof OtherFinancePrices>;
}

export function mergePrices(global: OtherFinancePrices, dealer: DealerPriceOverrides | null | undefined): EffectivePrices {
  const overridden: Array<keyof OtherFinancePrices> = [];
  type NumericKey = "processing_charge" | "disbursal_charge" | "access_months" | "overdue_days" | "min_credit_score";
  const pick = (key: NumericKey, v: string | number | null | undefined): number => {
    if (v === null || v === undefined || v === "") return global[key];
    const n = Number(v);
    if (!Number.isFinite(n)) return global[key];
    overridden.push(key);
    return n;
  };
  const out: OtherFinancePrices = {
    ...global,
    processing_charge: pick("processing_charge", dealer?.processing_charge),
    disbursal_charge: pick("disbursal_charge", dealer?.disbursal_charge),
    access_months: pick("access_months", dealer?.access_months),
    overdue_days: pick("overdue_days", dealer?.overdue_days),
    min_credit_score: pick("min_credit_score", dealer?.min_credit_score),
  };
  const vp = normalizeVerificationPrices(dealer?.verification_prices, global.verification_prices);
  if (dealer?.verification_prices && typeof dealer.verification_prices === "object" && Object.keys(dealer.verification_prices as object).length) overridden.push("verification_prices");
  out.verification_prices = vp;
  if (dealer?.full_file_charge !== null && dealer?.full_file_charge !== undefined && dealer.full_file_charge !== "" && Number.isFinite(Number(dealer.full_file_charge))) {
    out.full_file_charge = Number(dealer.full_file_charge);
    overridden.push("full_file_charge");
  }
  const charge_mode: ChargeMode = isChargeMode(dealer?.charge_mode) ? dealer!.charge_mode as ChargeMode : global.default_charge_mode;
  const checks = withIdentity(normalizeChecks(dealer?.required_checks));
  const step_total =
    VERIFICATION_TYPES.reduce((a, t) => a + (checks.includes(t) ? vp[t] : 0), 0) +
    (checks.includes("credit_report") ? out.processing_charge : 0) +
    out.disbursal_charge;
  const per_file = charge_mode === "full_file" ? out.full_file_charge : step_total;
  // Step mode: nothing is taken at Submit itself; each check is charged when it succeeds.
  // The Submit gate still asks for the pre-dispatch part so a file never stalls half-way.
  const upfront = charge_mode === "full_file" ? out.full_file_charge : step_total - out.disbursal_charge;
  const own = Number(dealer?.recharge_amount ?? 0);
  // The default never sits below the price of one file, so one recharge always moves a file.
  const recharge_amount = Number.isFinite(own) && own > 0 ? own : Math.max(global.recharge_default, Math.ceil(per_file));
  return { ...out, per_file, charge_mode, checks, recharge_amount, step_total, upfront, overridden };
}

/** Itemised step-by-step price list a dealer sees — only the checks his files need. */
export function priceLines(p: EffectivePrices): Array<{ key: string; label: string; amount: number; when: string }> {
  return [
    ...VERIFICATION_TYPES.filter((t) => p.checks.includes(t)).map((t) => ({ key: t, label: VERIFICATION_LABELS[t], amount: p.verification_prices[t], when: "when the check succeeds" })),
    ...(p.checks.includes("credit_report") ? [{ key: "credit_report", label: "Credit report (CIBIL)", amount: p.processing_charge, when: "when the report comes back" }] : []),
    { key: "disbursal", label: "Disbursal (tracking, EMI tools)", amount: p.disbursal_charge, when: "at dispatch" },
  ];
}

export interface WalletSummaryCore {
  dealer_code: string;
  balance: number;
  prices: EffectivePrices;
  /** How many more files the balance covers end to end (processing + disbursal). */
  files_left: number;
  /** Below the low-balance threshold (Settings: low_balance_files). */
  low: boolean;
  /** Cannot even submit a new file (below the one-time fee / the step charges before dispatch). */
  blocked: boolean;
  last_recharge: { amount: number; at: Date } | null;
}

/** Pure part of walletSummary — unit-tested. */
export function summarize(
  dealerCode: string,
  balance: number,
  prices: EffectivePrices,
  last_recharge: WalletSummaryCore["last_recharge"],
): WalletSummaryCore {
  const perFile = prices.per_file;
  const files_left = perFile > 0 ? Math.max(0, Math.floor(balance / perFile)) : Number.POSITIVE_INFINITY;
  return {
    dealer_code: dealerCode,
    balance,
    prices,
    files_left,
    low: perFile > 0 && files_left < prices.low_balance_files,
    blocked: prices.upfront > 0 && balance < prices.upfront,
    last_recharge,
  };
}

export const rupees = (v: number): string => "₹" + Math.round(v).toLocaleString("en-IN");

/** Same wording pattern as the NBFC wallet (doc §3.3). */
export function insufficientFundsMessage(balance: number, needed: number): string {
  return (
    `Wallet balance ${rupees(balance)} is too low — this action needs ${rupees(needed)}. ` +
    `Please top up the wallet and try again.`
  );
}
