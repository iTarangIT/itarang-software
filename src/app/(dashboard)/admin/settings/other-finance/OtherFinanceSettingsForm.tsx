"use client";

// E-404 — Settings › Other Finance (/api/admin/other-finance/settings).

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { api, Btn, inputCls, inr, Skeleton } from "@/components/other-finance/admin-ui";

type Prices = {
  processing_charge: number; disbursal_charge: number; access_months: number; overdue_days: number; low_balance_files: number;
  min_credit_score: number; refund_days_after_dispatch: number; recharge_default: number; report_rerun_days: number;
  // E-405 Phase 2 / 3
  gst_pct: number; renewal_charge: number; device_request_expiry_hours: number; notice_helpline: string; low_charge_pct: number;
  // E-408 Kartik review
  verification_prices: { aadhaar: number; pan: number; bank: number; rc: number };
  full_file_charge: number;
  default_charge_mode: "step" | "full_file";
};

// E-408 — flattened into the draft as vp_<check>.
const CHECKS: Array<{ key: "aadhaar" | "pan" | "bank" | "rc"; label: string }> = [
  { key: "aadhaar", label: "Aadhaar (DigiLocker)" },
  { key: "pan", label: "PAN" },
  { key: "bank", label: "Bank account" },
  { key: "rc", label: "RC" },
];
const flatten = (p: Prices): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(p).filter(([k]) => k !== "verification_prices").map(([k, v]) => [k, String(v)])),
  ...Object.fromEntries(CHECKS.map((c) => [`vp_${c.key}`, String(p.verification_prices?.[c.key] ?? 0)])),
});

const FIELDS: Array<{ key: keyof Prices; label: string; unit: string; hint: string }> = [
  { key: "processing_charge", label: "Credit report (processing) charge", unit: "₹", hint: "Step-by-step mode: taken from the dealer wallet when the credit report comes back successfully. A failed pull is not charged." },
  { key: "full_file_charge", label: "One-time full-file fee", unit: "₹", hint: "Full-file mode: ONE charge at KYC Submit covering every check, the credit report and dispatch. Never refunded; nothing else is charged on that file." },
  { key: "disbursal_charge", label: "Disbursal charge", unit: "₹", hint: "Step-by-step mode: taken when the dealer dispatches the battery on an approved plan." },
  { key: "access_months", label: "Access period", unit: "months", hint: "How long a dispatched file stays fully editable (record EMIs, reminders). Read-only afterwards." },
  { key: "overdue_days", label: "Overdue days (N)", unit: "days", hint: "Days past the due date before an EMI is marked overdue on digests and the EMI book." },
  { key: "low_balance_files", label: "Low-balance alert", unit: "files", hint: "Alert the dealer when the wallet covers fewer than this many files." },
  { key: "min_credit_score", label: "Minimum credit score", unit: "", hint: "Below it a file is never auto-approved; Admin can still decide by hand." },
  { key: "refund_days_after_dispatch", label: "Disbursal refund window", unit: "days", hint: "A dispatched file cancelled within this many days gets the disbursal charge back." },
  { key: "recharge_default", label: "Recharge amount", unit: "₹", hint: "What a dealer pays per recharge unless his own page sets another amount. Never below the price of one file." },
  { key: "report_rerun_days", label: "Re-run needs a reason within", unit: "days", hint: "A second credit report inside this window needs a typed reason." },
  // E-405 — Phase 2 / 3
  { key: "device_request_expiry_hours", label: "Device request expiry", unit: "hours", hint: "A switch-off / switch-on request not actioned by the Sales Head within this time expires." },
  { key: "notice_helpline", label: "Customer notice helpline", unit: "text", hint: "Printed in the SMS / WhatsApp notice the customer gets before a switch-off." },
  { key: "renewal_charge", label: "Access renewal charge", unit: "₹", hint: "Taken from the wallet when a dealer renews a file after its access period. 0 = renewal is free." },
  { key: "gst_pct", label: "GST included in prices", unit: "%", hint: "Every price includes it. Shown on payment receipts and the monthly statement." },
  { key: "low_charge_pct", label: "Low-charge line below", unit: "% SOC", hint: "Battery charge below which the optional “please charge” reminder is offered." },
];

export default function OtherFinanceSettingsForm() {
  const [p, setP] = useState<Prices | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const r = await api<{ prices: Prices }>("/api/admin/other-finance/settings");
    if (!r.ok) return toast.error(r.message);
    setP(r.data.prices);
    setDraft(flatten(r.data.prices));
  }, []);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  if (!p) return <Skeleton rows={6} />;

  const num = (k: string) => Number(draft[k] ?? 0) || 0;
  const checksTotal = CHECKS.reduce((a, c) => a + num(`vp_${c.key}`), 0);
  const stepTotal = checksTotal + num("processing_charge") + num("disbursal_charge");
  const mode = (draft.default_charge_mode as Prices["default_charge_mode"]) || p.default_charge_mode;
  const perFile = mode === "full_file" ? num("full_file_charge") : stepTotal;
  const base = flatten(p);
  const dirty = Object.keys(base).some((k) => base[k] !== (draft[k] ?? ""));

  const save = async () => {
    setSaving(true);
    const body: Record<string, unknown> = {};
    for (const f of FIELDS) if (draft[f.key] !== "" && draft[f.key] != null) body[f.key] = f.unit === "text" ? draft[f.key] : Number(draft[f.key]);
    body.verification_prices = Object.fromEntries(CHECKS.map((c) => [c.key, num(`vp_${c.key}`)]));
    body.default_charge_mode = mode;
    const r = await api<{ prices: Prices }>("/api/admin/other-finance/settings", { method: "PUT", body: JSON.stringify(body) });
    setSaving(false);
    if (!r.ok) return toast.error(r.message);
    toast.success("Settings saved");
    setP(r.data.prices);
    setDraft(flatten(r.data.prices));
  };

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-[#0047AB]/20 bg-[#0047AB]/5 px-4 py-3 text-sm text-gray-800">
        Step by step, one complete file costs <strong>{inr(stepTotal)}</strong> (checks {inr(checksTotal)} + credit report {inr(num("processing_charge"))} + dispatch {inr(num("disbursal_charge"))}); the one-time full-file fee is <strong>{inr(num("full_file_charge"))}</strong>. The Sales Head sets the plan, checks and amounts on each dealer’s page; where nothing is set, <strong>{mode === "full_file" ? "full-file" : "step by step"}</strong> applies — a file costs <strong>{inr(perFile)}</strong> and a ₹1,000 wallet covers{" "}
        <strong>{perFile > 0 ? Math.floor(1000 / perFile) : "∞"}</strong> files. Low-balance alert below <strong>{num("low_balance_files")}</strong> files ({inr(num("low_balance_files") * perFile)}).
      </div>

      <div className="rounded-[20px] border border-gray-100 bg-white shadow-sm divide-y divide-gray-50">
        <div className="grid gap-3 px-5 py-4 sm:grid-cols-[1fr_180px] sm:items-center">
          <div>
            <p className="text-sm font-semibold text-gray-900">Default payment plan</p>
            <p className="text-xs text-gray-500">For dealers with no plan set on their own page. Step by step = each check is charged once when it succeeds; full-file = one fee at Submit.</p>
          </div>
          <select value={mode} onChange={(e) => setDraft({ ...draft, default_charge_mode: e.target.value })} className={inputCls}>
            <option value="step">Step by step</option>
            <option value="full_file">One-time full-file fee</option>
          </select>
        </div>
        {CHECKS.map((c) => (
          <div key={c.key} className="grid gap-3 px-5 py-4 sm:grid-cols-[1fr_180px] sm:items-center">
            <div>
              <p className="text-sm font-semibold text-gray-900">{c.label} check</p>
              <p className="text-xs text-gray-500">Step-by-step mode: charged once per file when this check first succeeds. A failed check is free and never charged twice.</p>
            </div>
            <div className="relative">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">₹</span>
              <input type="number" min={0} value={draft[`vp_${c.key}`] ?? ""} onChange={(e) => setDraft({ ...draft, [`vp_${c.key}`]: e.target.value })} className={`${inputCls} pl-7`} />
            </div>
          </div>
        ))}
        {FIELDS.map((f) => (
          <div key={f.key} className="grid gap-3 px-5 py-4 sm:grid-cols-[1fr_180px] sm:items-center">
            <div>
              <p className="text-sm font-semibold text-gray-900">{f.label}</p>
              <p className="text-xs text-gray-500">{f.hint}</p>
            </div>
            <div className="relative">
              {f.unit === "₹" && <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">₹</span>}
              <input
                type={f.unit === "text" ? "text" : "number"}
                min={0}
                value={draft[f.key] ?? ""}
                onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                className={`${inputCls} ${f.unit === "₹" ? "pl-7" : ""} ${f.unit && f.unit !== "₹" && f.unit !== "text" ? "pr-16" : ""}`}
              />
              {f.unit && f.unit !== "₹" && f.unit !== "text" && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-gray-400">{f.unit}</span>}
            </div>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-end gap-3">
        {dirty && <button onClick={() => setDraft(flatten(p))} className="text-sm font-bold text-gray-500 hover:text-gray-700">Discard</button>}
        <Btn busy={saving} disabled={!dirty} onClick={save}>Save settings</Btn>
      </div>
    </div>
  );
}
