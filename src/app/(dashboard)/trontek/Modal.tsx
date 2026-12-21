"use client";

// The team page's pop-up. The browser's own <dialog>: Esc closes it and focus stays inside.
import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

export default function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && !el.open) el.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onClose={onClose}
      className="m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-2xl bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-900/50"
    >
      <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
        <h2 className="text-lg font-bold">{title}</h2>
        <button type="button" aria-label="Close" onClick={onClose} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100">
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="px-6 py-5">{children}</div>
    </dialog>
  );
}

export const PRIMARY =
  "rounded-xl bg-[#0047AB] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#003a8c] disabled:opacity-60";
export const SECONDARY =
  "rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60";
export const INPUT =
  "mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-[#0047AB] focus:ring-2 focus:ring-[#0047AB]/20";

/** One call to the team API; throws the server's own message. */
export async function teamApi<T = unknown>(path: string, method: string, body: unknown): Promise<T> {
  const res = await fetch(`/api/trontek/${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.success) throw new Error(json?.error?.message ?? "Could not save. Please try again.");
  return json.data as T;
}
