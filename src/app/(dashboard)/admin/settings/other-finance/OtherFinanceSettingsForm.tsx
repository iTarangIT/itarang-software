"use client";

// E-404 — Settings › Other Finance (/api/admin/other-finance/settings).

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { api, Btn, inputCls, inr, Skeleton } from "@/components/other-finance/admin-ui";

type Prices = {
  processing_charge: number; disbursal_charge: number; access_months: number; overdue_days: number; low_balance_files: number;
  min_credit_score: number; refund_days_after_dispatch: number; recharge_min: number; report_rerun_days: number;
};

const FIELDS: Array<{ key: keyof Prices; label: string; unit: string; hint: string }> = [
  { key: "processing_charge", label: "Processing charge", unit: "₹", hint: "Taken from the dealer wallet when the credit report comes back successfully. A failed pull is not charged." },
  { key: "disbursal_charge", label: "Disbursal charge", unit: "₹", hint: "Taken when the dealer dispatches the battery on an approved plan." },
  { key: "access_months", label: "Access period", unit: "months", hint: "How long a dispatched file stays fully editable (record EMIs, reminders). Read-only afterwards." },
  { key: "overdue_days", label: "Overdue days (N)", unit: "days", hint: "Days past the due date before an EMI is marked overdue on digests and the EMI book." },
  { key: "low_balance_files", label: "Low-balance alert", unit: "files", hint: "Alert the dealer when the wallet covers fewer than this many files." },
  { key: "min_credit_score", label: "Minimum credit score", unit: "", hint: "Below it a file is never auto-approved; Admin can still decide by hand." },
  { key: "refund_days_after_dispatch", label: "Disbursal refund window", unit: "days", hint: "A dispatched file cancelled within this many days gets the disbursal charge back." },
  { key: "recharge_min", label: "Minimum recharge", unit: "₹", hint: "Smallest online recharge a dealer can make." },
  { key: "report_rerun_days", label: "Re-run needs a reason within", unit: "days", hint: "A second credit report inside this window needs a typed reason." },
];

export default function OtherFinanceSettingsForm() {
  const [p, setP] = useState<Prices | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const r = await api<{ prices: Prices }>("/api/admin/other-finance/settings");
    if (!r.ok) return toast.error(r.message);
    setP(r.data.prices);
    setDraft(Object.fromEntries(Object.entries(r.data.prices).map(([k, v]) => [k, String(v)])));
  }, []);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  if (!p) return <Skeleton rows={6} />;

  const num = (k: keyof Prices) => Number(draft[k] ?? p[k]) || 0;
  const perFile = num("processing_charge") + num("disbursal_charge");
  const dirty = FIELDS.some((f) => String(p[f.key]) !== (draft[f.key] ?? ""));

  const save = async () => {
    setSaving(true);
    const body: Record<string, number> = {};
    for (const f of FIELDS) if (draft[f.key] !== "" && draft[f.key] != null) body[f.key] = Number(draft[f.key]);
    const r = await api<{ prices: Prices }>("/api/admin/other-finance/settings", { method: "PUT", body: JSON.stringify(body) });
    setSaving(false);
    if (!r.ok) return toast.error(r.message);
    toast.success("Settings saved");
    setP(r.data.prices);
    setDraft(Object.fromEntries(Object.entries(r.data.prices).map(([k, v]) => [k, String(v)])));
  };

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-[#0047AB]/20 bg-[#0047AB]/5 px-4 py-3 text-sm text-gray-800">
        A file costs the dealer <strong>{inr(perFile)}</strong> ({inr(num("processing_charge"))} + {inr(num("disbursal_charge"))}); a ₹1,000 wallet covers{" "}
        <strong>{perFile > 0 ? Math.floor(1000 / perFile) : "∞"}</strong> files. Low-balance alert below <strong>{num("low_balance_files")}</strong> files ({inr(num("low_balance_files") * perFile)}).
      </div>

      <div className="rounded-[20px] border border-gray-100 bg-white shadow-sm divide-y divide-gray-50">
        {FIELDS.map((f) => (
          <div key={f.key} className="grid gap-3 px-5 py-4 sm:grid-cols-[1fr_180px] sm:items-center">
            <div>
              <p className="text-sm font-semibold text-gray-900">{f.label}</p>
              <p className="text-xs text-gray-500">{f.hint}</p>
            </div>
            <div className="relative">
              {f.unit === "₹" && <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">₹</span>}
              <input
                type="number"
                min={0}
                value={draft[f.key] ?? ""}
                onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                className={`${inputCls} ${f.unit === "₹" ? "pl-7" : ""} ${f.unit && f.unit !== "₹" ? "pr-16" : ""}`}
              />
              {f.unit && f.unit !== "₹" && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-gray-400">{f.unit}</span>}
            </div>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-end gap-3">
        {dirty && <button onClick={() => setDraft(Object.fromEntries(Object.entries(p).map(([k, v]) => [k, String(v)])))} className="text-sm font-bold text-gray-500 hover:text-gray-700">Discard</button>}
        <Btn busy={saving} disabled={!dirty} onClick={save}>Save settings</Btn>
      </div>
    </div>
  );
}
