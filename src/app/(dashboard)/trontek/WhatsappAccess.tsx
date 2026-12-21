"use client";

// E-411 — one salesperson's WhatsApp access: on for `active`, or off.
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";

export default function WhatsappAccess({ id, mobile, active }: { id: string; mobile: string | null; active: string | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const save = async (body: { whatsapp: boolean; mobile?: string }) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/trontek/members/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.error?.message ?? "Could not save. Please try again.");
      toast.success(body.whatsapp ? "WhatsApp access is on" : "WhatsApp access is off");
      setOpen(false);
      router.refresh();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (open) {
    const submit = (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      void save({ whatsapp: true, mobile: String(new FormData(e.currentTarget).get("mobile") ?? "") });
    };
    return (
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
        <input
          name="mobile" required inputMode="numeric" defaultValue={mobile ?? ""} aria-label="WhatsApp mobile number"
          className="w-32 rounded border border-slate-300 bg-white px-2 py-1 text-sm text-slate-900"
        />
        <button type="submit" disabled={busy} className="text-sm font-medium text-[#0047AB] disabled:opacity-60">{busy ? "Saving…" : "Allow"}</button>
        <button type="button" disabled={busy} onClick={() => setOpen(false)} className="text-sm text-slate-500">Cancel</button>
      </form>
    );
  }
  return (
    <div>
      <div className={active ? "text-emerald-700" : "text-slate-500"}>{active ? "On" : "Off"}</div>
      <button
        type="button" disabled={busy}
        onClick={() => (active ? void save({ whatsapp: false }) : setOpen(true))}
        className="text-xs font-medium text-[#0047AB] disabled:opacity-60"
      >
        {active ? "Turn off" : "Turn on"}
      </button>
    </div>
  );
}
