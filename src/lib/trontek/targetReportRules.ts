/**
 * Trontek target report (23 Dec 2026): what was achieved in a month, and the
 * incentive given for it. Pure, no database. Data: targetReport.ts.
 *
 * A target is met when the actual reaches the whole month's number (not the pro-rata
 * "target to date"). A "per day" target is an average, so it counts only once the
 * month's working days are over. A target of 0 is not a target.
 */
import { csvCell } from "./customerKycList";
import { isVoucherLink, parseAmount } from "./incentiveRules";

export type ReportTarget = { label: string; target: number; actual: number | null; perDay: boolean; money: boolean; unit: string | null; met: boolean };
export type Result = "achieved" | "partly" | "not_yet";
export const RESULT_LABEL: Record<Result, string> = { achieved: "Achieved", partly: "Partly achieved", not_yet: "Not achieved yet" };

export function targetMet(t: { target: number; actual: number | null; perDay: boolean }, monthOver: boolean): boolean {
  if (t.target <= 0 || t.actual == null || (t.perDay && !monthOver)) return false;
  return t.actual >= t.target;
}

export function resultOf(targets: ReadonlyArray<{ met: boolean }>): { met: number; total: number; result: Result } {
  const met = targets.filter((t) => t.met).length;
  const total = targets.length;
  return { met, total, result: total > 0 && met === total ? "achieved" : met > 0 ? "partly" : "not_yet" };
}

export type Reward = {
  amount: number;
  voucherCode: string | null;
  voucherLink: string | null;
  details: string | null;
  /** A code or link was given, kept from this viewer. */
  voucherHidden: boolean;
  by: string | null;
  at: string;
};

export type ReportRow = {
  executiveId: string;
  name: string;
  managerName: string;
  targets: ReportTarget[];
  met: number;
  total: number;
  result: Result;
  reward: Reward | null;
};

/** The code and link are cash: a Trontek sales manager sees only that they were given. */
export function rewardForViewer(r: Reward, viewerRole: string | null | undefined): Reward {
  if ((viewerRole ?? "").trim().toLowerCase() !== "trontek_manager") return r;
  return { ...r, voucherCode: null, voucherLink: null, details: null, voucherHidden: !!(r.voucherCode || r.voucherLink || r.details) };
}

export type RewardInput = { amount: number; voucherCode: string | null; voucherLink: string | null; details: string | null };

/** Reads the form, or says what is wrong with it. */
export function readReward(raw: { amount?: unknown; voucherCode?: unknown; voucherLink?: unknown; details?: unknown }): RewardInput | string {
  const amount = parseAmount(raw.amount);
  if (amount === null) return "Enter the incentive amount in rupees, e.g. 500.";
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "") || null;
  const voucherCode = text(raw.voucherCode);
  const voucherLink = text(raw.voucherLink);
  const details = text(raw.details);
  if ((voucherCode?.length ?? 0) > 200) return "Keep the voucher code under 200 characters.";
  if ((voucherLink?.length ?? 0) > 500) return "Keep the voucher link under 500 characters.";
  if ((details?.length ?? 0) > 500) return "Keep the other details under 500 characters.";
  if (voucherLink && !isVoucherLink(voucherLink)) return "The voucher link must start with https:// or http://.";
  return { amount, voucherCode, voucherLink, details };
}

/** CSV (BOM, CRLF), one row per target. Never the voucher code or link. */
export function reportCsv(month: string, rows: ReportRow[]): string {
  const head = ["Month", "Sales manager", "Sales executive", "Target", "Target number", "Actual", "Met", "Targets met", "Result", "Incentive (Rs)", "Voucher given"];
  // An incentive whose targets were removed later still gets a line.
  const linesOf = (r: ReportRow): Array<ReportTarget | null> => (r.targets.length ? r.targets : [null]);
  const body = rows.flatMap((r) =>
    linesOf(r).map((t, i) => [
      month, r.managerName, r.name, t?.label ?? "", t?.target ?? "", t ? (t.actual ?? "Not measured") : "", t ? (t.met ? "Yes" : "No") : "",
      `${r.met} of ${r.total}`, RESULT_LABEL[r.result],
      // Once per person, so the column adds up in Excel.
      i === 0 && r.reward ? r.reward.amount.toFixed(2) : "",
      i === 0 && r.reward ? (r.reward.voucherHidden || r.reward.voucherCode || r.reward.voucherLink ? "Yes" : "No") : "",
    ]),
  );
  return "\uFEFF" + [head, ...body].map((l) => l.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
