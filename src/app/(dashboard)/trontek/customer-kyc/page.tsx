/** Customer KYC files of Trontek's dealers (E-410): a manager's own team, or all for management. */
import Link from "next/link";
import { Download } from "lucide-react";

import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { applyFilters, dealerLabel, filterChoices, filterQuery, readFilters, statusWords } from "@/lib/trontek/customerKycList";
import { trontekCustomerKycRows } from "@/lib/trontek/leads";
import { trontekScopeFor } from "@/lib/trontek/scope";

export const dynamic = "force-dynamic";
export const metadata = { title: "Trontek customer KYC" };

const day = (v: Date | null) =>
  v ? v.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "Not sent in yet";

const field = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";

function Pick({ name, label, value, options }: { name: string; label: string; value: string; options: string[] }) {
  return (
    <label className="text-xs font-semibold text-slate-500">
      {label}
      <select name={name} defaultValue={value} className={`mt-1 ${field}`}>
        <option value="">All</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </label>
  );
}

export default async function TrontekCustomerKycPage({ searchParams }: { searchParams: Promise<Record<string, string | string[]>> }) {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const filters = readFilters(await searchParams);
  const scope = await trontekScopeFor(user);
  const files = scope ? await trontekCustomerKycRows(scope) : [];
  const shown = applyFilters(files, filters);
  const choices = filterChoices(files);
  const query = filterQuery(filters);
  const filtered = query !== "";
  const message = !scope
    ? "Your login is not linked to a Trontek team yet. Please ask iTarang to check it."
    : files.length === 0
      ? "No customer KYC has been sent in yet."
      : shown.length === 0
        ? "No customer matches these filters."
        : null;

  return (
    <main className="mx-auto max-w-6xl p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Customer KYC</h1>
          <p className="mt-1 text-sm text-slate-500">Customers sent in by Trontek dealers, or by a salesperson, with or without a dealer.</p>
        </div>
        {shown.length > 0 && (
          <a
            href={`/api/trontek/customer-kyc/export${query ? `?${query}` : ""}`}
            className="inline-flex items-center gap-2 rounded-lg bg-[#0047AB] px-4 py-2 text-sm font-semibold text-white hover:bg-[#003a8c]"
          >
            <Download className="h-4 w-4" aria-hidden /> Download CSV
          </a>
        )}
      </div>

      {files.length > 0 && (
        <form className="mt-4 grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-6">
          <label className="text-xs font-semibold text-slate-500 lg:col-span-2">
            Search
            <input name="q" defaultValue={filters.q} placeholder="Customer, dealer, salesperson or lead ID" className={`mt-1 ${field}`} />
          </label>
          <Pick name="status" label="Status" value={filters.status} options={choices.statuses} />
          <Pick name="dealer" label="Dealer" value={filters.dealer} options={choices.dealers} />
          <Pick name="salesperson" label="Salesperson" value={filters.salesperson} options={choices.salespeople} />
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs font-semibold text-slate-500">
              Sent from
              <input type="date" name="from" defaultValue={filters.from} className={`mt-1 ${field} px-2`} />
            </label>
            <label className="text-xs font-semibold text-slate-500">
              Sent to
              <input type="date" name="to" defaultValue={filters.to} className={`mt-1 ${field} px-2`} />
            </label>
          </div>
          <div className="flex items-center gap-3 sm:col-span-2 lg:col-span-6">
            <button type="submit" className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white">Apply filters</button>
            {filtered && <Link href="/trontek/customer-kyc" className="text-sm font-medium text-[#0047AB]">Clear filters</Link>}
            <span className="ml-auto text-sm text-slate-500">
              {shown.length} of {files.length} customer{files.length === 1 ? "" : "s"}
            </span>
          </div>
        </form>
      )}

      {message ? (
        <p className="mt-4 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">{message}</p>
      ) : (
        <div className="relative mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs text-slate-500">
              <tr>
                {["Customer", "Dealer", "Salesperson", "Sent in", "Status"].map((h) => <th key={h} className="px-4 py-3 font-semibold">{h}</th>)}
                <th className="px-4 py-3"><span className="sr-only">Open</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shown.map((f) => (
                <tr key={f.leadId}>
                  <td className="px-4 py-3 font-medium text-slate-900">{f.customer ?? "Name not added"}</td>
                  <td className="px-4 py-3">{dealerLabel(f)}</td>
                  <td className="px-4 py-3">{f.salesperson ?? <span className="text-slate-400">Not known</span>}</td>
                  <td className="px-4 py-3">{day(f.submittedAt)}</td>
                  <td className="px-4 py-3">
                    {statusWords(f.kycStatus)}
                    {f.videoWaiting && <div className="text-xs font-medium text-amber-700">Video to check</div>}
                  </td>
                  <td className="px-4 py-3">
                    <Link href={`/trontek/customer-kyc/${f.leadId}`} className="font-medium text-[#0047AB]">Review</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
