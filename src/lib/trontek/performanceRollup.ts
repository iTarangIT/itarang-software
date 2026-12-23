/** Pure: per-executive counts rolled up to managers and a total. No I/O, so unit-tested. */

export const METRICS = ["dealersSentIn", "dealersApproved", "kycFilesSent", "loansDisbursed"] as const;
/**
 * Incentives (22 Dec 2026), in PAISE so sums never drift; shown in rupees.
 *   earned    earned rows whose dealer/file event is in the days picked, plus
 *             adjustments recorded in those days
 *   released  vouchers recorded in those days
 *   pending   owed today, whatever the days picked
 */
export const MONEY = ["incentiveEarned", "incentiveReleased", "incentivePending"] as const;
export const ALL_METRICS = [...METRICS, ...MONEY] as const;
export type Metric = (typeof ALL_METRICS)[number];
export type Counts = Record<Metric, number>;

export const METRIC_LABEL: Record<Metric, string> = {
  dealersSentIn: "Dealers sent in",
  dealersApproved: "Dealers approved",
  kycFilesSent: "Customer KYC files sent",
  loansDisbursed: "Loans disbursed",
  incentiveEarned: "Incentive earned",
  incentiveReleased: "Incentive released",
  incentivePending: "Incentive pending (today)",
};

export const isMoney = (m: Metric) => (MONEY as readonly string[]).includes(m);
/** A paise amount as rupees, Indian grouping. */
export const rupees = (paise: number) => {
  const r = paise / 100;
  return `₹${r.toLocaleString("en-IN", { minimumFractionDigits: r % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
};

export type ExecutiveInfo = { id: string; name: string; managerId: string | null; managerName: string | null };
export type ExecutiveRow = ExecutiveInfo & Counts;
export type ManagerGroup = { managerId: string | null; managerName: string; executives: ExecutiveRow[]; total: Counts };

export const zero = (): Counts => Object.fromEntries(ALL_METRICS.map((m) => [m, 0])) as Counts;

function add(into: Counts, c: Counts): void {
  for (const m of ALL_METRICS) into[m] += c[m];
}

/**
 * Every executive gets a row (zeros included). Counts are keyed by executive id
 * per metric; a count for someone not in `executives` is ignored, so a manager
 * never sees another team's numbers. Manager totals are the sum of their rows,
 * and the grand total the sum of the managers.
 */
export function rollUp(
  executives: ExecutiveInfo[],
  counts: Partial<Record<Metric, Map<string, number>>>,
): { groups: ManagerGroup[]; total: Counts } {
  const groups = new Map<string, ManagerGroup>();
  for (const e of executives) {
    const row: ExecutiveRow = { ...e, ...zero() };
    for (const m of ALL_METRICS) row[m] = counts[m]?.get(e.id) ?? 0;
    const key = e.managerId ?? "";
    let g = groups.get(key);
    if (!g) {
      g = { managerId: e.managerId, managerName: e.managerName ?? "No manager", executives: [], total: zero() };
      groups.set(key, g);
    }
    g.executives.push(row);
    add(g.total, row);
  }
  const list = [...groups.values()].sort((a, b) =>
    a.managerId === null ? 1 : b.managerId === null ? -1 : a.managerName.localeCompare(b.managerName),
  );
  for (const g of list) g.executives.sort((a, b) => a.name.localeCompare(b.name));
  const total = zero();
  for (const g of list) add(total, g.total);
  return { groups: list, total };
}

const cell = (v: string | number) => {
  const s = String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/**
 * CSV (BOM, CRLF): one row per executive, then one per manager total, then the
 * total. Incentive columns are plain rupees (no ₹, so they add up in Excel), or
 * "Slabs pending" before any slab exists. Pass money = [] to leave them out.
 */
export function performanceCsv(
  r: { groups: ManagerGroup[]; total: Counts; slabsReady?: boolean },
  money: readonly (typeof MONEY)[number][] = MONEY,
): string {
  const head = ["Manager", "Sales executive", ...METRICS.map((m) => METRIC_LABEL[m]), ...money.map((m) => `${METRIC_LABEL[m]} (Rs)`)];
  const val = (c: Counts) => [
    ...METRICS.map((m) => String(c[m])),
    ...money.map((m) => (r.slabsReady === false ? "Slabs pending" : (c[m] / 100).toFixed(2))),
  ];
  const lines = [head];
  for (const g of r.groups) {
    for (const e of g.executives) lines.push([g.managerName, e.name, ...val(e)]);
    lines.push([g.managerName, "Team total", ...val(g.total)]);
  }
  lines.push(["All", "Total", ...val(r.total)]);
  return "\uFEFF" + lines.map((l) => l.map(cell).join(",")).join("\r\n") + "\r\n";
}
