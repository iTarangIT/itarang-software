'use client';

/**
 * Other/Self Finance — the customer's verification link, shown to the dealer
 * right after KYC Submit (Step 2) and on the file's Verification tab
 * (Kartik review, 10 Dec 2026).
 *
 * The link is created on its own at Submit — there is no "Run" button. The
 * dealer copies it or shares it on WhatsApp / by email; the result fills in on
 * its own once the customer finishes DigiLocker (polled every 10 s here, and
 * by the maintenance cron when nobody has the screen open).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Copy, Loader2, Mail, MessageCircle, RefreshCw, Send, ShieldCheck, XCircle } from 'lucide-react';
import { api, Card, fmtDateTime, type OfApiError } from './shared';

export type Check = { type: string; status: string; reason: string | null; at: string | null };
type LinkView = {
    plan_id: string;
    lead_id: string;
    submitted: boolean;
    customer: { name: string | null; phone: string | null; email: string | null };
    link: { url: string | null; status: string; expires_at: string | null; sent_at: string | null } | null;
    digilocker_status: string | null;
    /** E-409 — false when iTarang does not need the Aadhaar check on this file. */
    aadhaar_needed: boolean;
    aadhaar_verified: boolean;
    can_new_link: boolean;
    checks: Check[];
};

const CHECK_LABEL: Record<string, string> = { aadhaar: 'Aadhaar (DigiLocker)', pan: 'PAN', bank: 'Bank account', rc: 'RC', cibil: 'Credit report' };

function statusPill(s: string) {
    if (s === 'success') return <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700"><CheckCircle2 className="h-3 w-3" />Verified</span>;
    if (s === 'failed') return <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700"><XCircle className="h-3 w-3" />Failed</span>;
    if (s === 'not_started') return <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-semibold text-gray-500">Not started</span>;
    return <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700"><Loader2 className="h-3 w-3 animate-spin" />In progress</span>;
}

function digits(phone: string | null) {
    const d = (phone ?? '').replace(/\D/g, '');
    return d.length === 10 ? `91${d}` : d;
}

/**
 * `embedded` (10 Dec 2026): no card of its own — only the Aadhaar link block,
 * for the KYC page's "Verification Status (Customer)" table; the check rows are
 * handed to the page through `onChecks` and shown as table rows there.
 */
export function VerificationLinkCard({ leadId, planId: planIdProp, compact = false, embedded = false, onChecks }: { leadId?: string; planId?: string; compact?: boolean; embedded?: boolean; onChecks?: (checks: Check[] | null) => void }) {
    const [planId, setPlanId] = useState<string | null>(planIdProp ?? null);
    const [data, setData] = useState<LinkView | null>(null);
    const [err, setErr] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        if (planIdProp || !leadId) return;
        api<{ plan: { id: string } | null }>(`/api/dealer/other-finance/by-lead/${leadId}`)
            .then((r) => setPlanId(r.plan?.id ?? null))
            .catch(() => setPlanId(null));
    }, [leadId, planIdProp]);

    const load = useCallback(async () => {
        if (!planId) return;
        try {
            setData(await api<LinkView>(`/api/dealer/other-finance/files/${planId}/verification-link`));
            setErr(null);
        } catch (e) {
            setErr((e as OfApiError).message);
        }
    }, [planId]);

    useEffect(() => { void load(); }, [load]);
    useEffect(() => { if (data && onChecks) onChecks(data.submitted ? data.checks : null); }, [data, onChecks]);

    // Poll while something is still pending.
    useEffect(() => {
        if (!data) return;
        const pending = data.checks.some((c) => c.status !== 'success' && c.status !== 'failed' && c.status !== 'not_started') || (!!data.link && !data.aadhaar_verified);
        if (!pending) return;
        timer.current = setTimeout(() => void load(), 10_000);
        return () => { if (timer.current) clearTimeout(timer.current); };
    }, [data, load]);

    const act = async (action: 'resend' | 'new_link') => {
        if (!planId) return;
        setBusy(action);
        try {
            setData(await api<LinkView>(`/api/dealer/other-finance/files/${planId}/verification-link`, { method: 'POST', json: { action } }));
            setErr(null);
        } catch (e) {
            setErr((e as OfApiError).message);
        } finally {
            setBusy(null);
        }
    };

    if (!planId || !data) return null;
    if (!data.submitted) return null;

    const url = data.link?.url ?? null;
    const name = data.customer.name ?? 'Customer';
    const message =
        `Namaste ${name}, please complete your Aadhaar verification for your battery purchase.\n` +
        `1. Open this link: ${url}\n2. Log in to DigiLocker with your Aadhaar number and OTP.\n3. Tap "Allow" to share your Aadhaar.\n` +
        `The link is valid for 48 hours. — iTarang`;
    const waHref = url ? `https://wa.me/${digits(data.customer.phone)}?text=${encodeURIComponent(message)}` : undefined;
    const mailHref = url ? `mailto:${data.customer.email ?? ''}?subject=${encodeURIComponent('Aadhaar verification link')}&body=${encodeURIComponent(message)}` : undefined;

    if (embedded) {
        // Aadhaar done → the table row says so; nothing else to show here.
        if (data.aadhaar_verified || !data.aadhaar_needed) return err ? <p className="mb-3 text-xs font-medium text-rose-600">{err}</p> : null;
        return (
            <div className="mb-4">
                {url ? (
                    <div className="space-y-3 rounded-xl border border-blue-100 bg-blue-50/40 p-4">
                        <p className="text-xs font-bold text-gray-900">Aadhaar (DigiLocker) link for the customer</p>
                        <div className="flex items-center gap-2 rounded-xl border-2 border-gray-100 bg-white px-3 py-2">
                            <span className="min-w-0 flex-1 truncate font-mono text-xs text-gray-700">{url}</span>
                            <button
                                type="button"
                                onClick={() => { void navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
                                className="inline-flex items-center gap-1 rounded-lg bg-gray-50 px-2 py-1 text-xs font-semibold text-gray-700 hover:bg-gray-100"
                            >
                                <Copy className="h-3.5 w-3.5" />{copied ? 'Copied' : 'Copy'}
                            </button>
                        </div>
                        <div className="flex flex-wrap gap-2">
                            <a href={waHref} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-xl bg-[#25D366] px-3 py-2 text-xs font-bold text-white hover:opacity-90">
                                <MessageCircle className="h-4 w-4" />Share on WhatsApp
                            </a>
                            <a href={mailHref} className="inline-flex items-center gap-1.5 rounded-xl bg-[#0047AB] px-3 py-2 text-xs font-bold text-white hover:opacity-90">
                                <Mail className="h-4 w-4" />Share by email
                            </a>
                            <button type="button" disabled={!!busy} onClick={() => void act('resend')} className="inline-flex items-center gap-1.5 rounded-xl border-2 border-gray-200 bg-white px-3 py-2 text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-60">
                                {busy === 'resend' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}Resend SMS
                            </button>
                        </div>
                        <p className="text-[11px] text-gray-500">
                            Sent by SMS to {data.customer.phone ?? 'the customer'}{data.link?.sent_at ? ` on ${fmtDateTime(data.link.sent_at)}` : ''}
                            {data.link?.expires_at ? ` · valid until ${fmtDateTime(data.link.expires_at)}` : ''}. The customer logs in to DigiLocker with the Aadhaar OTP and taps Allow — the Aadhaar row below updates on its own.
                        </p>
                    </div>
                ) : (
                    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-100 bg-amber-50 px-4 py-3 text-xs text-amber-800">
                        <span className="flex-1">No active Aadhaar link{data.digilocker_status === 'expired' ? ' — the last one expired' : ' yet — it is being created'}.</span>
                        {data.can_new_link && (
                            <button type="button" disabled={!!busy} onClick={() => void act('new_link')} className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 font-bold text-amber-900 shadow-sm disabled:opacity-60">
                                {busy === 'new_link' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}Get a new link
                            </button>
                        )}
                    </div>
                )}
                {err && <p className="mt-2 text-xs font-medium text-rose-600">{err}</p>}
            </div>
        );
    }

    return (
        <Card className={compact ? 'p-4' : 'p-5'}>
            <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#0047AB]"><ShieldCheck className="h-5 w-5" /></div>
                <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-bold text-gray-900">Customer verification</h3>
                    <p className="mt-0.5 text-xs text-gray-500">
                        Started automatically when you submitted. {data.aadhaar_needed ? 'PAN, bank and RC run from the numbers you entered; Aadhaar needs the customer to open the link below.' : 'The checks run from the numbers you entered. No Aadhaar link is needed on this file.'}
                    </p>
                </div>
            </div>

            {!data.aadhaar_needed ? null : data.aadhaar_verified ? (
                <div className="mt-4 rounded-xl border border-emerald-100 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
                    Aadhaar verified through DigiLocker — the result is on the Verification tab.
                </div>
            ) : url ? (
                <div className="mt-4 space-y-3">
                    <div className="flex items-center gap-2 rounded-xl border-2 border-gray-100 bg-gray-50 px-3 py-2">
                        <span className="min-w-0 flex-1 truncate font-mono text-xs text-gray-700">{url}</span>
                        <button
                            type="button"
                            onClick={() => { void navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
                            className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-1 text-xs font-semibold text-gray-700 shadow-sm hover:bg-gray-100"
                        >
                            <Copy className="h-3.5 w-3.5" />{copied ? 'Copied' : 'Copy'}
                        </button>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <a href={waHref} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-xl bg-[#25D366] px-3 py-2 text-xs font-bold text-white hover:opacity-90">
                            <MessageCircle className="h-4 w-4" />Share on WhatsApp
                        </a>
                        <a href={mailHref} className="inline-flex items-center gap-1.5 rounded-xl bg-[#0047AB] px-3 py-2 text-xs font-bold text-white hover:opacity-90">
                            <Mail className="h-4 w-4" />Share by email
                        </a>
                        <button type="button" disabled={!!busy} onClick={() => void act('resend')} className="inline-flex items-center gap-1.5 rounded-xl border-2 border-gray-200 px-3 py-2 text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-60">
                            {busy === 'resend' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}Resend SMS
                        </button>
                    </div>
                    <p className="text-[11px] text-gray-500">
                        Sent by SMS to {data.customer.phone ?? 'the customer'}{data.link?.sent_at ? ` on ${fmtDateTime(data.link.sent_at)}` : ''}
                        {data.link?.expires_at ? ` · valid until ${fmtDateTime(data.link.expires_at)}` : ''}. Ask the customer to log in to DigiLocker with the Aadhaar OTP and tap Allow — the result appears here on its own.
                    </p>
                </div>
            ) : (
                <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-amber-100 bg-amber-50 px-4 py-3 text-xs text-amber-800">
                    <span className="flex-1">No active Aadhaar link{data.digilocker_status === 'expired' ? ' — the last one expired' : ' yet — it is being created'}.</span>
                    {data.can_new_link && (
                        <button type="button" disabled={!!busy} onClick={() => void act('new_link')} className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 font-bold text-amber-900 shadow-sm disabled:opacity-60">
                            {busy === 'new_link' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}Get a new link
                        </button>
                    )}
                </div>
            )}

            {!compact && (
                <ul className="mt-4 divide-y divide-gray-100 rounded-xl border border-gray-100">
                    {data.checks.map((c) => (
                        <li key={c.type} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                            <span className="font-medium text-gray-800">{CHECK_LABEL[c.type] ?? c.type}</span>
                            <span className="flex items-center gap-2">
                                {c.status === 'failed' && c.reason ? <span className="max-w-[16rem] truncate text-[11px] text-rose-600" title={c.reason}>{c.reason}</span> : null}
                                {statusPill(c.status)}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {err && <p className="mt-3 text-xs font-medium text-rose-600">{err}</p>}
        </Card>
    );
}
