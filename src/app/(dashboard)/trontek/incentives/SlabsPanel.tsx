"use client";

// Trontek incentive slabs: everyone in scope sees the rates; iTarang adds, ends or deletes them.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { confirmDialog } from "@/components/ui/confirm-dialog";
import { countLabel, EVENT_LABEL, INCENTIVE_EVENTS, inr, type IncentiveEvent } from "@/lib/trontek/incentiveRules";
import type { Slab } from "@/lib/trontek/incentives";
import Modal, { INPUT, PRIMARY, SECONDARY, teamApi } from "../Modal";

const LINK = "text-xs font-semibold text-[#0047AB] hover:underline disabled:opacity-50";
const DANGER = "text-xs font-semibold text-rose-700 hover:underline disabled:opacity-50";

/** Today as an IST calendar day. */
const istToday = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const nice = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

function status(s: Slab, today: string): { label: string; tone: string } {
  if (s.from > today) return { label: "Starts later", tone: "bg-sky-100 text-sky-800" };
  if (s.to && s.to < today) return { label: "Ended", tone: "bg-slate-100 text-slate-600" };
  return { label: "In force", tone: "bg-emerald-100 text-emerald-800" };
}

export default function SlabsPanel({ slabs, canAct }: { slabs: Slab[]; canAct: boolean }) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [ending, setEnding] = useState<Slab | null>(null);
  const [busy, setBusy] = useState(false);
  const today = istToday();

  const remove = async (s: Slab) => {
    const ok = await confirmDialog({
      title: "Delete this slab?",
      message: `${EVENT_LABEL[s.event as IncentiveEvent] ?? s.event}, ${countLabel(s.minCount, s.maxCount)}, ${inr(s.amount)}. Nothing was earned at it.`,
      confirmText: "Delete",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await teamApi("incentives/slabs", "DELETE", { id: s.id });
      toast.success("Slab deleted.");
      router.refresh();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mt-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Slabs</h2>
          <p className="mt-1 text-sm text-slate-500">
            The amount per event, by the executive&apos;s count in the month (1st, 2nd, …) and the dates it is in force.
            {canAct ? " To change a rate, end the old slab and add a new one from the next day." : ""}
          </p>
        </div>
        {canAct && (
          <button type="button" className={PRIMARY} onClick={() => setAdding(true)}>Add slab</button>
        )}
      </div>

      {slabs.length === 0 ? (
        <p className="mt-4 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
          No slabs yet.{canAct ? " Add the rates Trontek sent to start counting incentives." : " iTarang will add them once the rates are agreed."}
        </p>
      ) : (
        <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">What earns</th>
                <th className="px-4 py-3">Count in the month</th>
                <th className="px-4 py-3 text-right">Amount</th>
                <th className="px-4 py-3">In force</th>
                <th className="px-4 py-3 text-right">Earned at it</th>
                <th className="px-4 py-3"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {slabs.map((s) => {
                const st = status(s, today);
                return (
                  <tr key={s.id}>
                    <td className="px-4 py-3 font-medium text-slate-900">{EVENT_LABEL[s.event as IncentiveEvent] ?? s.event}</td>
                    <td className="px-4 py-3 text-slate-700">{countLabel(s.minCount, s.maxCount)}</td>
                    <td className="px-4 py-3 text-right font-semibold tabular-nums text-slate-900">{inr(s.amount)}</td>
                    <td className="px-4 py-3 text-slate-700">
                      <span className={`mr-2 rounded-full px-2 py-0.5 text-xs font-semibold ${st.tone}`}>{st.label}</span>
                      {nice(s.from)} – {s.to ? nice(s.to) : "no end date"}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-slate-700">{s.used}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      {canAct && (
                        <div className="flex justify-end gap-3">
                          {(!s.to || s.to >= today) && (
                            <button type="button" className={LINK} disabled={busy} onClick={() => setEnding(s)}>End</button>
                          )}
                          {s.used === 0 && (
                            <button type="button" className={DANGER} disabled={busy} onClick={() => void remove(s)}>Delete</button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {adding && <AddSlab today={today} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); router.refresh(); }} />}
      {ending && <EndSlab slab={ending} today={today} onClose={() => setEnding(null)} onSaved={() => { setEnding(null); router.refresh(); }} />}
    </section>
  );
}

function AddSlab({ today, onClose, onSaved }: { today: string; onClose: () => void; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [from, setFrom] = useState(today);
  return (
    <Modal title="Add slab" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
          setBusy(true);
          try {
            const r = await teamApi<{ earned: number }>("incentives/slabs", "POST", {
              event: f.event, minCount: f.minCount, maxCount: f.maxCount, amount: f.amount, from: f.from, to: f.to,
            });
            toast.success(r.earned ? `Slab added. ${r.earned} earlier event(s) earned at it.` : "Slab added.");
            onSaved();
          } catch (err) {
            toast.error((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="block text-sm font-semibold text-slate-700">
          What earns it
          <select name="event" required defaultValue="" className={INPUT}>
            <option value="" disabled>Pick one</option>
            {INCENTIVE_EVENTS.map((ev) => <option key={ev} value={ev}>{EVENT_LABEL[ev]}</option>)}
          </select>
        </label>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <label className="block text-sm font-semibold text-slate-700">
            From count
            <input name="minCount" required type="number" min={1} step={1} defaultValue={1} className={INPUT} />
          </label>
          <label className="block text-sm font-semibold text-slate-700">
            To count
            <input name="maxCount" type="number" min={1} step={1} placeholder="No limit" className={INPUT} />
          </label>
        </div>
        <p className="mt-1 text-xs text-slate-500">
          Counts are per executive per month. Example: 1 to 5 at ₹300, then 6 with no limit at ₹500.
        </p>
        <label className="mt-3 block text-sm font-semibold text-slate-700">
          Amount per event (₹)
          <input name="amount" required inputMode="decimal" className={INPUT} />
        </label>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <label className="block text-sm font-semibold text-slate-700">
            Starts on
            <input name="from" required type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={INPUT} />
          </label>
          <label className="block text-sm font-semibold text-slate-700">
            Ends on
            <input name="to" type="date" min={from} className={INPUT} />
          </label>
        </div>
        {from && from < today && (
          <p className="mt-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
            This starts in the past. Dealers and files since {nice(from)} will earn at this rate as soon as you save.
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className={SECONDARY} onClick={onClose}>Cancel</button>
          <button className={PRIMARY} disabled={busy}>{busy ? "Saving…" : "Add slab"}</button>
        </div>
      </form>
    </Modal>
  );
}

function EndSlab({ slab, today, onClose, onSaved }: { slab: Slab; today: string; onClose: () => void; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const min = slab.from > today ? slab.from : today;
  return (
    <Modal title="End this slab" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const endOn = String(new FormData(e.currentTarget).get("endOn") ?? "");
          setBusy(true);
          try {
            await teamApi("incentives/slabs", "PATCH", { id: slab.id, endOn });
            toast.success("Slab ended.");
            onSaved();
          } catch (err) {
            toast.error((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <p className="text-sm text-slate-600">
          {EVENT_LABEL[slab.event as IncentiveEvent] ?? slab.event}, {countLabel(slab.minCount, slab.maxCount)}, {inr(slab.amount)}.
        </p>
        <label className="mt-4 block text-sm font-semibold text-slate-700">
          Last day of this rate
          <input name="endOn" required type="date" min={min} max={slab.to ?? undefined} defaultValue={min} className={INPUT} />
        </label>
        <p className="mt-2 text-xs text-slate-500">Amounts already earned at this rate stay. Use an adjustment to correct one.</p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className={SECONDARY} onClick={onClose}>Cancel</button>
          <button className={PRIMARY} disabled={busy}>{busy ? "Saving…" : "End slab"}</button>
        </div>
      </form>
    </Modal>
  );
}
