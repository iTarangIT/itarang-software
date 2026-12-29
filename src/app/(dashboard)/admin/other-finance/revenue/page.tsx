"use client";

// E-405 Phase 3 — Admin › Other Finance › Revenue: per dealer per month, charges + GST + recharges, statement PDFs.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Download, FileText, IndianRupee } from "lucide-react";
import { toast } from "sonner";
import { api, Empty, inr, Skeleton, Tile } from "@/components/other-finance/admin-ui";

type Row = { dealer_code: string; dealer_name: string; lines: number; processing: number; disbursal: number; renewal: number; refunds: number; taxable: number; gst_amount: number; total: number; recharges: number; files_charged: number; balance: number; active_files: number };
type Data = { month: string; label: string; gst_pct: number; rows: Row[]; totals: { dealers: number; processing: number; disbursal: number; renewal: number; refunds: number; taxable: number; gst_amount: number; total: number; recharges: number; files_charged: number } };

const thisMonth = () => new Date().toISOString().slice(0, 7);

export default function OtherFinanceRevenuePage() {
  const [month, setMonth] = useState(thisMonth());
  const [data, setData] = useState<Data | null>(null);
  const load = useCallback(async () => {
    const r = await api<Data>(`/api/admin/other-finance/revenue?month=${month}`);
    if (!r.ok) return toast.error(r.message);
    setData(r.data);
  }, [month]);
  useEffect(() => { const t = setTimeout(() => void load(), 0); return () => clearTimeout(t); }, [load]);

  const csv = () => {
    if (!data) return;
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const head = ["Dealer code", "Dealer", "Files charged", "Processing", "Disbursal", "Renewal", "Refunds", "Taxable", `GST ${data.gst_pct}%`, "Total", "Recharges", "Balance now", "Active files"];
    const rows = data.rows.map((r) => [r.dealer_code, r.dealer_name, r.files_charged, r.processing, r.disbursal, r.renewal, r.refunds, r.taxable, r.gst_amount, r.total, r.recharges, r.balance, r.active_files]);
    const blob = new Blob(["﻿" + [head, ...rows].map((r) => r.map(esc).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `other-finance-revenue-${data.month}.csv`; a.click();
  };

  return (
    <div className="px-6 md:px-8 py-6 space-y-6 max-w-[1300px]">
      <header className="flex flex-wrap items-start gap-3">
        <div>
          <Link href="/admin/other-finance" className="inline-flex items-center gap-1 text-xs font-semibold text-gray-500 hover:text-gray-800"><ArrowLeft className="h-3.5 w-3.5" /> Other/Self Finance</Link>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-gray-900 flex items-center gap-2"><IndianRupee className="h-6 w-6 text-[#0047AB]" /> Revenue · {data?.label ?? month}</h1>
          <p className="mt-1 text-sm text-gray-500">What dealers were charged this month (processing, disbursal, renewal), GST on it, and the recharges that came in. One statement PDF per dealer.</p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <input type="month" className="h-10 rounded-xl border border-gray-200 px-3 text-sm" value={month} onChange={(e) => setMonth(e.target.value)} />
          <button onClick={csv} disabled={!data} className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-50"><Download className="h-4 w-4" /> CSV</button>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Tile label="Dealers charged" value={data ? data.totals.dealers : "—"} />
        <Tile label="Files charged" value={data ? data.totals.files_charged : "—"} tone="blue" />
        <Tile label="Charges without GST" value={data ? inr(data.totals.taxable) : "—"} tone="violet" hint={data ? `${inr(data.totals.processing)} processing · ${inr(data.totals.disbursal)} disbursal · ${inr(data.totals.renewal)} renewal` : undefined} />
        <Tile label={`GST ${data?.gst_pct ?? 18}%`} value={data ? inr(data.totals.gst_amount) : "—"} tone="amber" />
        <Tile label="Total incl. GST" value={data ? inr(data.totals.total) : "—"} tone="green" />
        <Tile label="Recharges received" value={data ? inr(data.totals.recharges) : "—"} tone="gray" />
      </div>

      {!data ? <Skeleton rows={5} /> : data.rows.length === 0 ? <Empty title={`No wallet activity in ${data.label}`} /> : (
        <section className="overflow-x-auto rounded-[20px] border border-gray-100 bg-white shadow-sm">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">
              <tr><th className="px-4 py-3">Dealer</th><th className="px-3 py-3 text-right">Files</th><th className="px-3 py-3 text-right">Processing</th><th className="px-3 py-3 text-right">Disbursal</th><th className="px-3 py-3 text-right">Renewal</th><th className="px-3 py-3 text-right">Refunds</th><th className="px-3 py-3 text-right">Taxable</th><th className="px-3 py-3 text-right">GST</th><th className="px-3 py-3 text-right">Total</th><th className="px-3 py-3 text-right">Recharges</th><th className="px-3 py-3 text-right">Balance</th><th className="px-3 py-3"></th></tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.rows.map((r) => (
                <tr key={r.dealer_code} className="hover:bg-blue-50/40">
                  <td className="px-4 py-3"><Link href={`/admin/other-finance/dealers/${encodeURIComponent(r.dealer_code)}`} className="font-semibold text-gray-900 hover:text-[#0047AB]">{r.dealer_name}</Link><div className="text-[11px] text-gray-400">{r.dealer_code} · {r.active_files} active file{r.active_files === 1 ? "" : "s"}</div></td>
                  <td className="px-3 py-3 text-right">{r.files_charged}</td>
                  <td className="px-3 py-3 text-right">{inr(r.processing)}</td>
                  <td className="px-3 py-3 text-right">{inr(r.disbursal)}</td>
                  <td className="px-3 py-3 text-right">{inr(r.renewal)}</td>
                  <td className="px-3 py-3 text-right text-rose-600">{r.refunds ? `−${inr(r.refunds)}` : "—"}</td>
                  <td className="px-3 py-3 text-right font-semibold">{inr(r.taxable)}</td>
                  <td className="px-3 py-3 text-right">{inr(r.gst_amount)}</td>
                  <td className="px-3 py-3 text-right font-bold text-gray-900">{inr(r.total)}</td>
                  <td className="px-3 py-3 text-right text-emerald-700">{inr(r.recharges)}</td>
                  <td className="px-3 py-3 text-right">{inr(r.balance)}</td>
                  <td className="px-3 py-3 text-right"><a href={`/api/admin/other-finance/statements/${encodeURIComponent(r.dealer_code)}/${data.month}/pdf`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50"><FileText className="h-3.5 w-3.5" /> Statement</a></td>
                </tr>
              ))}
            </tbody>
            <tfoot className="bg-gray-50 text-sm font-bold text-gray-900">
              <tr><td className="px-4 py-3">Total · {data.totals.dealers} dealer{data.totals.dealers === 1 ? "" : "s"}</td><td className="px-3 py-3 text-right">{data.totals.files_charged}</td><td className="px-3 py-3 text-right">{inr(data.totals.processing)}</td><td className="px-3 py-3 text-right">{inr(data.totals.disbursal)}</td><td className="px-3 py-3 text-right">{inr(data.totals.renewal)}</td><td className="px-3 py-3 text-right text-rose-600">{data.totals.refunds ? `−${inr(data.totals.refunds)}` : "—"}</td><td className="px-3 py-3 text-right">{inr(data.totals.taxable)}</td><td className="px-3 py-3 text-right">{inr(data.totals.gst_amount)}</td><td className="px-3 py-3 text-right">{inr(data.totals.total)}</td><td className="px-3 py-3 text-right text-emerald-700">{inr(data.totals.recharges)}</td><td colSpan={2}></td></tr>
            </tfoot>
          </table>
        </section>
      )}
    </div>
  );
}
