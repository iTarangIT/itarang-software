'use client';

/**
 * Other Finance — dealer UI shared bits: money/date formatting, the fetch helper,
 * status chips, skeletons, empty states, modal shell, tiles.
 */
import Link from 'next/link';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle, Inbox, Loader2, X } from 'lucide-react';

const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
export const money = (v: number | string | null | undefined) => `₹${inr.format(Math.round(Number(v ?? 0)) || 0)}`;

export function fmtDate(v: string | Date | null | undefined, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }) {
    if (!v) return '—';
    const d = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(v + 'T00:00:00') : new Date(v);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('en-IN', opts);
}
export function fmtDateTime(v: string | Date | null | undefined) {
    if (!v) return '—';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}
export const todayIso = () => new Date().toISOString().slice(0, 10);

// ── API ─────────────────────────────────────────────────────────────────────
export type ApiError = { message: string; code?: string; balance?: number; needed?: number; violations?: string[]; attemptsLeft?: number };
export class OfApiError extends Error {
    code?: string; status: number; extra: ApiError;
    constructor(status: number, e: ApiError) { super(e.message); this.status = status; this.code = e.code; this.extra = e; }
}

export async function api<T = unknown>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
    const { json, ...rest } = init ?? {};
    const res = await fetch(path, {
        credentials: 'include',
        ...rest,
        headers: { ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(rest.headers ?? {}) },
        body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body?.success === false) {
        const e: ApiError = body?.error ?? { message: `Request failed (${res.status})` };
        throw new OfApiError(res.status, e);
    }
    return (body?.data ?? body) as T;
}

export function useOtherFinance<T>(path: string | null, deps: unknown[] = []) {
    const [data, setData] = useState<T | null>(null);
    const [error, setError] = useState<OfApiError | null>(null);
    const [loading, setLoading] = useState(!!path);
    const [tick, setTick] = useState(0);
    const reload = useCallback(() => setTick((t) => t + 1), []);
    useEffect(() => {
        if (!path) return;
        let alive = true;
        setLoading(true);
        api<T>(path)
            .then((d) => { if (alive) { setData(d); setError(null); } })
            .catch((e) => { if (alive) setError(e instanceof OfApiError ? e : new OfApiError(500, { message: String(e?.message ?? e) })); })
            .finally(() => { if (alive) setLoading(false); });
        return () => { alive = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [path, tick, ...deps]);
    return { data, error, loading, reload, setData };
}

// ── Status chips ─────────────────────────────────────────────────────────────
const FILE_CHIP: Record<string, string> = {
    checks_pending: 'bg-slate-100 text-slate-700 ring-slate-200',
    waiting_wallet: 'bg-amber-50 text-amber-800 ring-amber-200',
    report_pending: 'bg-sky-50 text-sky-800 ring-sky-200',
    needs_decision: 'bg-indigo-50 text-indigo-800 ring-indigo-200',
    document_requested: 'bg-amber-50 text-amber-800 ring-amber-200',
    approved: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
    rejected: 'bg-rose-50 text-rose-800 ring-rose-200',
    active: 'bg-[#0047AB]/10 text-[#0047AB] ring-[#0047AB]/20',
    closed: 'bg-gray-100 text-gray-700 ring-gray-200',
    cancelled: 'bg-gray-100 text-gray-600 ring-gray-200',
};
export const FILE_STATUS_LABEL: Record<string, string> = {
    checks_pending: 'Checks pending', waiting_wallet: 'Waiting for recharge', report_pending: 'Credit report pending',
    needs_decision: 'With iTarang', document_requested: 'Document needed', approved: 'Approved — enter plan',
    rejected: 'Not approved', active: 'Active', closed: 'Completed', cancelled: 'Cancelled',
};
export function StatusChip({ status, label, className = '' }: { status: string; label?: string; className?: string }) {
    return (
        <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${FILE_CHIP[status] ?? 'bg-gray-100 text-gray-700 ring-gray-200'} ${className}`}>
            <span className="h-1.5 w-1.5 rounded-full bg-current opacity-70" />
            {label ?? FILE_STATUS_LABEL[status] ?? status}
        </span>
    );
}

const AGED_CHIP: Record<string, string> = {
    scheduled: 'bg-gray-100 text-gray-600', due_soon: 'bg-sky-50 text-sky-800', due_today: 'bg-amber-50 text-amber-800',
    overdue: 'bg-rose-50 text-rose-800', missed: 'bg-rose-100 text-rose-900', partial: 'bg-amber-50 text-amber-800',
    paid: 'bg-emerald-50 text-emerald-800', paid_late: 'bg-emerald-50 text-emerald-700',
};
export function AgedChip({ status, label }: { status: string; label: string }) {
    return <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${AGED_CHIP[status] ?? 'bg-gray-100 text-gray-600'}`}>{label}</span>;
}

// ── Layout bits ──────────────────────────────────────────────────────────────
export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
    return <div className={`rounded-2xl border border-gray-100 bg-white shadow-sm ${className}`}>{children}</div>;
}

export function Tile({ icon, label, value, sub, tone = 'blue', href }: { icon: ReactNode; label: string; value: ReactNode; sub?: ReactNode; tone?: 'blue' | 'indigo' | 'amber' | 'rose' | 'emerald'; href?: string }) {
    const tones = { blue: 'bg-blue-50 text-[#0047AB]', indigo: 'bg-indigo-50 text-indigo-600', amber: 'bg-amber-50 text-amber-600', rose: 'bg-rose-50 text-rose-600', emerald: 'bg-emerald-50 text-emerald-600' };
    const body = (
        <Card className="p-4 sm:p-5 h-full transition hover:shadow-md">
            <div className="flex items-start gap-3">
                <div className={`rounded-xl p-2.5 ${tones[tone]}`}>{icon}</div>
                <div className="min-w-0">
                    <p className="text-xs font-medium uppercase tracking-wide text-gray-500">{label}</p>
                    <p className="mt-1 text-2xl font-bold text-gray-900 leading-tight">{value}</p>
                    {sub && <p className="mt-0.5 text-xs text-gray-500">{sub}</p>}
                </div>
            </div>
        </Card>
    );
    return href ? <Link href={href} className="block">{body}</Link> : body;
}

export function Progress({ value, max, tone = 'blue' }: { value: number; max: number; tone?: 'blue' | 'emerald' | 'rose' }) {
    const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
    const bar = tone === 'emerald' ? 'bg-emerald-500' : tone === 'rose' ? 'bg-rose-500' : 'bg-[#0047AB]';
    return (
        <div className="h-2 w-full overflow-hidden rounded-full bg-gray-100">
            <div className={`h-full rounded-full ${bar} transition-all`} style={{ width: `${pct}%` }} />
        </div>
    );
}

export function Skeleton({ className = '' }: { className?: string }) {
    return <div className={`animate-pulse rounded-xl bg-gray-100 ${className}`} />;
}
export function PageSkeleton() {
    return (
        <div className="space-y-6">
            <Skeleton className="h-8 w-56" />
            <Skeleton className="h-40 w-full rounded-2xl" />
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}</div>
            <Skeleton className="h-64 w-full rounded-2xl" />
        </div>
    );
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
    return (
        <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <div className="rounded-2xl bg-gray-50 p-4 text-gray-400"><Inbox className="h-7 w-7" /></div>
            <p className="mt-4 text-sm font-semibold text-gray-900">{title}</p>
            {body && <p className="mt-1 max-w-sm text-sm text-gray-500">{body}</p>}
            {action && <div className="mt-4">{action}</div>}
        </div>
    );
}

export function ErrorBox({ error, retry }: { error: OfApiError | Error | null; retry?: () => void }) {
    if (!error) return null;
    return (
        <Card className="flex items-start gap-3 border-rose-100 bg-rose-50/60 p-4 text-sm text-rose-800">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="flex-1">{error.message}</div>
            {retry && <button onClick={retry} className="font-semibold underline">Retry</button>}
        </Card>
    );
}

export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, onClose]);
    if (!open) return null;
    return (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" onClick={onClose}>
            <div className={`w-full ${wide ? 'sm:max-w-2xl' : 'sm:max-w-lg'} max-h-[92vh] overflow-y-auto rounded-t-2xl bg-white shadow-xl sm:rounded-2xl`} onClick={(e) => e.stopPropagation()}>
                <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4">
                    <h3 className="text-base font-bold text-gray-900">{title}</h3>
                    <button onClick={onClose} className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600" aria-label="Close"><X className="h-4 w-4" /></button>
                </div>
                <div className="px-5 py-4">{children}</div>
                {footer && <div className="flex flex-col-reverse gap-2 border-t border-gray-100 px-5 py-4 sm:flex-row sm:justify-end">{footer}</div>}
            </div>
        </div>
    );
}

export function Btn({ children, onClick, href, variant = 'primary', loading, disabled, type = 'button', className = '', size = 'md', title }: {
    children: ReactNode; onClick?: () => void; href?: string; variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'white'; loading?: boolean; disabled?: boolean; type?: 'button' | 'submit'; className?: string; size?: 'sm' | 'md'; title?: string;
}) {
    const base = `inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${size === 'sm' ? 'px-3 py-1.5 text-xs' : 'px-4 py-2.5 text-sm'}`;
    const v = {
        primary: 'bg-[#0047AB] text-white hover:bg-[#003a8c] shadow-sm',
        secondary: 'border border-gray-200 bg-white text-gray-800 hover:bg-gray-50',
        ghost: 'text-[#0047AB] hover:bg-blue-50',
        danger: 'bg-rose-600 text-white hover:bg-rose-700',
        white: 'bg-white text-[#0047AB] hover:bg-blue-50 shadow-sm',
    }[variant];
    const cls = `${base} ${v} ${className}`;
    if (href) return <Link href={href} className={cls} title={title}>{children}</Link>;
    return (
        <button type={type} onClick={onClick} disabled={disabled || loading} className={cls} title={title}>
            {loading && <Loader2 className="h-4 w-4 animate-spin" />}{children}
        </button>
    );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
    return (
        <label className="block">
            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-500">{label}</span>
            {children}
            {hint && <span className="mt-1 block text-xs text-gray-400">{hint}</span>}
        </label>
    );
}
export const inputCls = 'w-full h-11 rounded-xl border-2 border-gray-100 bg-white px-3.5 text-sm font-medium text-gray-900 outline-none transition focus:border-[#0047AB]';

export function Pills<T extends string | number>({ options, value, onChange, render }: { options: readonly T[]; value: T | null; onChange: (v: T) => void; render?: (v: T) => ReactNode }) {
    return (
        <div className="flex flex-wrap gap-2">
            {options.map((o) => (
                <button key={String(o)} type="button" onClick={() => onChange(o)}
                    className={`rounded-full border px-3.5 py-1.5 text-sm font-semibold transition ${value === o ? 'border-[#0047AB] bg-[#0047AB] text-white shadow-sm' : 'border-gray-200 bg-white text-gray-700 hover:border-[#0047AB]/40 hover:bg-blue-50/40'}`}>
                    {render ? render(o) : String(o)}
                </button>
            ))}
        </div>
    );
}

export const MODE_LABELS: Record<string, string> = { cash: 'Cash', upi: 'UPI', bank_transfer: 'Bank transfer', cheque: 'Cheque', qr: 'QR' };
export const KIND_LABELS: Record<string, string> = { topup: 'Recharge', charge: 'Charge', refund: 'Refund', manual_credit: 'Credit by iTarang', reversal: 'Reversal', adjustment: 'Adjustment' };

// ── Types the pages share (mirror of src/lib/other-finance/views.ts) ────────
export type FileRowView = {
    id: string; file_no: string; lead_id: string; dealer_code: string; status: string; status_label: string; channel: string;
    customer: string; phone: string | null; city: string | null; battery: string | null; battery_serial: string | null;
    plan: { price: number; down: number; loan: number; emi: number; months: number; rate: number; first_due: string | null } | null;
    progress: { total: number; paid: number; outstanding: number; paid_count: number; total_count: number; overdue_count: number; overdue_amount: number; next_due: { seq: number; due_date: string; amount: number; remaining: number } | null; max_overdue_days: number } | null;
    credit_score: number | null; credit_report_status: string | null; decision: string | null; condition_text: string | null;
    access_until: string | null; full_access: boolean; created_at: string; updated_at: string; disbursed_at: string | null; results_ready_at: string | null; otp_verified: boolean;
    /** "PAN", "Aadhaar and PAN": not verified yet, so the plan cannot be entered. */
    plan_waits_for?: string | null;
};
export type Prices = { processing_charge: number; disbursal_charge: number; access_months: number; overdue_days: number; low_balance_files: number; min_credit_score: number; refund_days_after_dispatch: number; recharge_amount: number; report_rerun_days: number; per_file: number; charge_mode: 'step' | 'full_file'; full_file_charge: number; upfront: number; step_total: number; overridden?: string[]; gst_pct?: number; renewal_charge?: number; device_request_expiry_hours?: number; notice_helpline?: string; low_charge_pct?: number };
export type WalletSummary = { dealer_code: string; balance: number; prices: Prices; files_left: number; low: boolean; blocked: boolean; last_recharge: { amount: number; at: string } | null };
