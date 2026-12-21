/** Customer KYC files of Trontek's dealers (E-410): a manager's own team, or all for management. */
import Link from "next/link";

import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { trontekCustomerFiles } from "@/lib/trontek/leads";
import { trontekScopeFor } from "@/lib/trontek/scope";

export const dynamic = "force-dynamic";
export const metadata = { title: "Trontek customer KYC" };

const day = (v: Date | null) =>
  v ? v.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "Not sent in yet";
const words = (s: string | null) =>
  (s ?? "pending").replace(/^kyc_/, "").replace("itarang_", "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

export default async function TrontekCustomerKycPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const { q = "" } = await searchParams;
  const scope = await trontekScopeFor(user);
  const files = scope ? await trontekCustomerFiles(scope) : [];
  const needle = String(q).trim().toLowerCase();
  const shown = files.filter((f) => !needle || `${f.customer} ${f.dealer} ${f.leadId}`.toLowerCase().includes(needle));
  const message = !scope
    ? "Your login is not linked to a Trontek team yet. Please ask iTarang to check it."
    : files.length === 0
      ? "No customer KYC has been sent in yet."
      : shown.length === 0
        ? "No customer matches your search."
        : null;

  return (
    <main className="mx-auto max-w-6xl p-6">
      <h1 className="text-2xl font-bold text-slate-900">Customer KYC</h1>
      <p className="mt-1 text-sm text-slate-500">Customers sent in by Trontek dealers, or by a salesperson, with or without a dealer.</p>
      {files.length > 0 && (
        <form className="mt-4 flex gap-2">
          <input
            name="q" defaultValue={q} placeholder="Search customer or dealer" aria-label="Search customer or dealer"
            className="w-full max-w-sm rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
          />
          <button type="submit" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700">Search</button>
        </form>
      )}
      {message ? (
        <p className="mt-4 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">{message}</p>
      ) : (
        <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs text-slate-500">
              <tr>
                {["Customer", "Dealer", "Sent in", "Status"].map((h) => <th key={h} className="px-4 py-3 font-semibold">{h}</th>)}
                <th className="px-4 py-3"><span className="sr-only">Open</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shown.map((f) => (
                <tr key={f.leadId}>
                  <td className="px-4 py-3 font-medium text-slate-900">{f.customer ?? "Name not added"}</td>
                  <td className="px-4 py-3">{f.dealer ?? f.dealerId}</td>
                  <td className="px-4 py-3">{day(f.submittedAt)}</td>
                  <td className="px-4 py-3">
                    {words(f.kycStatus)}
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
