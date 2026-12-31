'use client';

/**
 * Other/Self Finance — the customer's verification link, shown to the dealer
 * right after KYC Submit (Step 2) and on the file's Verification tab
 * (Kartik review, 10 Dec 2026).
 *
 * The link is created at Submit and goes to the customer by SMS and WhatsApp on
 * its own — there is no "Run" button. Until the check has passed the dealer can
 * send a new link, copy it or share it from their own WhatsApp; the results fill
 * in on their own. One DigiLocker link serves both Aadhaar and PAN; once the
 * Aadhaar is in, the PAN gets a link of its own.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Copy, Loader2, MessageCircle, ShieldCheck, XCircle } from 'lucide-react';
import { api, Card, fmtDateTime, type OfApiError } from './shared';

export type Check = { type: string; status: string; reason: string | null; at: string | null; result: string | null };
type SentLink = { url: string | null; expires_at: string | null; sent_at: string | null; sms: boolean; whatsapp: boolean };
type LinkView = {
    plan_id: string;
    lead_id: string;
    submitted: boolean;
    customer: { name: string | null; phone: string | null };
    link: (SentLink & { status: string }) | null;
    pan_own_link: (SentLink & { problem: string | null }) | null;
    can_pan_link: boolean;
    digilocker_status: string | null;
    /** E-409 — false when iTarang does not need the Aadhaar check on this file. */
    aadhaar_needed: boolean;
    aadhaar_verified: boolean;
    pan_link: boolean;
    pan_needs_new_link: boolean;
    can_new_link: boolean;
    checks: Check[];
};

const CHECK_LABEL: Record<string, string> = { aadhaar: 'Aadhaar (DigiLocker)', pan: 'PAN', bank: 'Bank account', rc: 'RC', cibil: 'Credit report' };

function statusPill(s: string) {
    if (s === 'success') return <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700"><CheckCircle2 className="h-3 w-3" />Verified</span>;
    if (s === 'failed') return <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700"><XCircle className="h-3 w-3" />Failed</span>;
    if (s === 'awaiting_action') return <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700">Needs a photo</span>;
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
export function VerificationLinkCard({ leadId, planId: planIdProp, compact = false, embedded = false, refreshKey, onChecks }: { leadId?: string; planId?: string; compact?: boolean; embedded?: boolean; /** Change it to load again (the KYC was just submitted). */ refreshKey?: unknown; onChecks?: (checks: Check[] | null) => void }) {
    const [planId, setPlanId] = useState<string | null>(planIdProp ?? null);
    const [data, setData] = useState<LinkView | null>(null);
    const [err, setErr] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);
    const [sent, setSent] = useState(false);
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

    useEffect(() => { void load(); }, [load, refreshKey]);
    useEffect(() => { if (data && onChecks) onChecks(data.submitted ? data.checks : null); }, [data, onChecks]);

    // Poll while something is still pending.
    useEffect(() => {
        if (!data) return;
        if (!data.submitted) return;
        // Our own checks take seconds; the customer's step takes as long as it takes.
        const running = data.checks.some((c) => c.type !== 'aadhaar' && c.status === 'in_progress');
        const waiting = (data.aadhaar_needed && !data.aadhaar_verified) || !!data.pan_own_link;
        if (!running && !waiting) return;
        timer.current = setTimeout(() => void load(), running ? 3_000 : 10_000);
        return () => { if (timer.current) clearTimeout(timer.current); };
    }, [data, load]);

    const act = async (action: 'new_link' | 'new_pan_link') => {
        if (!planId) return;
        setBusy(action);
        try {
            setData(await api<LinkView>(`/api/dealer/other-finance/files/${planId}/verification-link`, { method: 'POST', json: { action } }));
            setErr(null);
            setSent(true);
            setTimeout(() => setSent(false), 6_000);
        } catch (e) {
            setErr((e as OfApiError).message);
        } finally {
            setBusy(null);
        }
    };

    if (!planId || !data) return null;
    if (!data.submitted) return null;

    const shared = data.link?.url ? data.link : null;
    const own = data.pan_own_link;
    const name = data.customer.name ?? 'Customer';
    const phone = data.customer.phone ?? 'the customer';
    const askAadhaar = data.aadhaar_needed && !data.aadhaar_verified;
    const askPan = data.pan_link && !data.pan_needs_new_link;
    const shareHref = (l: SentLink, docs: string) => {
        const message =
            `Namaste ${name}, please complete your ${docs} verification for your battery purchase.\n` +
            `1. Open this link: ${l.url}\n2. Log in to DigiLocker with your Aadhaar number and OTP.\n3. Tap "Allow" to share your ${docs}.\n` +
            `${l.expires_at ? `The link is valid until ${fmtDateTime(l.expires_at)}. ` : ''}— iTarang`;
        return `https://wa.me/${digits(data.customer.phone)}?text=${encodeURIComponent(message)}`;
    };
    const copy = (u: string) => { void navigator.clipboard.writeText(u); setCopied(true); setTimeout(() => setCopied(false), 1500); };
    const sendButton = (action: 'new_link' | 'new_pan_link', label = 'Send new link on WhatsApp') => (
        <button type="button" disabled={!!busy} onClick={() => void act(action)} className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#25D366] px-3 py-2 text-xs font-bold text-white hover:opacity-90 disabled:opacity-60">
            {busy === action ? <Loader2 className="h-4 w-4 animate-spin" /> : <MessageCircle className="h-4 w-4" />}{busy === action ? 'Sending…' : label}
        </button>
    );
    const howSent = (l: SentLink) => {
        const by = [l.whatsapp ? 'WhatsApp' : null, l.sms ? 'SMS' : null].filter(Boolean).join(' and ');
        const until = l.expires_at ? ` Valid until ${fmtDateTime(l.expires_at)}.` : '';
        return by
            ? <p className="flex items-start gap-1.5 text-[11px] text-gray-600"><CheckCircle2 className="mt-px h-3.5 w-3.5 shrink-0 text-emerald-600" /><span>Sent to {phone} by {by}{l.sent_at ? ` on ${fmtDateTime(l.sent_at)}` : ''}.{until}</span></p>
            : <p className="text-[11px] font-medium text-amber-700">The link could not be sent automatically. Share it from your WhatsApp.{until}</p>;
    };
    const linkBlock = (l: SentLink, docs: string, resend: 'new_link' | 'new_pan_link' | null, problem: string | null = null) => (
        <div className="space-y-3 rounded-xl border border-blue-100 bg-blue-50/40 p-4">
            <p className="text-xs font-bold text-gray-900">{docs} (DigiLocker) link for the customer</p>
            {howSent(l)}
            <div className="flex items-center gap-2 rounded-xl border-2 border-gray-100 bg-white px-3 py-2">
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-gray-700">{l.url}</span>
                <button type="button" onClick={() => copy(l.url ?? '')} className="inline-flex items-center gap-1 rounded-lg bg-gray-50 px-2 py-1 text-xs font-semibold text-gray-700 hover:bg-gray-100">
                    <Copy className="h-3.5 w-3.5" />{copied ? 'Copied' : 'Copy'}
                </button>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                {resend && sendButton(resend)}
                <a href={shareHref(l, docs)} target="_blank" rel="noreferrer" className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-bold text-gray-700 hover:bg-gray-50">
                    <MessageCircle className="h-4 w-4 text-[#25D366]" />Share from my WhatsApp
                </a>
            </div>
            {sent && <p className="text-[11px] font-semibold text-emerald-700">New link made.</p>}
            {problem && <p className="text-[11px] font-medium text-amber-700">{problem}</p>}
            <p className="text-[11px] text-gray-500">
                The customer opens the link, logs in to DigiLocker with the Aadhaar OTP and taps Allow. The result shows here and to iTarang on its own.{resend === 'new_link' ? ' A new link replaces this one.' : ''}
            </p>
        </div>
    );
    const notice = (text: string, action: 'new_link' | 'new_pan_link' | null, label?: string) => (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-100 bg-amber-50 px-4 py-3 text-xs text-amber-800">
            <span className="min-w-[12rem] flex-1">{text}</span>
            {action && sendButton(action, label)}
        </div>
    );
    const canNew = data.can_new_link ? 'new_link' as const : null;
    const canPan = data.can_pan_link ? 'new_pan_link' as const : null;
    const linkArea = shared && (askAadhaar || askPan) ? (
        <div className="space-y-3">
            {linkBlock(shared, [askAadhaar ? 'Aadhaar' : null, askPan ? 'PAN' : null].filter(Boolean).join(' and '), canNew)}
            {data.pan_needs_new_link && notice('This link asks for Aadhaar only. A new link asks for Aadhaar and PAN together.', canNew)}
        </div>
    ) : askAadhaar ? notice(data.digilocker_status === 'expired' ? 'The last link expired. Send the customer a new one.' : 'The customer has no active link yet.', canNew)
        : own ? linkBlock(own, 'PAN', canPan, own.problem)
        : canPan ? notice('The PAN is not verified yet. The customer can share it from their DigiLocker.', canPan, 'Send PAN link on WhatsApp')
        : null;

    if (embedded) {
        if (!linkArea && !err) return null;
        return (
            <div className="mb-4">
                {linkArea}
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
                        Started automatically when you submitted. {data.aadhaar_needed ? 'Aadhaar and PAN need the customer to open the link sent to them; bank and RC run on their own.' : 'The checks run from the numbers you entered. No Aadhaar link is needed on this file.'}
                    </p>
                </div>
            </div>

            {data.aadhaar_needed && data.aadhaar_verified && (
                <div className="mt-4 rounded-xl border border-emerald-100 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
                    Aadhaar verified through DigiLocker — the result is on the Verification tab.
                </div>
            )}
            {linkArea && <div className="mt-4">{linkArea}</div>}

            {!compact && (
                <ul className="mt-4 divide-y divide-gray-100 rounded-xl border border-gray-100">
                    {data.checks.map((c) => (
                        <li key={c.type} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                            <span className="font-medium text-gray-800">{CHECK_LABEL[c.type] ?? c.type}</span>
                            <span className="flex items-center gap-2">
                                {c.result ? <span className="text-[11px] text-gray-600">{c.result}</span> : c.reason ? <span className={`max-w-[20rem] text-right text-[11px] ${c.status === 'failed' ? 'text-rose-600' : 'text-amber-700'}`}>{c.reason}</span> : null}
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
