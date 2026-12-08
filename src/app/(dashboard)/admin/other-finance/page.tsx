"use client";

// E-404 — Admin › Other Finance › Dealer wallets. Every dealer's prepaid wallet,
// the two switches (enabled / automatic credit report), and the month's charges.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BookOpen, IndianRupee, Landmark, Plus, PowerOff, Search, Settings, Wallet, X } from "lucide-react";
import { toast } from "sonner";
import { api, Btn, dmy, Empty, inputCls, inr, Skeleton, Switch, Tile } from "@/components/other-finance/admin-ui";

type Row = {
  dealer_code: string; dealer_name: string; owner: string | null; phone: string | null; enabled: boolean; auto_credit_report: boolean;
  balance: number; files_left: number; low: boolean; charged_month: number; files_month: number; last_recharge_amount: number | null; last_recharge_at: string | null;
};
type Data = { rows: Row[]; tiles: { dealers_enabled: number; total_balance: number; charged_month: number; files_month: number; low_balance: number }; prices: { processing_charge: number; disbursal_charge: number } };
type Pick = { dealer_code: string; company_name: string; owner_name: string | null; status: string | null };

export default function OtherFinanceWalletsPage() {
  const router = useRouter();
  const [data, setData] = useState<Data | null>(null);
  const [notSetUp, setNotSetUp] = useState(false);
  const [q, setQ] = useState("");
  const [picker, setPicker] = useState(false);
  const [pq, setPq] = useState("");
  const [picks, setPicks] = useState<Pick[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await api<Data>("/api/admin/other-finance/wallets");
    if (!r.ok) {
      if (r.status === 503) setNotSetUp(true);
      else toast.error(r.message);
      setData({ rows: [], tiles: { dealers_enabled: 0, total_balance: 0, charged_month: 0, files_month: 0, low_balance: 0 }, prices: { processing_charge: 0, disbursal_charge: 0 } });
      return;
    }
    setData(r.data);
  }, []);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  useEffect(() => {
    if (!picker) return;
    const t = setTimeout(async () => {
      const r = await api<{ dealers: Pick[] }>(`/api/admin/other-finance/dealers?q=${encodeURIComponent(pq)}`);
      setPicks(r.ok ? r.data.dealers : []);
    }, 250);
    return () => clearTimeout(t);
  }, [picker, pq]);

  const patch = async (code: string, body: Record<string, unknown>) => {
    setBusy(code);
    const r = await api(`/api/admin/other-finance/dealers/${encodeURIComponent(code)}`, { method: "PUT", body: JSON.stringify(body) });
    setBusy(null);
    if (!r.ok) return toast.error(r.message);
    toast.success("Saved");
    void load();
  };

  const enable = async (p: Pick) => {
    setBusy(p.dealer_code);
    const r = await api(`/api/admin/other-finance/dealers/${encodeURIComponent(p.dealer_code)}`, { method: "PUT", body: JSON.stringify({ enabled: true }) });
    setBusy(null);
    if (!r.ok) return toast.error(r.message);
    toast.success(`Other/Self Finance switched on for ${p.company_name}`);
    router.push(`/admin/other-finance/dealers/${encodeURIComponent(p.dealer_code)}`);
  };

  const rows = (data?.rows ?? []).filter((r) => !q || `${r.dealer_name} ${r.dealer_code} ${r.owner ?? ""}`.toLowerCase().includes(q.toLowerCase()));
  const perFile = (data?.prices.processing_charge ?? 0) + (data?.prices.disbursal_charge ?? 0);

  return (
    <div className="px-6 md:px-8 py-6 space-y-6 max-w-[1300px]">
      <header className="flex flex-wrap items-start gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-gray-900 flex items-center gap-2"><Wallet className="h-6 w-6 text-[#0047AB]" /> Other/Self Finance · dealer wallets</h1>
          <p className="mt-1 text-sm text-gray-500">
            Dealers who finance their own customers pay iTarang from a prepaid wallet: <strong>{inr(data?.prices.processing_charge)}</strong> when the credit report runs and <strong>{inr(data?.prices.disbursal_charge)}</strong> at dispatch ({inr(perFile)} a file).
          </p>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          <Link href="/admin/other-finance/emi-book" className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-bold text-gray-700 hover:bg-gray-50"><BookOpen className="h-4 w-4" /> EMI book</Link>
          <Link href="/admin/other-finance/device-requests" className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-bold text-gray-700 hover:bg-gray-50"><PowerOff className="h-4 w-4" /> Device requests</Link>
          <Link href="/admin/other-finance/revenue" className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-bold text-gray-700 hover:bg-gray-50"><IndianRupee className="h-4 w-4" /> Revenue</Link>
          <Link href="/admin/settings/other-finance" className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-bold text-gray-700 hover:bg-gray-50"><Settings className="h-4 w-4" /> Settings</Link>
          <Btn onClick={() => { setPicker(true); setPq(""); setPicks(null); }}><Plus className="h-4 w-4" /> Enable a dealer</Btn>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Tile label="Dealers enabled" value={data ? data.tiles.dealers_enabled : "—"} />
        <Tile label="Total balance" value={data ? inr(data.tiles.total_balance) : "—"} tone="green" />
        <Tile label="Charged this month" value={data ? inr(data.tiles.charged_month) : "—"} tone="violet" />
        <Tile label="Files this month" value={data ? data.tiles.files_month : "—"} tone="gray" />
        <Tile label="Low balance" value={data ? data.tiles.low_balance : "—"} tone={data?.tiles.low_balance ? "amber" : "gray"} />
      </div>

      <div className="relative max-w-sm">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search dealer…" className={`${inputCls} pl-9`} />
      </div>

      {notSetUp ? (
        <Empty title="Other/Self Finance is not set up on this database" hint="Migration E-404 has not been applied here." icon={<Landmark className="h-12 w-12" />} />
      ) : !data ? (
        <Skeleton rows={6} />
      ) : rows.length === 0 ? (
        <Empty title="No dealer has Other/Self Finance yet" hint="Use “Enable a dealer” to switch it on for one." icon={<Landmark className="h-12 w-12" />} />
      ) : (
        <div className="overflow-x-auto rounded-[20px] border border-gray-100 bg-white shadow-sm">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-left text-[10px] font-bold uppercase tracking-wide text-gray-500">
                <th className="px-4 py-3">Dealer</th><th className="px-4 py-3">Enabled</th><th className="px-4 py-3">Auto credit report</th>
                <th className="px-4 py-3 text-right">Balance</th><th className="px-4 py-3 text-right">Files left</th><th className="px-4 py-3 text-right">Charged (month)</th>
                <th className="px-4 py-3 text-right">Files (month)</th><th className="px-4 py-3">Last recharge</th><th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.dealer_code} className={`border-b border-gray-50 last:border-0 ${r.enabled ? "" : "opacity-60"}`}>
                  <td className="px-4 py-3">
                    <Link href={`/admin/other-finance/dealers/${encodeURIComponent(r.dealer_code)}`} className="font-bold text-gray-900 hover:text-[#0047AB]">{r.dealer_name}</Link>
                    <p className="text-[11px] text-gray-400">{r.dealer_code}{r.owner ? ` · ${r.owner}` : ""}</p>
                  </td>
                  <td className="px-4 py-3"><Switch checked={r.enabled} disabled={busy === r.dealer_code} onChange={(v) => patch(r.dealer_code, { enabled: v })} label="Other/Self Finance enabled" /></td>
                  <td className="px-4 py-3"><Switch checked={r.auto_credit_report} disabled={busy === r.dealer_code} onChange={(v) => patch(r.dealer_code, { auto_credit_report: v })} label="Automatic credit report" /></td>
                  <td className={`px-4 py-3 text-right font-bold ${r.enabled && r.low ? "text-amber-600" : "text-gray-900"}`}>{inr(r.balance)}{r.enabled && r.low && <span className="ml-1 rounded-full bg-amber-50 px-1.5 text-[10px]">low</span>}</td>
                  <td className="px-4 py-3 text-right text-gray-700">{r.files_left}</td>
                  <td className="px-4 py-3 text-right text-gray-700">{inr(r.charged_month)}</td>
                  <td className="px-4 py-3 text-right text-gray-700">{r.files_month}</td>
                  <td className="px-4 py-3 text-gray-600">{r.last_recharge_at ? `${inr(r.last_recharge_amount)} · ${dmy(r.last_recharge_at)}` : "—"}</td>
                  <td className="px-4 py-3 text-right"><Link href={`/admin/other-finance/dealers/${encodeURIComponent(r.dealer_code)}`} className="text-xs font-bold text-[#0047AB] hover:underline">Manage →</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {picker && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 pt-24" onClick={() => setPicker(false)}>
          <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-gray-900">Enable Other/Self Finance for a dealer</h3>
              <button onClick={() => setPicker(false)} className="rounded-lg p-1 text-gray-400 hover:bg-gray-100"><X className="h-4 w-4" /></button>
            </div>
            <div className="relative mt-3">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <input autoFocus value={pq} onChange={(e) => setPq(e.target.value)} placeholder="Dealer name, code or owner" className={`${inputCls} pl-9`} />
            </div>
            <div className="mt-3 max-h-80 overflow-y-auto divide-y divide-gray-50 rounded-xl border border-gray-100">
              {picks === null ? <p className="p-4 text-sm text-gray-400">Searching…</p> : picks.length === 0 ? <p className="p-4 text-sm text-gray-400">No dealer matches.</p> : picks.map((p) => (
                <button key={p.dealer_code} disabled={busy === p.dealer_code} onClick={() => enable(p)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-blue-50/50 disabled:opacity-50">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-gray-900">{p.company_name}</p>
                    <p className="text-[11px] text-gray-400">{p.dealer_code}{p.owner_name ? ` · ${p.owner_name}` : ""}</p>
                  </div>
                  <span className="text-xs font-bold text-[#0047AB]">Enable →</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
