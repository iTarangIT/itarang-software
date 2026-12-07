"use client";

// Other Finance (E-404) — small presentational helpers shared by the Admin /
// Sales Head screens: money, dates, status chips, tiles, switches, skeletons.

import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";

export const inr = (v: number | string | null | undefined, opts: { compact?: boolean } = {}) => {
  const n = typeof v === "string" ? Number(v) : v ?? 0;
  if (!Number.isFinite(n)) return "₹0";
  return "₹" + Math.round(n).toLocaleString("en-IN", opts.compact ? { notation: "compact", maximumFractionDigits: 1 } : undefined);
};

export const dmy = (d: string | Date | null | undefined) => {
  if (!d) return "—";
  const x = new Date(d);
  if (Number.isNaN(x.getTime())) return "—";
  return x.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
};

export const dmyt = (d: string | Date | null | undefined) => {
  if (!d) return "—";
  const x = new Date(d);
  if (Number.isNaN(x.getTime())) return "—";
  return x.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
};

export const STATUS_LABEL: Record<string, string> = {
  checks_pending: "Checks pending",
  waiting_wallet: "Waiting for recharge",
  report_pending: "Credit report pending",
  needs_decision: "Needs decision",
  document_requested: "Document requested",
  approved: "Approved",
  rejected: "Rejected",
  active: "Active",
  closed: "Completed",
  cancelled: "Cancelled",
};

const STATUS_TONE: Record<string, string> = {
  checks_pending: "bg-gray-100 text-gray-700",
  waiting_wallet: "bg-amber-50 text-amber-700 ring-1 ring-amber-200",
  report_pending: "bg-blue-50 text-blue-700",
  needs_decision: "bg-violet-50 text-violet-700 ring-1 ring-violet-200",
  document_requested: "bg-orange-50 text-orange-700",
  approved: "bg-emerald-50 text-emerald-700",
  rejected: "bg-red-50 text-red-700",
  active: "bg-[#0047AB]/10 text-[#0047AB]",
  closed: "bg-emerald-100 text-emerald-800",
  cancelled: "bg-gray-100 text-gray-500",
};

export function StatusChip({ status, label }: { status: string; label?: string }) {
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-bold ${STATUS_TONE[status] ?? "bg-gray-100 text-gray-700"}`}>
      {label ?? STATUS_LABEL[status] ?? status}
    </span>
  );
}

export function CreditChip({ status, score }: { status: string | null | undefined; score: number | null | undefined }) {
  if (status === "done" || status === "success" || typeof score === "number") {
    const tone = (score ?? 0) >= 750 ? "bg-emerald-50 text-emerald-700" : (score ?? 0) >= 650 ? "bg-amber-50 text-amber-700" : score == null ? "bg-gray-100 text-gray-600" : "bg-red-50 text-red-700";
    return <span className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-bold ${tone}`}>{score == null ? "No score" : `Score ${score}`}</span>;
  }
  const map: Record<string, [string, string]> = {
    pending: ["Pending", "bg-blue-50 text-blue-700"],
    running: ["Running…", "bg-blue-50 text-blue-700"],
    failed: ["Failed", "bg-red-50 text-red-700"],
    not_run: ["Not run", "bg-gray-100 text-gray-600"],
  };
  const [l, t] = map[status ?? "not_run"] ?? ["Not run", "bg-gray-100 text-gray-600"];
  return <span className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-bold ${t}`}>{l}</span>;
}

export function WalletChip({ balance, low }: { balance: number; low?: boolean }) {
  const isLow = low ?? balance < 100;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${isLow ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200" : "bg-emerald-50 text-emerald-700"}`}>
      {inr(balance)}
    </span>
  );
}

export function Tile({ label, value, tone = "blue", hint }: { label: string; value: ReactNode; tone?: "blue" | "amber" | "green" | "red" | "violet" | "gray"; hint?: string }) {
  const t: Record<string, string> = {
    blue: "text-[#0047AB]",
    amber: "text-amber-600",
    green: "text-emerald-600",
    red: "text-red-600",
    violet: "text-violet-600",
    gray: "text-gray-700",
  };
  return (
    <div className="rounded-xl border border-gray-100 bg-white px-4 py-3 shadow-sm">
      <p className={`text-2xl font-black leading-tight ${t[tone]}`}>{value}</p>
      <p className="mt-0.5 text-[11px] font-semibold text-gray-500">{label}</p>
      {hint && <p className="text-[10px] text-gray-400">{hint}</p>}
    </div>
  );
}

export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${checked ? "bg-[#0047AB]" : "bg-gray-300"}`}
    >
      <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${checked ? "translate-x-5" : "translate-x-0.5"}`} />
    </button>
  );
}

export function Skeleton({ rows = 4, className = "" }: { rows?: number; className?: string }) {
  return (
    <div className={`animate-pulse space-y-3 ${className}`}>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-10 rounded-xl bg-gray-100" />
      ))}
    </div>
  );
}

export function Empty({ title, hint, icon }: { title: string; hint?: string; icon?: ReactNode }) {
  return (
    <div className="rounded-[20px] border border-gray-100 bg-white py-16 text-center text-gray-400 shadow-sm">
      <div className="mx-auto mb-3 opacity-40">{icon}</div>
      <p className="font-bold text-gray-500">{title}</p>
      {hint && <p className="mt-1 text-sm">{hint}</p>}
    </div>
  );
}

export function Btn({
  children,
  onClick,
  tone = "primary",
  busy,
  disabled,
  title,
  type = "button",
  small,
}: {
  children: ReactNode;
  onClick?: () => void;
  tone?: "primary" | "ghost" | "green" | "red" | "amber";
  busy?: boolean;
  disabled?: boolean;
  title?: string;
  type?: "button" | "submit";
  small?: boolean;
}) {
  const t: Record<string, string> = {
    primary: "bg-[#0047AB] text-white hover:bg-[#003a8c]",
    ghost: "bg-white border border-gray-200 text-gray-700 hover:bg-gray-50",
    green: "bg-emerald-600 text-white hover:bg-emerald-700",
    red: "bg-red-600 text-white hover:bg-red-700",
    amber: "bg-amber-500 text-white hover:bg-amber-600",
  };
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || busy}
      title={title}
      className={`inline-flex items-center justify-center gap-2 rounded-xl font-bold transition disabled:cursor-not-allowed disabled:opacity-50 ${small ? "px-3 py-1.5 text-xs" : "px-4 py-2 text-sm"} ${t[tone]}`}
    >
      {busy && <Loader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-gray-500">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-gray-400">{hint}</span>}
    </label>
  );
}

export const inputCls = "h-10 w-full rounded-xl border border-gray-200 bg-white px-3 text-sm outline-none focus:border-[#1D4ED8] disabled:bg-gray-50";

export async function api<T = unknown>(url: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; message: string; code?: string; status: number }> {
  try {
    const res = await fetch(url, { cache: "no-store", credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
    const j = await res.json().catch(() => null);
    if (res.ok && j?.success) return { ok: true, data: j.data as T };
    return { ok: false, message: j?.error?.message || `Request failed (${res.status})`, code: j?.error?.code, status: res.status };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Network error", status: 0 };
  }
}

/** Score ring — ≥750 green, 650–749 amber, <650 red, none grey. */
export function ScoreRing({ score, size = 84 }: { score: number | null | undefined; size?: number }) {
  const r = (size - 10) / 2;
  const c = 2 * Math.PI * r;
  const pct = score == null ? 0 : Math.max(0, Math.min(1, (score - 300) / 600));
  const color = score == null ? "#9ca3af" : score >= 750 ? "#059669" : score >= 650 ? "#d97706" : "#dc2626";
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} stroke="#e5e7eb" strokeWidth="8" fill="none" />
        <circle cx={size / 2} cy={size / 2} r={r} stroke={color} strokeWidth="8" fill="none" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - pct)} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-xl font-black" style={{ color }}>{score ?? "—"}</span>
        <span className="text-[9px] font-semibold uppercase text-gray-400">score</span>
      </div>
    </div>
  );
}
