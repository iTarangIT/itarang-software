"use client";

import { Check } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { inr } from "@/lib/trontek/incentiveRules";
import { RESULT_LABEL, type ReportRow, type ReportTarget, type Result } from "@/lib/trontek/targetReportRules";
import VoucherText from "../../incentives/VoucherText";
import Modal, { INPUT, PRIMARY, SECONDARY, teamApi } from "../../Modal";

const TONE: Record<Result, string> = {
  achieved: "bg-emerald-50 text-emerald-700",
  partly: "bg-amber-50 text-amber-800",
  not_yet: "bg-slate-100 text-slate-600",
};

const num = (t: ReportTarget, n: number) =>
  t.money ? inr(n) : `${n.toLocaleString("en-IN", { maximumFractionDigits: 1 })}${t.unit ? ` ${t.unit}` : ""}`;

export default function ReportTable({ rows, month, monthName, canAssign }: { rows: ReportRow[]; month: string; monthName: string; canAssign: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState<ReportRow | null>(null);
  return (
    <>
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="min-w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-500">
            <tr>
              <th className="px-4 py-3">Sales executive</th>
              <th className="px-4 py-3">Achieved against target</th>
              <th className="px-4 py-3">Result</th>
              <th className="px-4 py-3">Incentive</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => (
              <tr key={r.executiveId} className="align-top">
                <td className="px-4 py-3">
                  <p className="font-semibold text-slate-900">{r.name}</p>
                  <p className="text-xs text-slate-500">{r.managerName}</p>
                </td>
                <td className="px-4 py-3">
                  <ul className="space-y-1">
                    {r.targets.map((t, i) => (
                      <li key={i} className="flex items-baseline justify-between gap-6">
                        <span className="text-slate-700">{t.label}</span>
                        <span className={`whitespace-nowrap tabular-nums ${t.met ? "font-semibold text-emerald-700" : "text-slate-600"}`}>
                          {t.met && <Check className="mr-1 inline h-3.5 w-3.5" aria-label="Achieved" />}
                          {t.actual == null ? "not measured" : num(t, t.actual)} of {num(t, t.target)}{t.perDay ? " a day" : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                </td>
                <td className="whitespace-nowrap px-4 py-3">
                  <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${TONE[r.result]}`}>{RESULT_LABEL[r.result]}</span>
                  <p className="mt-1.5 text-xs text-slate-500">{r.met} of {r.total} targets</p>
                </td>
                <td className="px-4 py-3">
                  {r.reward ? (
                    <div className="space-y-1">
                      <p className="font-semibold tabular-nums text-slate-900">{inr(r.reward.amount)}</p>
                      <VoucherText voucher={r.reward.voucherCode} hidden={r.reward.voucherHidden} />
                      {r.reward.voucherLink && <div><VoucherText voucher={r.reward.voucherLink} /></div>}
                      {r.reward.details && <p className="max-w-xs text-slate-600">{r.reward.details}</p>}
                      {!r.reward.voucherHidden && !r.reward.voucherCode && !r.reward.voucherLink && (
                        <p className="text-xs text-amber-700">No voucher added yet</p>
                      )}
                      {r.reward.by && <p className="text-xs text-slate-500">Given by {r.reward.by}</p>}
                    </div>
                  ) : (
                    !canAssign && <span className="text-slate-500">Not given</span>
                  )}
                  {canAssign && (r.reward || r.met > 0) && (
                    <button type="button" className="mt-1 text-xs font-semibold text-[#0047AB] hover:underline" onClick={() => setEditing(r)}>
                      {r.reward ? "Change incentive" : "Give incentive"}
                    </button>
                  )}
                  {canAssign && !r.reward && r.met === 0 && <span className="text-xs text-slate-500">Opens once a target is achieved</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && (
        <RewardDialog
          row={editing}
          month={month}
          monthName={monthName}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            toast.success(`Incentive saved. ${editing.name} can see it on their login.`);
            router.refresh();
          }}
        />
      )}
    </>
  );
}

function RewardDialog({ row, month, monthName, onClose, onSaved }: { row: ReportRow; month: string; monthName: string; onClose: () => void; onSaved: () => void }) {
  const [amount, setAmount] = useState(row.reward ? String(row.reward.amount) : "");
  const [busy, setBusy] = useState(false);
  const label = "mt-4 block text-sm font-semibold text-slate-700";
  return (
    <Modal title={`Incentive for ${row.name}`} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const f = Object.fromEntries(new FormData(e.currentTarget));
          setBusy(true);
          try {
            await teamApi("target-report", "POST", { ...f, amount, executiveId: row.executiveId, month });
            onSaved();
          } catch (err) {
            toast.error((err as Error).message);
            setBusy(false);
          }
        }}
      >
        <p className="text-sm text-slate-600">{monthName}: {row.met} of {row.total} targets achieved.</p>
        <label className={label}>
          Amount (₹)
          <input value={amount} onChange={(e) => setAmount(e.target.value)} required inputMode="decimal" className={INPUT} />
        </label>
        <div className="mt-2 flex gap-2">
          {[200, 500, 1000].map((n) => (
            <button key={n} type="button" onClick={() => setAmount(String(n))} className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              {inr(n)}
            </button>
          ))}
        </div>
        <label className={label}>
          Amazon voucher code (optional)
          <input name="voucherCode" maxLength={200} defaultValue={row.reward?.voucherCode ?? ""} autoComplete="off" className={INPUT} />
        </label>
        <label className={label}>
          Voucher or redeem link (optional)
          <input name="voucherLink" type="url" maxLength={500} placeholder="https://" defaultValue={row.reward?.voucherLink ?? ""} autoComplete="off" className={INPUT} />
        </label>
        <label className={label}>
          Other reward details (optional)
          <textarea name="details" rows={2} maxLength={500} defaultValue={row.reward?.details ?? ""} className={INPUT} />
        </label>
        <p className="mt-2 text-xs text-slate-500">
          {row.name} sees all of this. Their sales manager sees the amount, but not the code, link or details.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className={SECONDARY} onClick={onClose}>Cancel</button>
          <button className={PRIMARY} disabled={busy}>{busy ? "Saving…" : "Save incentive"}</button>
        </div>
      </form>
    </Modal>
  );
}
