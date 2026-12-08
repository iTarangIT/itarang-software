'use client';

/**
 * Other Finance Phase 2 — "Request battery switch-off / switch-on" sheet (doc §6.1,
 * §7.6). Shows the CRM evidence the Sales Head will see, the reason list, the
 * exact customer notice, and the "I have told the customer" confirmation. Used
 * from the file's Battery tab, Battery Monitoring, Device requests and
 * Collections (rows ≥ N days overdue).
 */
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, PowerOff, Power, ShieldCheck } from 'lucide-react';
import { api, Btn, Field, fmtDate, inputCls, Modal, money, OfApiError, useOtherFinance } from './shared';

export type Eligibility = { allowed: boolean; reasons: string[] };
export type DeviceReasonOpt = { id: string; label: string };
export type DeviceContextView = {
    has_device: boolean; device_id: string | null; immobilised: boolean; overdue_days: number; overdue_threshold: number; outstanding: number;
    oldest_due: { seq: number; due_date: string; remaining: number } | null; last_payment: { amount: number; paid_on: string; mode: string } | null; last_note: string | null;
    open_request: { id: string; status: string } | null; customer: string; customer_phone: string | null; dealer_name: string; dealer_phone: string | null;
};
type BatteryApi = { access: { read_only: boolean; label: string }; eligibility: { off: Eligibility; on: Eligibility }; context: DeviceContextView; reasons: { off: DeviceReasonOpt[]; on: DeviceReasonOpt[] }; notice_preview: { off: string; on: string } | null };

export default function DeviceRequestSheet({ open, onClose, planId, fileNo, type, onRaised }: {
    open: boolean; onClose: () => void; planId: string | null; fileNo?: string; type: 'off' | 'on'; onRaised?: () => void;
}) {
    const { data, error, loading } = useOtherFinance<BatteryApi>(open && planId ? `/api/dealer/other-finance/files/${planId}/battery` : null, [open, planId]);
    const [reason, setReason] = useState<string>('');
    const [note, setNote] = useState('');
    const [told, setTold] = useState(false);
    const [busy, setBusy] = useState(false);
    useEffect(() => { if (open) { setReason(type === 'off' ? 'emis_overdue' : 'payment_received'); setNote(''); setTold(false); } }, [open, type]);

    const c = data?.context;
    const elig = data?.eligibility[type];
    const isOff = type === 'off';
    const notice = data?.notice_preview?.[type] ?? '';

    const submit = async () => {
        if (!planId) return;
        setBusy(true);
        try {
            await api('/api/dealer/other-finance/device-requests', { method: 'POST', json: { plan_id: planId, type, reason, note: note || null, told_customer: told } });
            toast.success(isOff ? 'Switch-off request sent to the Sales Head' : 'Switch-on request sent to the Sales Head');
            onRaised?.(); onClose();
        } catch (e) {
            toast.error(e instanceof OfApiError ? e.message : 'Could not send the request');
        } finally { setBusy(false); }
    };

    return (
        <Modal open={open} onClose={onClose} title={isOff ? 'Request battery switch-off' : 'Request battery switch-on'} wide
            footer={<>
                <Btn variant="secondary" onClick={onClose}>Cancel</Btn>
                <Btn onClick={submit} loading={busy} disabled={!data || !elig?.allowed || !reason || (isOff && !told)} className={isOff ? 'bg-rose-600 hover:bg-rose-700' : ''}>
                    {isOff ? <PowerOff className="h-4 w-4" /> : <Power className="h-4 w-4" />} Send to Sales Head
                </Btn>
            </>}>
            {loading && !data && <p className="py-6 text-center text-sm text-gray-500">Loading the file…</p>}
            {error && !data && <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error.message}</p>}
            {data && c && (
                <div className="space-y-4">
                    {fileNo && <p className="text-xs font-mono text-gray-500">{fileNo}</p>}
                    {!elig?.allowed && (
                        <div className="flex gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                            <div>{elig?.reasons.map((r) => <p key={r}>{r}</p>)}</div>
                        </div>
                    )}
                    <div className="rounded-2xl border border-gray-100 bg-gray-50 p-4">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">What the Sales Head will see (from the CRM, not typed)</p>
                        <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
                            <div><dt className="text-xs text-gray-500">Customer</dt><dd className="font-semibold text-gray-900">{c.customer}</dd></div>
                            <div><dt className="text-xs text-gray-500">EMI overdue</dt><dd className={`font-semibold ${c.overdue_days > 0 ? 'text-rose-600' : 'text-gray-900'}`}>{c.overdue_days > 0 ? `${c.overdue_days} days` : 'Not overdue'}</dd></div>
                            <div><dt className="text-xs text-gray-500">Outstanding</dt><dd className="font-semibold text-gray-900">{money(c.outstanding)}</dd></div>
                            <div><dt className="text-xs text-gray-500">Oldest due</dt><dd className="font-semibold text-gray-900">{c.oldest_due ? `EMI ${c.oldest_due.seq} · ${money(c.oldest_due.remaining)} · ${fmtDate(c.oldest_due.due_date)}` : '—'}</dd></div>
                            <div><dt className="text-xs text-gray-500">Last payment</dt><dd className="font-semibold text-gray-900">{c.last_payment ? `${money(c.last_payment.amount)} on ${fmtDate(c.last_payment.paid_on)}` : 'none'}</dd></div>
                            <div><dt className="text-xs text-gray-500">Device</dt><dd className="font-semibold text-gray-900">{c.has_device ? (c.immobilised ? 'Switched off' : 'On') : 'No IoT device linked'}</dd></div>
                        </dl>
                        {c.last_note && <p className="mt-2 truncate text-xs text-gray-500">Last note: “{c.last_note}”</p>}
                    </div>
                    <Field label="Reason">
                        <div className="flex flex-wrap gap-2">
                            {data.reasons[type].map((r) => (
                                <button key={r.id} type="button" onClick={() => setReason(r.id)} className={`rounded-full border px-3 py-1.5 text-sm font-semibold transition ${reason === r.id ? 'border-[#0047AB] bg-[#0047AB] text-white' : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300'}`}>{r.label}</button>
                            ))}
                        </div>
                    </Field>
                    <Field label="Note for the Sales Head (optional)"><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Promised to pay on Monday, no answer since" maxLength={500} /></Field>
                    <div className="rounded-2xl border border-blue-100 bg-blue-50 p-4">
                        <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#0047AB]"><ShieldCheck className="h-3.5 w-3.5" /> Customer notice (sent before the command, on approval)</p>
                        <p className="mt-1.5 text-sm text-gray-800">{notice}</p>
                    </div>
                    {isOff && (
                        <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-gray-200 p-3 text-sm">
                            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#0047AB]" checked={told} onChange={(e) => setTold(e.target.checked)} />
                            <span>I have asked <b>{c.customer}</b> to pay and told them the battery may be switched off. The Sales Head decides; the request expires in 24 hours if not actioned.</span>
                        </label>
                    )}
                </div>
            )}
        </Modal>
    );
}
