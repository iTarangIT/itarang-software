/**
 * Filters and CSV for the Trontek Customer KYC list. Pure: the page and the
 * download apply the same filters, so the file is the list on screen.
 */

export type CustomerKycRow = {
  leadId: string;
  customer: string | null;
  dealer: string | null;
  dealerId: string | null;
  salesperson: string | null;
  kycStatus: string | null;
  submittedAt: Date | null;
  videoWaiting: boolean;
};

export type CustomerKycFilters = { q: string; status: string; dealer: string; salesperson: string; from: string; to: string };

const one = (v: unknown) => (Array.isArray(v) ? v[0] : v);
const text = (v: unknown, max = 120) => String(one(v) ?? "").trim().slice(0, max);
const isoDay = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(text(v)) ? text(v) : "");

/** From the page link or the download link. Anything malformed is dropped. */
export function readFilters(p: Record<string, unknown>): CustomerKycFilters {
  return { q: text(p.q), status: text(p.status, 60), dealer: text(p.dealer), salesperson: text(p.salesperson), from: isoDay(p.from), to: isoDay(p.to) };
}

/** The same filters as a query string, for the download link. Empty ones are left out. */
export function filterQuery(f: CustomerKycFilters): string {
  return new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]).toString();
}

/** "kyc_pending_itarang_review" → "Pending review". */
export function statusWords(s: string | null): string {
  return (s ?? "pending").replace(/^kyc_/, "").replace("itarang_", "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/** The IST calendar day a file was sent in. */
export function istDay(d: Date | null): string | null {
  return d ? new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10) : null;
}

export const dealerLabel = (r: CustomerKycRow) => r.dealer ?? r.dealerId ?? "";

export function applyFilters(rows: CustomerKycRow[], f: CustomerKycFilters): CustomerKycRow[] {
  const needle = f.q.toLowerCase();
  return rows.filter((r) => {
    if (needle && !`${r.customer ?? ""} ${dealerLabel(r)} ${r.leadId} ${r.salesperson ?? ""}`.toLowerCase().includes(needle)) return false;
    if (f.status && statusWords(r.kycStatus) !== f.status) return false;
    if (f.dealer && dealerLabel(r) !== f.dealer) return false;
    if (f.salesperson && (r.salesperson ?? "Not known") !== f.salesperson) return false;
    const day = istDay(r.submittedAt);
    if (f.from && (!day || day < f.from)) return false;
    if (f.to && (!day || day > f.to)) return false;
    return true;
  });
}

/** The choices each drop-down offers: what is in this person's list, sorted. */
export function filterChoices(rows: CustomerKycRow[]) {
  const sorted = (xs: string[]) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return {
    statuses: sorted(rows.map((r) => statusWords(r.kycStatus))),
    dealers: sorted(rows.map(dealerLabel)),
    salespeople: sorted(rows.map((r) => r.salesperson ?? "Not known")),
  };
}

/** One cell. Quoted when needed; a leading = + - @ is made inert so a spreadsheet won't run it. */
export function csvCell(v: unknown): string {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** BOM + CRLF so Excel opens it as UTF-8. */
export function toCsv(rows: CustomerKycRow[]): string {
  const head = ["Lead ID", "Customer", "Dealer", "Salesperson", "Sent in", "Status", "Video to check"];
  const body = rows.map((r) => [r.leadId, r.customer ?? "", dealerLabel(r), r.salesperson ?? "", istDay(r.submittedAt) ?? "Not sent in yet", statusWords(r.kycStatus), r.videoWaiting ? "Yes" : "No"]);
  return "\uFEFF" + [head, ...body].map((line) => line.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
