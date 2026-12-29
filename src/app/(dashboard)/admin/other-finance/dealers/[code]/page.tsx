"use client";

// E-404 — Admin › Other Finance › one dealer: the configuration the Sales Head
// controls (DealerConfigForm, E-409), the wallet (manual credit + ledger), the files.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Landmark, Phone, Plus, User, Wallet } from "lucide-react";
import { toast } from "sonner";
import { api, Btn, dmyt, Field, inputCls, inr, Skeleton } from "@/components/other-finance/admin-ui";
import type { EffectivePrices, OtherFinancePrices } from "@/lib/other-finance/rules";
import { PAYMENT_PLAN_LABEL } from "@/lib/other-finance/payment-structure";
import { ReceiptTestCard } from "./ReceiptTestCard";
import { DealerConfigForm, type AutoRecharge, type DealerConfig, type Templates } from "./DealerConfigForm";
import { OfFilesTable, type OfAdminRow } from "@/app/(dashboard)/admin/kyc-review/_components/OtherFinanceTab";

type Snapshot = {
  dealer: { code: string; name: string; owner: string | null; phone: string | null };
  config: DealerConfig;
  prices: EffectivePrices;
  defaults: OtherFinancePrices;
  auto_recharge: AutoRecharge;
  wallet: { balance: number; files_left: number; low: boolean; blocked: boolean; last_recharge: { amount: number; at: string } | null };
  ledger: Array<{ id: string; kind: string; charge_type: string | null; payment_label: string | null; description: string | null; amount: string; balance_after: string; plan_id: string | null; reason: string | null; created_at: string }>;
  files: Array<Omit<OfAdminRow, "dealer_name" | "dealer_owner" | "wallet_balance" | "waiting_hours">>;
};

const KIND: Record<string, string> = { topup: "Recharge", charge: "Charge", refund: "Refund", manual_credit: "Credit by iTarang", reversal: "Reversal", adjustment: "Adjustment" };

export default function OtherFinanceDealerPage() {
  const params = useParams<{ code: string }>();
  const code = decodeURIComponent(params.code);
  const [s, setS] = useState<Snapshot | null>(null);
  const [rev, setRev] = useState(0);
  const [templates, setTemplates] = useState<Templates | null>(null);
  const [credit, setCredit] = useState({ amount: "", reason: "" });
  const [crediting, setCrediting] = useState(false);
  const [now] = useState(() => Date.now());

  const load = useCallback(async () => {
    const r = await api<Snapshot>(`/api/admin/other-finance/dealers/${encodeURIComponent(code)}`);
    if (!r.ok) return toast.error(r.message);
    setS(r.data);
    setRev((n) => n + 1);
  }, [code]);
  useEffect(() => {
    const t = setTimeout(() => {
      void load();
      void api<Templates>("/api/admin/other-finance/wa-templates").then((r) => { if (r.ok) setTemplates(r.data); });
    }, 0);
    return () => clearTimeout(t);
  }, [load]);

  const addCredit = async () => {
    setCrediting(true);
    const r = await api<{ balance_after: number; advanced: number }>(`/api/admin/other-finance/dealers/${encodeURIComponent(code)}`, { method: "POST", body: JSON.stringify({ amount: Number(credit.amount), reason: credit.reason }) });
    setCrediting(false);
    if (!r.ok) return toast.error(r.message);
    toast.success(`Credited ${inr(credit.amount)} — balance ${inr(r.data.balance_after)}${r.data.advanced ? ` · ${r.data.advanced} waiting file(s) moved on` : ""}`);
    setCredit({ amount: "", reason: "" });
    void load();
  };

  if (!s) return <div className="px-6 md:px-8 py-6 max-w-[1300px]"><Skeleton rows={8} /></div>;

  const fileRows: OfAdminRow[] = s.files.map((f) => ({ ...f, dealer_name: s.dealer.name, dealer_owner: s.dealer.owner, wallet_balance: s.wallet.balance, waiting_hours: Math.max(0, Math.round((now - new Date(f.results_ready_at ?? f.created_at).getTime()) / 36e5)) }));

  return (
    <div className="px-6 md:px-8 py-6 space-y-6 max-w-[1300px]">
      <Link href="/admin/other-finance" className="inline-flex items-center gap-1 text-xs font-bold text-gray-500 hover:text-[#0047AB]"><ArrowLeft className="h-3.5 w-3.5" /> All dealer wallets</Link>
      <header className="flex flex-wrap items-center gap-4">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#0047AB]/10 text-[#0047AB]"><Landmark className="h-6 w-6" /></div>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-gray-900">{s.dealer.name}</h1>
          <p className="text-sm text-gray-500 flex flex-wrap items-center gap-3">
            <span className="font-mono text-xs">{s.dealer.code}</span>
            {s.dealer.owner && <span className="inline-flex items-center gap-1"><User className="h-3.5 w-3.5" /> {s.dealer.owner}</span>}
            {s.dealer.phone && <span className="inline-flex items-center gap-1"><Phone className="h-3.5 w-3.5" /> {s.dealer.phone}</span>}
          </p>
        </div>
        <span className={`ml-auto rounded-full px-3 py-1 text-xs font-bold ${s.config.enabled ? "bg-emerald-50 text-emerald-700" : "bg-gray-100 text-gray-500"}`}>{s.config.enabled ? "Other/Self Finance ON" : "Other/Self Finance OFF"}</span>
      </header>

      <div className="grid gap-5 lg:grid-cols-[3fr_2fr] lg:items-start">
        <DealerConfigForm key={rev} code={code} config={s.config} defaults={s.defaults} autoRecharge={s.auto_recharge} templates={templates} onSaved={load} />

        <div className="space-y-5">
          <section className="rounded-[20px] bg-gradient-to-br from-[#0047AB] to-[#1D4ED8] p-5 text-white shadow-sm">
            <div className="flex items-center gap-2 text-blue-100"><Wallet className="h-4 w-4" /><span className="text-xs font-bold uppercase tracking-wide">Wallet</span></div>
            <p className="mt-2 text-4xl font-black">{inr(s.wallet.balance)}</p>
            <p className="mt-1 text-sm text-blue-100">covers <strong className="text-white">{s.wallet.files_left}</strong> more file{s.wallet.files_left === 1 ? "" : "s"}{s.wallet.low ? " · low" : ""}{s.wallet.blocked ? " · cannot submit a new file" : ""}</p>
            <p className="mt-2 text-sm text-blue-100">{PAYMENT_PLAN_LABEL[s.prices.charge_mode]}: <strong className="text-white">{inr(s.prices.per_file)}</strong> a file</p>
            {s.wallet.last_recharge && <p className="mt-2 text-[11px] text-blue-200">Last credit {inr(s.wallet.last_recharge.amount)} · {dmyt(s.wallet.last_recharge.at)}</p>}
          </section>

          <section className="rounded-[20px] border border-gray-100 bg-white p-5 shadow-sm">
            <h2 className="text-sm font-bold text-gray-900 flex items-center gap-2"><Plus className="h-4 w-4 text-[#0047AB]" /> Add credit</h2>
            <p className="mt-0.5 text-[11px] text-gray-400">Pilots, goodwill, a payment received outside Razorpay. The reason goes on the ledger.</p>
            <div className="mt-3 grid grid-cols-[120px_1fr] gap-3">
              <Field label="Amount ₹"><input type="number" min={1} value={credit.amount} onChange={(e) => setCredit({ ...credit, amount: e.target.value })} className={inputCls} /></Field>
              <Field label="Reason"><input value={credit.reason} onChange={(e) => setCredit({ ...credit, reason: e.target.value })} className={inputCls} placeholder="e.g. Pilot credit, Dec 2026" /></Field>
            </div>
            <div className="mt-3 flex justify-end"><Btn tone="green" busy={crediting} disabled={!(Number(credit.amount) > 0) || credit.reason.trim().length < 3} onClick={addCredit}>Credit wallet</Btn></div>
          </section>

          <ReceiptTestCard code={code} />

          <section className="rounded-[20px] border border-gray-100 bg-white shadow-sm">
            <h2 className="px-5 pt-4 text-sm font-bold text-gray-900">Ledger</h2>
            <div className="max-h-80 overflow-y-auto">
              {s.ledger.length === 0 ? <p className="px-5 py-6 text-sm text-gray-400">No entries yet.</p> : (
                <table className="min-w-full text-xs">
                  <tbody>
                    {s.ledger.map((l) => (
                      <tr key={l.id} className="border-t border-gray-50">
                        <td className="px-5 py-2 text-gray-400 whitespace-nowrap">{dmyt(l.created_at)}</td>
                        <td className="px-2 py-2"><p className="font-semibold text-gray-800">{KIND[l.kind] ?? l.kind}{l.payment_label ? ` · ${l.payment_label}` : ""}</p><p className="text-gray-400 truncate max-w-[260px]">{l.description ?? l.reason ?? ""}</p></td>
                        <td className={`px-2 py-2 text-right font-bold whitespace-nowrap ${Number(l.amount) < 0 ? "text-red-600" : "text-emerald-700"}`}>{Number(l.amount) < 0 ? "−" : "+"}{inr(Math.abs(Number(l.amount)))}</td>
                        <td className="px-5 py-2 text-right text-gray-500 whitespace-nowrap">{inr(l.balance_after)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        </div>
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-bold text-gray-900">Files ({s.files.length})</h2>
        {s.files.length === 0 ? <p className="rounded-[20px] border border-gray-100 bg-white px-5 py-8 text-center text-sm text-gray-400">No Other/Self Finance files for this dealer yet.</p> : <OfFilesTable rows={fileRows} showDealer={false} />}
      </section>
    </div>
  );
}
