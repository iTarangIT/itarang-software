"use client";

// Trontek incentives: per-executive totals and their ledger. A voucher sent is
// recorded by iTarang or Trontek management (canRelease); an adjustment by iTarang only (canAct).
import { useRouter } from "next/navigation";
import { Fragment, useState } from "react";
import { toast } from "sonner";

import { inr, type Totals } from "@/lib/trontek/incentiveRules";
import type { IncentiveGroup, LedgerLine } from "@/lib/trontek/incentives";
import Modal, { INPUT, PRIMARY, SECONDARY, teamApi } from "../Modal";
import VoucherText from "./VoucherText";

type Summary = { slabsReady: boolean; groups: IncentiveGroup[]; total: Totals };
type Exec = IncentiveGroup["executives"][number];

const COLS: Array<[keyof Totals, string]> = [
  ["earned", "Earned"],
  ["adjustments", "Adjustments"],
  ["released", "Released"],
  ["pending", "Pending"],
];
const KIND_LABEL: Record<string, string> = { earned: "Earned", released: "Voucher sent", adjustment: "Adjustment" };
const LINK = "text-xs font-semibold text-[#0047AB] hover:underline disabled:opacity-50";

function Money({ t, k, strong }: { t: Totals; k: keyof Totals; strong?: boolean }) {
  return (
    <td className={`px-4 py-3 text-right tabular-nums ${strong ? "font-semibold text-slate-900" : "text-slate-700"} ${k === "pending" && t.pending > 0 ? "text-amber-700" : ""}`}>
      {inr(t[k])}
    </td>
  );
}

export default function IncentiveBoard({ summary, canAct, canRelease }: { summary: Summary; canAct: boolean; canRelease: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState<string | null>(null);
  const [lines, setLines] = useState<Record<string, LedgerLine[] | "loading">>({});
  const [dialog, setDialog] = useState<{ kind: "release" | "adjust"; exec: Exec } | null>(null);

  const load = async (id: string) => {
    setLines((l) => ({ ...l, [id]: "loading" }));
    try {
      const res = await fetch(`/api/trontek/incentives?executiveId=${id}`);
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.error?.message ?? "Could not load the ledger.");
      setLines((l) => ({ ...l, [id]: json.data }));
    } catch (err) {
      toast.error((err as Error).message);
      setLines((l) => {
        const next = { ...l };
        delete next[id];
        return next;
      });
    }
  };
  const toggle = (id: string) => {
    if (open === id) return setOpen(null);
    setOpen(id);
    void load(id);
  };
  const saved = (exec: Exec, message: string) => {
    setDialog(null);
    toast.success(message);
    router.refresh();
    if (open === exec.id) void load(exec.id);
  };

  const executives = summary.groups.reduce((n, g) => n + g.executives.length, 0);

  return (
    <>
      {!summary.slabsReady && (
        <p className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <strong>Slabs pending.</strong> No incentive amounts have been entered yet (see Slabs below), so nothing is earned yet. Once
          the slabs are entered, earlier dealers and files are counted at the slab in force on their day.
        </p>
      )}

      <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {COLS.map(([k, label]) => (
          <div key={k} className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-semibold text-slate-500">{label}</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
              {k === "earned" && !summary.slabsReady ? "Slabs pending" : inr(summary.total[k])}
            </div>
          </div>
        ))}
      </div>

      {executives === 0 ? (
        <p className="mt-6 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">No sales executive in your team yet.</p>
      ) : (
        <div className="mt-5 overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Sales executive</th>
                {COLS.map(([k, label]) => (
                  <th key={k} className="px-4 py-3 text-right">{label}</th>
                ))}
                <th className="px-4 py-3"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            {summary.groups.map((g) => (
              <tbody key={g.managerId ?? "none"} className="divide-y divide-slate-100 border-t border-slate-200">
                <tr className="bg-slate-50/60">
                  <td className="px-4 py-3 font-semibold text-slate-900">{g.managerName} · team total</td>
                  {COLS.map(([k]) => <Money key={k} t={g.total} k={k} strong />)}
                  <td />
                </tr>
                {g.executives.map((e) => (
                  <Fragment key={e.id}>
                    <tr>
                      <td className="px-4 py-3 pl-8 text-slate-700">{e.name}</td>
                      {COLS.map(([k]) => <Money key={k} t={e} k={k} />)}
                      <td className="whitespace-nowrap px-4 py-3 text-right">
                        <div className="flex justify-end gap-3">
                          <button type="button" className={LINK} onClick={() => toggle(e.id)} aria-expanded={open === e.id}>
                            {open === e.id ? "Hide" : "Details"}
                          </button>
                          {canRelease && (
                            <button type="button" className={LINK} disabled={e.pending <= 0} onClick={() => setDialog({ kind: "release", exec: e })}>
                              Voucher sent
                            </button>
                          )}
                          {canAct && (
                            <button type="button" className={LINK} onClick={() => setDialog({ kind: "adjust", exec: e })}>Adjust</button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {open === e.id && (
                      <tr>
                        <td colSpan={COLS.length + 2} className="bg-slate-50 px-8 py-4">
                          <Ledger lines={lines[e.id]} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}

      {dialog?.kind === "release" && (
        <ReleaseDialog exec={dialog.exec} onClose={() => setDialog(null)} onSaved={(m) => saved(dialog.exec, m)} />
      )}
      {dialog?.kind === "adjust" && (
        <AdjustDialog exec={dialog.exec} onClose={() => setDialog(null)} onSaved={(m) => saved(dialog.exec, m)} />
      )}
    </>
  );
}

function Ledger({ lines }: { lines: LedgerLine[] | "loading" | undefined }) {
  if (!lines || lines === "loading") return <p className="text-sm text-slate-500">Loading…</p>;
  if (!lines.length) return <p className="text-sm text-slate-500">Nothing yet.</p>;
  return (
    <table className="w-full text-xs">
      <thead className="text-left text-slate-500">
        <tr>
          <th className="py-1 pr-4 font-semibold">Date</th>
          <th className="py-1 pr-4 font-semibold">Type</th>
          <th className="py-1 pr-4 font-semibold">Details</th>
          <th className="py-1 pr-4 text-right font-semibold">Amount</th>
          <th className="py-1 font-semibold">By</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-200">
        {lines.map((l) => (
          <tr key={l.id}>
            <td className="whitespace-nowrap py-1.5 pr-4 text-slate-600">
              {new Date(l.at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })}
            </td>
            <td className="py-1.5 pr-4 text-slate-700">{KIND_LABEL[l.kind] ?? l.kind}</td>
            <td className="py-1.5 pr-4 text-slate-700">
              {[l.record, l.what].filter(Boolean).join(" · ")}
              {(l.voucherReference || l.voucherHidden) && (
                <div className="mt-0.5">
                  <VoucherText voucher={l.voucherReference} hidden={l.voucherHidden} />
                </div>
              )}
            </td>
            <td className={`py-1.5 pr-4 text-right tabular-nums ${l.kind === "released" || l.amount < 0 ? "text-rose-700" : "text-emerald-700"}`}>
              {l.kind === "released" ? `−${inr(l.amount)}` : l.amount < 0 ? `−${inr(-l.amount)}` : `+${inr(l.amount)}`}
            </td>
            <td className="py-1.5 text-slate-600">{l.by ?? (l.kind === "earned" ? "Automatic" : "—")}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function useSubmit(onSaved: (m: string) => void) {
  const [busy, setBusy] = useState(false);
  const submit = async (body: unknown, message: string) => {
    setBusy(true);
    try {
      await teamApi("incentives", "POST", body);
      onSaved(message);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, submit };
}

function ReleaseDialog({ exec, onClose, onSaved }: { exec: Exec; onClose: () => void; onSaved: (m: string) => void }) {
  const { busy, submit } = useSubmit(onSaved);
  return (
    <Modal title={`Voucher sent to ${exec.name}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
          void submit({ action: "release", executiveId: exec.id, amount: f.amount, voucher: f.voucher, note: f.note }, "Voucher recorded. The executive can see it on their login.");
        }}
      >
        <p className="text-sm text-slate-600">Pending for {exec.name}: <strong>{inr(exec.pending)}</strong></p>
        <label className="mt-4 block text-sm font-semibold text-slate-700">
          Voucher amount (₹)
          <input name="amount" required inputMode="decimal" defaultValue={exec.pending} className={INPUT} />
        </label>
        <label className="mt-3 block text-sm font-semibold text-slate-700">
          Coupon code or link (optional)
          <input name="voucher" maxLength={500} placeholder="e.g. AQ7X-RT6Y2B-K9PL or https://…" className={INPUT} autoComplete="off" />
          <span className="mt-1 block text-xs font-normal text-slate-500">
            {exec.name} sees it on their own login. Trontek sales managers see only that it was sent.
          </span>
        </label>
        <label className="mt-3 block text-sm font-semibold text-slate-700">
          Note (optional)
          <input name="note" maxLength={500} className={INPUT} />
        </label>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className={SECONDARY} onClick={onClose}>Cancel</button>
          <button className={PRIMARY} disabled={busy}>{busy ? "Saving…" : "Record voucher"}</button>
        </div>
      </form>
    </Modal>
  );
}

function AdjustDialog({ exec, onClose, onSaved }: { exec: Exec; onClose: () => void; onSaved: (m: string) => void }) {
  const { busy, submit } = useSubmit(onSaved);
  return (
    <Modal title={`Adjust ${exec.name}'s incentive`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
          void submit({ action: "adjust", executiveId: exec.id, amount: f.amount, reason: f.reason }, "Adjustment recorded.");
        }}
      >
        <label className="block text-sm font-semibold text-slate-700">
          Amount (₹)
          <input name="amount" required inputMode="decimal" placeholder="500 to add, -500 to take back" className={INPUT} />
        </label>
        <label className="mt-3 block text-sm font-semibold text-slate-700">
          Reason
          <textarea name="reason" required minLength={5} maxLength={500} rows={3} placeholder="e.g. File cancelled after disbursement" className={INPUT} />
        </label>
        <p className="mt-2 text-xs text-slate-500">Adjustments are never edited or deleted. To undo one, add the opposite amount.</p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className={SECONDARY} onClick={onClose}>Cancel</button>
          <button className={PRIMARY} disabled={busy}>{busy ? "Saving…" : "Record adjustment"}</button>
        </div>
      </form>
    </Modal>
  );
}
