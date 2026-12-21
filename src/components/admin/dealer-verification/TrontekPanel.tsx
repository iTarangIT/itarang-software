"use client";

// E-410 — who brought this Trontek dealer. Takes the place of the iTarang
// salesperson and lead sections. Management and iTarang staff can correct it.
import { useEffect, useState } from "react";
import { toast } from "sonner";

export type TrontekInfo = {
  executiveId: string | null;
  executiveName: string | null;
  enteredCode: string | null;
  managerName: string | null;
};

type Executive = { id: string; name: string; code: string | null };

export default function TrontekPanel({ dealerId, info, onChanged }: { dealerId: string; info: TrontekInfo; onChanged: () => void }) {
  // Null = this login may not correct it (the API answers 404).
  const [executives, setExecutives] = useState<Executive[] | null>(null);
  const [open, setOpen] = useState(false);
  const [executiveId, setExecutiveId] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const url = `/api/trontek/applications/${dealerId}`;

  useEffect(() => {
    let live = true;
    fetch(url, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => live && j?.success && setExecutives(j.data.executives))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [url]);

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ executiveId, reason }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.error?.message || json?.message || "Could not save the change");
      toast.success("Sales executive saved");
      setOpen(false);
      setReason("");
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the change");
    } finally {
      setSaving(false);
    }
  };

  const rows = [
    ["Sales executive", info.executiveName ?? "Not known"],
    ["Sales manager", info.managerName ?? "—"],
    ["Code entered", info.enteredCode ?? "None"],
  ];

  return (
    <section className="rounded-[28px] border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-lg font-semibold text-slate-900">Trontek sales team</h3>
        {executives && !open && (
          <button
            type="button"
            onClick={() => {
              setExecutiveId(info.executiveId ?? "");
              setOpen(true);
            }}
            className="rounded-2xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            {info.executiveId ? "Correct" : "Set executive"}
          </button>
        )}
      </div>
      <dl className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-slate-500">{label}</dt>
            <dd className="mt-1 text-sm font-medium text-slate-900">{value}</dd>
          </div>
        ))}
      </dl>
      {!info.executiveId && (
        <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          The sales executive is not known. {executives ? "Set one" : "Trontek management must set one"} before approving.
        </p>
      )}
      {open && executives && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="text-sm text-slate-700">
            Sales executive
            <select
              value={executiveId}
              onChange={(e) => setExecutiveId(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5"
            >
              <option value="">Select</option>
              {executives.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.code ? `${e.name} (${e.code})` : e.name}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm text-slate-700">
            Reason
            <input
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5"
            />
          </label>
          <div className="flex gap-2 sm:col-span-2">
            <button
              type="button"
              onClick={save}
              disabled={saving || !executiveId || reason.trim().length < 5}
              className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              {saving ? "Saving…" : "Save"}
            </button>
            <button type="button" onClick={() => setOpen(false)} className="rounded-xl px-4 py-2 text-sm font-semibold text-slate-600">
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
