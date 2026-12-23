/**
 * Trontek incentives, phase 1 (22 Dec 2026): the pure rules. No database.
 *
 * Events that earn (each pays once, keyed so the database refuses a second row):
 *   dealer_onboarded   iTarang's Sales Head approves the dealer        key dealer_onboarded:<application id>
 *   dealer_activated   the dealer's first customer file reaches KYC    key dealer_activated:<account id>
 *                      review (the skill's "Dealers Activated" assumption)
 *   file_disbursed     a customer file is disbursed                   key file_disbursed:<lead id>
 * Amount: the slab for that event in force on the event's IST day, picked by the
 * event's position in the executive's IST month (1st, 2nd, …). No slab, no row.
 *
 * Ledger rows are never edited: earned (+), released (voucher sent, −),
 * adjustment (signed, with a reason). Pending = earned + adjustments − released.
 */
export const INCENTIVE_EVENTS = ["dealer_onboarded", "dealer_activated", "file_disbursed"] as const;
export type IncentiveEvent = (typeof INCENTIVE_EVENTS)[number];

export const EVENT_LABEL: Record<IncentiveEvent, string> = {
  dealer_onboarded: "Dealer onboarded",
  dealer_activated: "Dealer activated",
  file_disbursed: "File disbursed",
};

export type LedgerKind = "earned" | "released" | "adjustment";

export type Totals = { earned: number; adjustments: number; released: number; pending: number };

/** Rupees to paise, so sums never drift. */
const paise = (n: number) => Math.round(n * 100);

export function totalsOf(rows: Array<{ kind: string; amount: number | string }>): Totals {
  let earned = 0, adjustments = 0, released = 0;
  for (const r of rows) {
    const p = paise(Number(r.amount));
    if (r.kind === "earned") earned += p;
    else if (r.kind === "adjustment") adjustments += p;
    else if (r.kind === "released") released += p;
  }
  return { earned: earned / 100, adjustments: adjustments / 100, released: released / 100, pending: (earned + adjustments - released) / 100 };
}

export function addTotals(a: Totals, b: Totals): Totals {
  const s = (x: number, y: number) => (paise(x) + paise(y)) / 100;
  return { earned: s(a.earned, b.earned), adjustments: s(a.adjustments, b.adjustments), released: s(a.released, b.released), pending: s(a.pending, b.pending) };
}

export const ZERO: Totals = { earned: 0, adjustments: 0, released: 0, pending: 0 };

/** Which event a ledger key names, and the record it points at. */
export function parseEventKey(key: string | null | undefined): { event: IncentiveEvent; id: string } | null {
  const [event, id] = (key ?? "").split(":");
  return (INCENTIVE_EVENTS as readonly string[]).includes(event) && id ? { event: event as IncentiveEvent, id } : null;
}

/** A rupee amount typed into a form: positive, at most two decimals, below ₹10 lakh. */
export function parseAmount(raw: unknown, opts: { signed?: boolean } = {}): number | null {
  const s = String(raw ?? "").replace(/[₹,\s]/g, "");
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n === 0 || Math.abs(n) >= 1_000_000) return null;
  if (n < 0 && !opts.signed) return null;
  return n;
}

/** Why a release cannot be recorded, or null. Amounts in rupees. */
export function releaseProblem(amount: number, pending: number): string | null {
  if (paise(amount) <= 0) return "Enter the voucher amount.";
  if (paise(amount) > paise(pending)) return `Only ₹${pending.toLocaleString("en-IN")} is pending for this executive.`;
  return null;
}

/**
 * 22 Dec 2026 (user): the voucher's coupon code or link is optional, and the
 * executive sees it on their own login. It is cash, so Trontek sales managers
 * see only that it was sent (voucherForViewer).
 */
/** Who may record a voucher sent: iTarang's Sales Head, CEO, admin, and Trontek management. */
export const INCENTIVE_RELEASE_ROLES = ["admin", "sales_head", "ceo", "trontek_management"] as const;

export function voucherProblem(voucher: string | null | undefined): string | null {
  const v = (voucher ?? "").trim();
  if (!v) return null;
  if (v.length > 500) return "Keep the coupon code or link under 500 characters.";
  if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !isVoucherLink(v)) return "A link must start with https:// or http://.";
  return null;
}

/** A link we may show as clickable: http(s) only, never javascript: and the like. */
export function isVoucherLink(v: string): boolean {
  try {
    const u = new URL(v.trim());
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/** Who may read the code: the executive and the people who send it; a Trontek sales manager may not. */
export function voucherForViewer(voucher: string | null, viewerRole: string | null | undefined): { voucher: string | null; voucherHidden: boolean } {
  if (!voucher) return { voucher: null, voucherHidden: false };
  if ((viewerRole ?? "").trim().toLowerCase() === "trontek_manager") return { voucher: null, voucherHidden: true };
  return { voucher, voucherHidden: false };
}

export const inr = (n: number) =>
  `₹${n.toLocaleString("en-IN", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

// ── Slabs ────────────────────────────────────────────────────────────────────
// One row per rate: event, count range in the executive's IST month (to = open
// ended when null), amount, and the IST days it is in force (to = open ended).
// Slabs are never edited (earned rows point at them): to change a rate, end the
// old one and add a new one from the next day.

export type SlabInput = {
  event: IncentiveEvent;
  minCount: number;
  maxCount: number | null;
  amount: number;
  from: string;
  to: string | null;
};
export type SlabRange = { id?: string; event: string; minCount: number; maxCount: number | null; from: string; to: string | null };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (s: unknown): s is string => typeof s === "string" && DAY.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

const overlaps = (a1: number, a2: number | null, b1: number, b2: number | null) =>
  a1 <= (b2 ?? Infinity) && b1 <= (a2 ?? Infinity);
const daysOverlap = (a1: string, a2: string | null, b1: string, b2: string | null) =>
  a1 <= (b2 ?? "9999-12-31") && b1 <= (a2 ?? "9999-12-31");

/** Why this slab cannot be added, or null. */
export function slabProblem(s: SlabInput, existing: SlabRange[]): string | null {
  if (!(INCENTIVE_EVENTS as readonly string[]).includes(s.event)) return "Pick what earns the incentive.";
  if (!Number.isInteger(s.minCount) || s.minCount < 1) return "\"From\" count must be 1 or more.";
  if (s.maxCount !== null && (!Number.isInteger(s.maxCount) || s.maxCount < s.minCount)) {
    return "\"To\" count must be at least the \"from\" count, or left blank for no limit.";
  }
  if (!(s.amount > 0)) return "Enter the amount in rupees.";
  if (!isDay(s.from)) return "Pick the date the rate starts.";
  if (s.to !== null && (!isDay(s.to) || s.to < s.from)) return "The end date must be on or after the start date.";
  const clash = existing.find(
    (e) => e.event === s.event && overlaps(s.minCount, s.maxCount, e.minCount, e.maxCount) && daysOverlap(s.from, s.to, e.from, e.to),
  );
  if (clash) {
    return `This overlaps the ${EVENT_LABEL[s.event].toLowerCase()} slab for ${countLabel(clash.minCount, clash.maxCount)} from ${clash.from}${clash.to ? ` to ${clash.to}` : ""}. End that slab first, or change the counts or dates.`;
  }
  return null;
}

/** Why a slab cannot end on this day, or null. */
export function endProblem(slab: { from: string; to: string | null }, day: string): string | null {
  if (!isDay(day)) return "Pick the last day of this rate.";
  if (day < slab.from) return "The last day cannot be before the rate started. Delete the slab instead, if nothing was earned at it.";
  if (slab.to !== null && day > slab.to) return "This slab already ends earlier.";
  return null;
}

export const countLabel = (min: number, max: number | null) =>
  max === null ? (min === 1 ? "every one" : `no. ${min} onward`) : min === max ? `no. ${min}` : `no. ${min}–${max}`;

/**
 * The automatic, slab-based incentives (dealer onboarded / activated, file disbursed).
 * Off since 23 Dec 2026 (user): only incentives given for monthly targets are used
 * (targetReport.ts). Off means nothing new is earned or recorded, and their page, menu
 * items and Performance columns are hidden. Old ledger rows and slabs are kept.
 */
export const AUTO_INCENTIVES: boolean = false;
