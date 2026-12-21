"use client";

// E-411 — one salesperson's WhatsApp access, on or off, for the mobile on their record.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { teamApi } from "./Modal";

export default function WhatsappAccess({ id, name, mobile, active }: { id: string; name: string; mobile: string | null; active: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const change = async () => {
    if (!active && !mobile) {
      toast.error("Add their mobile number first, with Edit.");
      return;
    }
    setBusy(true);
    try {
      await teamApi(`members/${id}`, "PATCH", active ? { whatsapp: false } : { whatsapp: true, mobile });
      toast.success(active ? "WhatsApp access is off" : "WhatsApp access is on");
      router.refresh();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={active}
      aria-label={`WhatsApp access for ${name}`}
      disabled={busy}
      onClick={() => void change()}
      className="inline-flex items-center gap-2 text-sm disabled:opacity-60"
    >
      <span className={`flex h-6 w-11 items-center rounded-full p-0.5 transition-colors ${active ? "bg-emerald-600" : "bg-slate-300"}`}>
        <span className={`h-5 w-5 rounded-full bg-white shadow transition-transform ${active ? "translate-x-5" : ""}`} />
      </span>
      <span className={active ? "font-medium text-emerald-700" : "text-slate-500"}>{active ? "On" : "Off"}</span>
    </button>
  );
}
