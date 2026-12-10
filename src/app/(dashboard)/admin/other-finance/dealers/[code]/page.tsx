"use client";

// E-404 — Admin › Other Finance › one dealer: switches, price overrides, wallet
// (manual credit + ledger) and the dealer's files.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Landmark, Phone, Plus, User, Wallet } from "lucide-react";
import { toast } from "sonner";
import { api, Btn, dmyt, Field, inputCls, inr, Skeleton, Switch } from "@/components/other-finance/admin-ui";
import { OfFilesTable, type OfAdminRow } from "@/app/(dashboard)/admin/kyc-review/_components/OtherFinanceTab";

type Snapshot = {
  dealer: { code: string; name: string; owner: string | null; phone: string | null };
  config: { enabled: boolean; auto_credit_report: boolean; auto_approve: boolean; customer_reminders: boolean; overdue_days: number | null; processing_charge: string | null; disbursal_charge: string | null; access_months: number | null; min_credit_score: number | null; reminder_settings?: Rem | null; alert_prefs?: Alerts | null; charge_mode?: string | null; full_file_charge?: string | null; verification_prices?: Partial<Record<CheckKey, number>> | null };
  prices: { processing_charge: number; disbursal_charge: number; access_months: number; overdue_days: number; min_credit_score: number; per_file: number; overridden: string[]; charge_mode?: string; step_total?: number; full_file_charge?: number; verification_prices?: Record<CheckKey, number> };
  wallet: { balance: number; files_left: number; low: boolean; blocked: boolean; last_recharge: { amount: number; at: string } | null };
  ledger: Array<{ id: string; kind: string; charge_type: string | null; description: string | null; amount: string; balance_after: string; plan_id: string | null; reason: string | null; created_at: string }>;
  files: Array<Omit<OfAdminRow, "dealer_name" | "dealer_owner" | "wallet_balance" | "waiting_hours">>;
};

type CheckKey = "aadhaar" | "pan" | "bank" | "rc";
const CHECKS: Array<[CheckKey, string]> = [["aadhaar", "Aadhaar ₹"], ["pan", "PAN ₹"], ["bank", "Bank ₹"], ["rc", "RC ₹"]];
type Rem = { sms: boolean; whatsapp: boolean; kinds: string[] };
type Alerts = { offline: boolean; out_of_city: boolean; deep_discharge: boolean; over_temp: boolean; health: boolean };
const REMINDER_KINDS: Array<[string, string]> = [["due_3d", "Due in 3 days"], ["due_today", "Due today"], ["overdue_1", "Overdue 1 day"], ["overdue_3", "Overdue 3 days"], ["overdue_7", "Overdue 7 days"], ["received", "Payment received"]];
const ALERT_PREFS: Array<[keyof Alerts, string, string]> = [["offline", "Offline > 48 h", "Device silent for two days"], ["out_of_city", "Out of city", "Battery seen outside the dealer's city"], ["deep_discharge", "Deep discharge", "Charge below 15%"], ["over_temp", "Over-temperature / BMS fault", "Pack above 55 °C or a BMS fault flag"], ["health", "Health drop", "SoH below 85% / 70%"]];
const KIND: Record<string, string> = { topup: "Recharge", charge: "Charge", refund: "Refund", manual_credit: "Credit by iTarang", reversal: "Reversal", adjustment: "Adjustment" };

export default function OtherFinanceDealerPage() {
  const params = useParams<{ code: string }>();
  const code = decodeURIComponent(params.code);
  const [s, setS] = useState<Snapshot | null>(null);
  const [cfg, setCfg] = useState<Record<string, string | boolean>>({});
  const [saving, setSaving] = useState(false);
  const [rem, setRem] = useState<Rem>({ sms: true, whatsapp: true, kinds: REMINDER_KINDS.map((k) => k[0]) });
  const [alerts, setAlerts] = useState<Alerts>({ offline: true, out_of_city: true, deep_discharge: false, over_temp: false, health: false });
  const [credit, setCredit] = useState({ amount: "", reason: "" });
  const [crediting, setCrediting] = useState(false);
  const [now] = useState(() => Date.now());

  const load = useCallback(async () => {
    const r = await api<Snapshot>(`/api/admin/other-finance/dealers/${encodeURIComponent(code)}`);
    if (!r.ok) return toast.error(r.message);
    setS(r.data);
    const c = r.data.config;
    setCfg({
      enabled: c.enabled, auto_credit_report: c.auto_credit_report, auto_approve: c.auto_approve, customer_reminders: c.customer_reminders,
      processing_charge: c.processing_charge ?? "", disbursal_charge: c.disbursal_charge ?? "", access_months: c.access_months?.toString() ?? "",
      overdue_days: c.overdue_days?.toString() ?? "", min_credit_score: c.min_credit_score?.toString() ?? "",
      charge_mode: c.charge_mode ?? "", full_file_charge: c.full_file_charge ?? "",
      ...Object.fromEntries(CHECKS.map(([k]) => [`vp_${k}`, c.verification_prices?.[k] != null ? String(c.verification_prices[k]) : ""])),
    });
    if (c.reminder_settings) setRem(c.reminder_settings);
    if (c.alert_prefs) setAlerts(c.alert_prefs);
  }, [code]);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const save = async () => {
    setSaving(true);
    const num = (k: string) => (cfg[k] === "" || cfg[k] == null ? null : Number(cfg[k]));
    const r = await api(`/api/admin/other-finance/dealers/${encodeURIComponent(code)}`, {
      method: "PUT",
      body: JSON.stringify({
        enabled: !!cfg.enabled, auto_credit_report: !!cfg.auto_credit_report, auto_approve: !!cfg.auto_approve, customer_reminders: !!cfg.customer_reminders,
        processing_charge: num("processing_charge"), disbursal_charge: num("disbursal_charge"), access_months: num("access_months"), overdue_days: num("overdue_days"), min_credit_score: num("min_credit_score"),
        reminder_settings: rem, alert_prefs: alerts,
        charge_mode: cfg.charge_mode ? cfg.charge_mode : null,
        full_file_charge: num("full_file_charge"),
        verification_prices: (() => {
          const vp = Object.fromEntries(CHECKS.filter(([k]) => cfg[`vp_${k}`] !== "" && cfg[`vp_${k}`] != null).map(([k]) => [k, Number(cfg[`vp_${k}`])]));
          return Object.keys(vp).length ? vp : null;
        })(),
      }),
    });
    setSaving(false);
    if (!r.ok) return toast.error(r.message);
    toast.success("Saved");
    void load();
  };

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

  const priceField = (key: string, label: string, hint: string) => {
    const pr = s.prices as unknown as Record<string, unknown>;
    const global = key.startsWith("vp_") ? s.prices.verification_prices?.[key.slice(3) as CheckKey] ?? "" : String(pr[key] ?? "");
    const overridden = key.startsWith("vp_") ? cfg[key] !== "" && cfg[key] != null : s.prices.overridden.includes(key);
    return (
      <Field label={`${label}${overridden ? " · override" : ""}`} hint={hint}>
        <input type="number" value={String(cfg[key] ?? "")} onChange={(e) => setCfg({ ...cfg, [key]: e.target.value })} placeholder={`default ${global}`} className={`${inputCls} ${overridden ? "border-[#0047AB]" : ""}`} />
      </Field>
    );
  };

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

      <div className="grid gap-5 lg:grid-cols-2">
        <div className="space-y-5">
          <section className="rounded-[20px] border border-gray-100 bg-white p-5 shadow-sm">
            <h2 className="text-sm font-bold text-gray-900">Switches</h2>
            <ul className="mt-3 divide-y divide-gray-50">
              {[
                ["enabled", "Other/Self Finance enabled", "The dealer sees “Other/Self Finance” as a payment method and can open files."],
                ["auto_credit_report", "Automatic credit report", "Run the credit report as soon as documents + consent are in (and the wallet covers it). Off = Admin presses Run."],
                ["customer_reminders", "EMI reminders to the customer", "SMS reminders before each due date (needs the DLT template)."],
              ].map(([k, l, h]) => (
                <li key={k} className="flex items-center gap-4 py-3">
                  <div className="flex-1"><p className="text-sm font-semibold text-gray-800">{l}</p><p className="text-[11px] text-gray-400">{h}</p></div>
                  <Switch checked={!!cfg[k]} onChange={(v) => setCfg({ ...cfg, [k]: v })} label={l} />
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-[20px] border border-gray-100 bg-white p-5 shadow-sm">
            <h2 className="text-sm font-bold text-gray-900">Customer reminders (Phase 3)</h2>
            <p className="mt-0.5 text-[11px] text-gray-400">Only when “EMI reminders to the customer” is on. Texts come from Settings › EMI messages (approved DLT templates); the lender name is this dealer.</p>
            <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2">
              <label className="flex items-center gap-2 text-xs font-semibold text-gray-700"><Switch checked={rem.sms} onChange={(v) => setRem({ ...rem, sms: v })} label="SMS" /> SMS</label>
              <label className="flex items-center gap-2 text-xs font-semibold text-gray-700"><Switch checked={rem.whatsapp} onChange={(v) => setRem({ ...rem, whatsapp: v })} label="WhatsApp" /> WhatsApp</label>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {REMINDER_KINDS.map(([k, l]) => (
                <button key={k} type="button" onClick={() => setRem({ ...rem, kinds: rem.kinds.includes(k) ? rem.kinds.filter((x) => x !== k) : [...rem.kinds, k] })} className={`rounded-full border px-3 py-1 text-xs font-semibold ${rem.kinds.includes(k) ? "border-[#0047AB] bg-[#0047AB] text-white" : "border-gray-200 bg-white text-gray-600"}`}>{l}</button>
              ))}
            </div>
          </section>

          <section className="rounded-[20px] border border-gray-100 bg-white p-5 shadow-sm">
            <h2 className="text-sm font-bold text-gray-900">Battery alerts to the dealer (Phase 2)</h2>
            <p className="mt-0.5 text-[11px] text-gray-400">Bell + WhatsApp line to the dealer, once a day per battery and kind. Admin is told too when the file is also overdue.</p>
            <ul className="mt-3 divide-y divide-gray-50">
              {ALERT_PREFS.map(([k, l, h]) => (
                <li key={k} className="flex items-center gap-4 py-2.5">
                  <div className="flex-1"><p className="text-sm font-semibold text-gray-800">{l}</p><p className="text-[11px] text-gray-400">{h}</p></div>
                  <Switch checked={alerts[k]} onChange={(v) => setAlerts({ ...alerts, [k]: v })} label={l} />
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-[20px] border border-gray-100 bg-white p-5 shadow-sm">
            <h2 className="text-sm font-bold text-gray-900">Prices &amp; rules for this dealer</h2>
            <p className="mt-0.5 text-[11px] text-gray-400">Blank = use the global default from Settings. A value here overrides it for this dealer only.</p>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <label className="col-span-2 block">
                <span className="text-xs font-semibold text-gray-700">Charge mode</span>
                <select value={String(cfg.charge_mode ?? "")} onChange={(e) => setCfg({ ...cfg, charge_mode: e.target.value })} className={`${inputCls} mt-1`}>
                  <option value="">Dealer&apos;s choice / Settings default ({s.prices.charge_mode === "full_file" ? "full-file" : "step by step"})</option>
                  <option value="step">Step by step (each check when it succeeds)</option>
                  <option value="full_file">One-time full-file fee at Submit</option>
                </select>
              </label>
              {priceField("full_file_charge", "Full-file fee ₹", "One charge at Submit, verification → dispatch")}
              {CHECKS.map(([k, l]) => <div key={k}>{priceField(`vp_${k}`, `${l.replace(" ₹", "")} check ₹`, "Step mode, once on success")}</div>)}
              {priceField("processing_charge", "Credit report ₹", "Step mode: taken when the credit report succeeds")}
              {priceField("disbursal_charge", "Disbursal charge ₹", "Taken at dispatch")}
              {priceField("access_months", "Access months", "Full access per disbursed file")}
              {priceField("overdue_days", "Overdue days (N)", "Days late before “overdue”")}
              {priceField("min_credit_score", "Minimum score", "Below it, auto-approve never fires")}
            </div>
            <p className="mt-3 text-xs text-gray-500">Effective: <strong>{s.prices.charge_mode === "full_file" ? "one-time fee" : "step by step"}</strong> — one complete file costs <strong>{inr(s.prices.per_file)}</strong>{s.prices.step_total != null ? <> (step-by-step total {inr(s.prices.step_total)}, full-file fee {inr(s.prices.full_file_charge ?? 0)})</> : null}, {s.prices.access_months} months access.</p>
            <div className="mt-4 flex justify-end"><Btn busy={saving} onClick={save}>Save</Btn></div>
          </section>
        </div>

        <div className="space-y-5">
          <section className="rounded-[20px] bg-gradient-to-br from-[#0047AB] to-[#1D4ED8] p-5 text-white shadow-sm">
            <div className="flex items-center gap-2 text-blue-100"><Wallet className="h-4 w-4" /><span className="text-xs font-bold uppercase tracking-wide">Wallet</span></div>
            <p className="mt-2 text-4xl font-black">{inr(s.wallet.balance)}</p>
            <p className="mt-1 text-sm text-blue-100">covers <strong className="text-white">{s.wallet.files_left}</strong> more file{s.wallet.files_left === 1 ? "" : "s"}{s.wallet.low ? " · low" : ""}{s.wallet.blocked ? " · cannot run a report" : ""}</p>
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

          <section className="rounded-[20px] border border-gray-100 bg-white shadow-sm">
            <h2 className="px-5 pt-4 text-sm font-bold text-gray-900">Ledger</h2>
            <div className="max-h-80 overflow-y-auto">
              {s.ledger.length === 0 ? <p className="px-5 py-6 text-sm text-gray-400">No entries yet.</p> : (
                <table className="min-w-full text-xs">
                  <tbody>
                    {s.ledger.map((l) => (
                      <tr key={l.id} className="border-t border-gray-50">
                        <td className="px-5 py-2 text-gray-400 whitespace-nowrap">{dmyt(l.created_at)}</td>
                        <td className="px-2 py-2"><p className="font-semibold text-gray-800">{KIND[l.kind] ?? l.kind}{l.charge_type ? ` · ${l.charge_type}` : ""}</p><p className="text-gray-400 truncate max-w-[260px]">{l.description ?? l.reason ?? ""}</p></td>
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
