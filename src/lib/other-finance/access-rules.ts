/**
 * Other Finance — access period rules (doc §6.2 "for the file's 12 months",
 * §11 "Access period ends in 30 days · ended", §13 Phase 2/3). PURE — no I/O.
 *
 * A disbursed file buys `access_months` of full access: battery telemetry,
 * device requests, reminders. After that the file is read-only for those
 * features (EMI recording stays on, the book must stay right) until the dealer
 * renews it — Phase 3, `renewal_charge` from the wallet (0 = free).
 */
export type AccessStateKind = "not_started" | "active" | "ending_soon" | "ended";

export interface AccessState {
  state: AccessStateKind;
  until: Date | null;
  /** Whole days left (negative once ended); null before dispatch. */
  days_left: number | null;
  /** Battery view, device off-requests, customer reminders are off. */
  read_only: boolean;
  /** The dealer may renew (only once ended or inside the warning window). */
  renewable: boolean;
  label: string;
}

export const ACCESS_WARN_DAYS = 30;
const DAY_MS = 86_400_000;

export function accessState(
  plan: { access_until: Date | string | null; status: string; disbursed_at?: Date | string | null },
  now: Date = new Date(),
  warnDays: number = ACCESS_WARN_DAYS,
): AccessState {
  if (!plan.access_until) {
    return { state: "not_started", until: null, days_left: null, read_only: false, renewable: false, label: "Access starts at dispatch" };
  }
  const until = new Date(plan.access_until);
  const daysLeft = Math.ceil((until.getTime() - now.getTime()) / DAY_MS);
  if (daysLeft < 0) {
    return { state: "ended", until, days_left: daysLeft, read_only: true, renewable: true, label: `Access ended ${Math.abs(daysLeft)} day${Math.abs(daysLeft) === 1 ? "" : "s"} ago` };
  }
  if (daysLeft <= warnDays) {
    return { state: "ending_soon", until, days_left: daysLeft, read_only: false, renewable: true, label: daysLeft === 0 ? "Access ends today" : `Access ends in ${daysLeft} day${daysLeft === 1 ? "" : "s"}` };
  }
  return { state: "active", until, days_left: daysLeft, read_only: false, renewable: false, label: `Access until ${until.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}` };
}

/** New access_until after a renewal: `months` on from the later of now and the old end. */
export function renewedUntil(currentUntil: Date | string | null, months: number, now: Date = new Date()): Date {
  const base = currentUntil && new Date(currentUntil).getTime() > now.getTime() ? new Date(currentUntil) : new Date(now);
  base.setUTCMonth(base.getUTCMonth() + Math.max(1, Math.round(months)));
  return base;
}
