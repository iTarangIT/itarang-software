"use client";

// E-404 — Admin › Other Finance › EMI book. Read-only view of every dealer-managed
// instalment plan (doc §9.5); the only write is the Admin reverse of a payment.

import { Fragment, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, BookOpen, ChevronDown, ChevronRight, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { api, Btn, dmy, dmyt, Empty, inputCls, inr, Skeleton, StatusChip, Tile } from "@/components/other-finance/admin-ui";

type Progress = { total: number; paid: number; outstanding: number; paid_count: number; total_count: number; overdue_count: number; overdue_amount: number; next_due: { seq: number; due_date: string; remaining: number } | null; max_overdue_days: number };
type Row = {
  plan: { id: string; file_no: string; lead_id: string; dealer_code: string; status: string; battery_model: string | null; battery_serial: string | null; loan_amount: string | null; emi: string | null; tenure_months: number | null; disbursed_at: string | null; access_until: string | null };
  customer: string; phone: string | null; city: string | null; progress: Progress; dealer_name: string;
};
type Totals = { files: number; outstanding: number; overdue_files: number; overdue_amount: number };
type Inst = { id: string; seq: number; due_date: string; amount: string; amount_paid: string; status: string; paid_at: string | null };
type Pay = { id: string; amount: string; mode: string; reference: string | null; paid_on: string; recorded_by_name: string | null; channel: string; reversed_at: string | null; reversal_reason: string | null };

export default function EmiBookPage() {
  const [dealer, setDealer] = useState("");
  const [status, setStatus] = useState<"" | "active" | "closed">("active");
  const [overdue, setOverdue] = useState(false);
  const [data, setData] = useState<{ rows: Row[]; totals: Totals } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [detail, setDetail] = useState<Record<string, { schedule: Inst[]; payments: Pay[] }>>({});
  const [reverse, setReverse] = useState<{ planId: string; id: string; amount: string } | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setData(null);
    const qs = new URLSearchParams();
    if (dealer.trim()) qs.set("dealer", dealer.trim());
    if (status) qs.set("status", status);
    if (overdue) qs.set("overdue", "1");
    const r = await api<{ rows: Row[]; totals: Totals }>(`/api/admin/other-finance/emi-book?${qs}`);
    if (!r.ok) {
      toast.error(r.message);
      return setData({ rows: [], totals: { files: 0, outstanding: 0, overdue_files: 0, overdue_amount: 0 } });
    }
    setData(r.data);
  }, [dealer, status, overdue]);
  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  const toggle = async (planId: string) => {
    if (open === planId) return setOpen(null);
    setOpen(planId);
    if (detail[planId]) return;
    const r = await api<{ schedule: Inst[]; payments: Pay[] }>(`/api/admin/other-finance/emi-book?plan=${planId}`);
    if (r.ok) setDetail((d) => ({ ...d, [planId]: r.data }));
    else toast.error(r.message);
  };

  const doReverse = async () => {
    if (!reverse) return;
    setBusy(true);
    const r = await api(`/api/admin/other-finance/payments/${reverse.id}/reverse`, { method: "POST", body: JSON.stringify({ plan_id: reverse.planId, reason }) });
    setBusy(false);
    if (!r.ok) return toast.error(r.message);
    toast.success("Payment reversed");
    const pid = reverse.planId;
    setReverse(null);
    setReason("");
    setDetail((d) => { const n = { ...d }; delete n[pid]; return n; });
    void load();
    const rr = await api<{ schedule: Inst[]; payments: Pay[] }>(`/api/admin/other-finance/emi-book?plan=${pid}`);
    if (rr.ok) setDetail((d) => ({ ...d, [pid]: rr.data }));
  };

  return (
    <div className="px-6 md:px-8 py-6 space-y-6 max-w-[1300px]">
      <Link href="/admin/other-finance" className="inline-flex items-center gap-1 text-xs font-bold text-gray-500 hover:text-[#0047AB]"><ArrowLeft className="h-3.5 w-3.5" /> Dealer wallets</Link>
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-gray-900 flex items-center gap-2"><BookOpen className="h-6 w-6 text-[#0047AB]" /> Other/Self Finance · EMI book</h1>
        <p className="mt-1 text-sm text-gray-500">Every dealer-managed instalment plan and where it stands. The dealer records payments; iTarang only watches — and can reverse a wrong entry.</p>
      </header>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile label="Files" value={data ? data.totals.files : "—"} />
        <Tile label="Outstanding" value={data ? inr(data.totals.outstanding) : "—"} tone="violet" />
        <Tile label="Files with overdue EMIs" value={data ? data.totals.overdue_files : "—"} tone={data?.totals.overdue_files ? "red" : "gray"} />
        <Tile label="Overdue amount" value={data ? inr(data.totals.overdue_amount) : "—"} tone={data?.totals.overdue_amount ? "red" : "gray"} />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <input value={dealer} onChange={(e) => setDealer(e.target.value)} placeholder="Dealer code" className={`${inputCls} w-56`} />
        <div className="flex gap-1 rounded-xl border border-gray-200 bg-white p-1">
          {([["active", "Active"], ["closed", "Completed"], ["", "All"]] as const).map(([v, l]) => (
            <button key={l} onClick={() => setStatus(v)} className={`rounded-lg px-3 py-1.5 text-xs font-bold ${status === v ? "bg-[#0047AB] text-white" : "text-gray-600 hover:bg-gray-50"}`}>{l}</button>
          ))}
        </div>
        <label className="inline-flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={overdue} onChange={(e) => setOverdue(e.target.checked)} className="h-4 w-4 rounded border-gray-300 text-[#0047AB]" /> Overdue only
        </label>
      </div>

      {!data ? <Skeleton rows={6} /> : data.rows.length === 0 ? (
        <Empty title="No plans match" hint="Plans appear here once a dealer dispatches a battery on an approved Other/Self Finance file." icon={<BookOpen className="h-12 w-12" />} />
      ) : (
        <div className="overflow-x-auto rounded-[20px] border border-gray-100 bg-white shadow-sm">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-left text-[10px] font-bold uppercase tracking-wide text-gray-500">
                <th className="px-3 py-3" /><th className="px-3 py-3">Dealer</th><th className="px-3 py-3">Customer</th><th className="px-3 py-3">File</th><th className="px-3 py-3">Battery</th>
                <th className="px-3 py-3 text-right">Loan</th><th className="px-3 py-3 text-right">EMI</th><th className="px-3 py-3">Paid</th><th className="px-3 py-3 text-right">Outstanding</th>
                <th className="px-3 py-3">Overdue</th><th className="px-3 py-3">Next due</th><th className="px-3 py-3">Status</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => {
                const p = r.progress;
                const pct = p.total ? Math.round((p.paid / p.total) * 100) : 0;
                const isOpen = open === r.plan.id;
                const det = detail[r.plan.id];
                return (
                  <Fragment key={r.plan.id}>
                    <tr onClick={() => toggle(r.plan.id)} className="cursor-pointer border-b border-gray-50 hover:bg-blue-50/40">
                      <td className="px-3 py-3 text-gray-400">{isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</td>
                      <td className="px-3 py-3"><p className="font-bold text-gray-900">{r.dealer_name}</p><p className="text-[11px] text-gray-400">{r.plan.dealer_code}</p></td>
                      <td className="px-3 py-3"><p className="font-bold text-gray-900">{r.customer}</p><p className="text-[11px] text-gray-400">{r.phone ?? "—"}</p></td>
                      <td className="px-3 py-3 font-mono text-xs font-bold text-gray-700">{r.plan.file_no}</td>
                      <td className="px-3 py-3 text-xs text-gray-600">{r.plan.battery_model ?? "—"}<br /><span className="text-gray-400">{r.plan.battery_serial ?? ""}</span></td>
                      <td className="px-3 py-3 text-right">{inr(r.plan.loan_amount)}</td>
                      <td className="px-3 py-3 text-right">{inr(r.plan.emi)}</td>
                      <td className="px-3 py-3">
                        <p className="text-xs font-bold text-gray-800">{p.paid_count}/{p.total_count}</p>
                        <div className="mt-1 h-1.5 w-24 rounded-full bg-gray-100"><div className="h-1.5 rounded-full bg-emerald-500" style={{ width: `${pct}%` }} /></div>
                      </td>
                      <td className="px-3 py-3 text-right font-bold text-gray-900">{inr(p.outstanding)}</td>
                      <td className="px-3 py-3">{p.overdue_count ? <span className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-bold text-red-700">{p.overdue_count} · {inr(p.overdue_amount)} · {p.max_overdue_days} d</span> : <span className="text-xs text-gray-400">—</span>}</td>
                      <td className="px-3 py-3 text-xs text-gray-600">{p.next_due ? `${dmy(p.next_due.due_date)} · ${inr(p.next_due.remaining)}` : "—"}</td>
                      <td className="px-3 py-3"><StatusChip status={r.plan.status} /></td>
                    </tr>
                    {isOpen && (
                      <tr className="border-b border-gray-100 bg-gray-50/60">
                        <td colSpan={12} className="px-6 py-4">
                          {!det ? <Skeleton rows={3} /> : (
                            <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
                              <div className="overflow-x-auto rounded-xl border border-gray-100 bg-white">
                                <table className="min-w-full text-xs">
                                  <thead className="bg-gray-50 text-left text-[10px] font-bold uppercase text-gray-500"><tr><th className="px-3 py-2">#</th><th className="px-3 py-2">Due</th><th className="px-3 py-2 text-right">EMI</th><th className="px-3 py-2 text-right">Paid</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Paid on</th></tr></thead>
                                  <tbody>
                                    {det.schedule.map((i) => (
                                      <tr key={i.id} className="border-t border-gray-50">
                                        <td className="px-3 py-1.5 font-bold text-gray-600">{i.seq}</td><td className="px-3 py-1.5">{dmy(i.due_date)}</td>
                                        <td className="px-3 py-1.5 text-right">{inr(i.amount)}</td><td className="px-3 py-1.5 text-right text-emerald-700">{inr(i.amount_paid)}</td>
                                        <td className="px-3 py-1.5 capitalize">{i.status}</td><td className="px-3 py-1.5 text-gray-400">{i.paid_at ? dmy(i.paid_at) : "—"}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                              <div className="rounded-xl border border-gray-100 bg-white p-3">
                                <p className="mb-2 text-[10px] font-bold uppercase tracking-wide text-gray-500">Payments</p>
                                {det.payments.length === 0 && <p className="text-xs text-gray-400">None yet.</p>}
                                <ul className="space-y-1.5">
                                  {det.payments.map((pay) => (
                                    <li key={pay.id} className={`flex items-center gap-2 text-xs ${pay.reversed_at ? "text-gray-400 line-through" : ""}`}>
                                      <span className="font-bold text-gray-900">{inr(pay.amount)}</span>
                                      <span className="text-gray-500">{pay.mode.replace("_", " ")}{pay.reference ? ` · ${pay.reference}` : ""}</span>
                                      <span className="text-gray-400">· {dmy(pay.paid_on)} · {pay.recorded_by_name ?? pay.channel}</span>
                                      {!pay.reversed_at ? (
                                        <button onClick={() => setReverse({ planId: r.plan.id, id: pay.id, amount: pay.amount })} className="ml-auto inline-flex items-center gap-1 rounded-md border border-gray-200 px-1.5 py-0.5 text-[10px] font-bold text-gray-600 hover:bg-red-50 hover:text-red-700"><RotateCcw className="h-3 w-3" /> Reverse</button>
                                      ) : <span className="ml-auto text-[10px] no-underline" title={pay.reversal_reason ?? ""}>reversed {dmyt(pay.reversed_at)}</span>}
                                    </li>
                                  ))}
                                </ul>
                                <p className="mt-3 text-[11px] text-gray-400">Disbursed {dmy(r.plan.disbursed_at)} · access until {dmy(r.plan.access_until)} · <Link href={`/admin/kyc-review/${r.plan.lead_id}`} className="font-bold text-[#0047AB] hover:underline">open the customer file</Link></p>
                              </div>
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {reverse && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setReverse(null)}>
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h4 className="text-base font-bold text-gray-900">Reverse payment of {inr(reverse.amount)}?</h4>
            <p className="mt-1 text-xs text-gray-500">The instalments it paid go back to due and the dealer is told. Say why.</p>
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className={`${inputCls} mt-3 h-auto py-2`} placeholder="Reason" />
            <div className="mt-4 flex justify-end gap-2">
              <Btn tone="ghost" small onClick={() => setReverse(null)}>Cancel</Btn>
              <Btn tone="red" small busy={busy} disabled={reason.trim().length < 3} onClick={doReverse}>Reverse</Btn>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
