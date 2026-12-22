/** Pure: per-executive counts rolled up to managers and a total. No I/O, so unit-tested. */

export const METRICS = ["dealersSentIn", "dealersApproved", "kycFilesSent", "loansDisbursed"] as const;
export type Metric = (typeof METRICS)[number];
export type Counts = Record<Metric, number>;

export const METRIC_LABEL: Record<Metric, string> = {
  dealersSentIn: "Dealers sent in",
  dealersApproved: "Dealers approved",
  kycFilesSent: "Customer KYC files sent",
  loansDisbursed: "Loans disbursed",
};

export type ExecutiveInfo = { id: string; name: string; managerId: string | null; managerName: string | null };
export type ExecutiveRow = ExecutiveInfo & Counts;
export type ManagerGroup = { managerId: string | null; managerName: string; executives: ExecutiveRow[]; total: Counts };

export const zero = (): Counts => ({ dealersSentIn: 0, dealersApproved: 0, kycFilesSent: 0, loansDisbursed: 0 });

function add(into: Counts, c: Counts): void {
  for (const m of METRICS) into[m] += c[m];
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
    for (const m of METRICS) row[m] = counts[m]?.get(e.id) ?? 0;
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

/** CSV (BOM, CRLF): one row per executive, then one per manager total, then the total. */
export function performanceCsv(r: { groups: ManagerGroup[]; total: Counts }): string {
  const head = ["Manager", "Sales executive", ...METRICS.map((m) => METRIC_LABEL[m])];
  const lines = [head];
  for (const g of r.groups) {
    for (const e of g.executives) lines.push([g.managerName, e.name, ...METRICS.map((m) => String(e[m]))]);
    lines.push([g.managerName, "Team total", ...METRICS.map((m) => String(g.total[m]))]);
  }
  lines.push(["All", "Total", ...METRICS.map((m) => String(r.total[m]))]);
  return "\uFEFF" + lines.map((l) => l.map(cell).join(",")).join("\r\n") + "\r\n";
}
