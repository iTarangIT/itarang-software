'use client';

/** Record an EMI payment on an Other Finance file — shared by the file page and Collections. */
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle2 } from 'lucide-react';
import { api, Btn, Field, inputCls, Modal, money, OfApiError, Pills, MODE_LABELS, todayIso, fmtDate } from './shared';

const MODES = ['cash', 'upi', 'bank_transfer', 'cheque', 'qr'] as const;

type Preview = { allocations: Array<{ installment_id: string; seq: number; amount: number; after: number; remaining_after: number }>; leftover: number; outstanding_after: number; summary: string };

export default function RecordPaymentModal({ open, onClose, planId, fileNo, customer, suggestedAmount, onRecorded }: {
    open: boolean; onClose: () => void; planId: string; fileNo?: string; customer?: string; suggestedAmount?: number | null; onRecorded?: () => void;
}) {
    const [amount, setAmount] = useState<string>('');
    const [mode, setMode] = useState<(typeof MODES)[number]>('upi');
    const [paidOn, setPaidOn] = useState(todayIso());
    const [reference, setReference] = useState('');
    const [note, setNote] = useState('');
    const [preview, setPreview] = useState<Preview | null>(null);
    const [saving, setSaving] = useState(false);
    const [err, setErr] = useState<string | null>(null);

    useEffect(() => {
        if (open) { setAmount(suggestedAmount ? String(Math.round(suggestedAmount)) : ''); setMode('upi'); setPaidOn(todayIso()); setReference(''); setNote(''); setErr(null); setPreview(null); }
    }, [open, suggestedAmount]);

    useEffect(() => {
        const n = Number(amount);
        if (!open || !(n > 0)) { setPreview(null); return; }
        const t = setTimeout(() => {
            api<{ preview: Preview }>(`/api/dealer/other-finance/files/${planId}/payments?preview=${n}`)
                .then((d) => setPreview(d.preview)).catch(() => setPreview(null));
        }, 300);
        return () => clearTimeout(t);
    }, [amount, open, planId]);

    async function save() {
        const n = Number(amount);
        if (!(n > 0)) { setErr('Enter the amount received.'); return; }
        setSaving(true); setErr(null);
        try {
            await api(`/api/dealer/other-finance/files/${planId}/payments`, { method: 'POST', json: { amount: n, mode, paid_on: paidOn, reference: reference || null, note: note || null } });
            toast.success(`${money(n)} recorded${customer ? ` for ${customer}` : ''}`);
            onRecorded?.(); onClose();
        } catch (e) {
            setErr(e instanceof OfApiError ? e.message : 'Could not record the payment');
        } finally { setSaving(false); }
    }

    return (
        <Modal open={open} onClose={onClose} title={`Record payment${fileNo ? ` · ${fileNo}` : ''}`}
            footer={<><Btn variant="secondary" onClick={onClose}>Cancel</Btn><Btn onClick={save} loading={saving}><CheckCircle2 className="h-4 w-4" /> Record {Number(amount) > 0 ? money(amount) : ''}</Btn></>}>
            <div className="space-y-4">
                {customer && <p className="text-sm text-gray-600">Customer <span className="font-semibold text-gray-900">{customer}</span></p>}
                <Field label="Amount received (₹)">
                    <input className={inputCls} type="number" inputMode="numeric" min={1} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="e.g. 8251" autoFocus />
                </Field>
                <Field label="Paid by">
                    <Pills options={MODES} value={mode} onChange={setMode} render={(m) => MODE_LABELS[m]} />
                </Field>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Field label="Paid on"><input className={inputCls} type="date" max={todayIso()} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
                    <Field label="Reference / UTR" hint="Optional"><input className={inputCls} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="UPI ref, cheque no…" /></Field>
                </div>
                <Field label="Note" hint="Optional"><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything to remember" /></Field>

                {preview && preview.allocations.length > 0 && (
                    <div className="rounded-xl border border-blue-100 bg-blue-50/50 p-3 text-sm">
                        <p className="font-semibold text-[#0047AB]">Goes to the oldest EMIs first</p>
                        <ul className="mt-1.5 space-y-1 text-gray-700">
                            {preview.allocations.map((a) => (
                                <li key={a.installment_id} className="flex justify-between"><span>EMI #{a.seq}</span><span className="font-medium">{money(a.amount)}{a.remaining_after > 0 ? <span className="text-gray-500"> · {money(a.remaining_after)} still due</span> : <span className="text-emerald-700"> · paid</span>}</span></li>
                            ))}
                        </ul>
                        {preview.leftover > 0 && <p className="mt-2 text-xs text-amber-700">{money(preview.leftover)} is more than what is outstanding — the extra will be refused.</p>}
                        <p className="mt-2 text-xs text-gray-500">Outstanding after this: {money(preview.outstanding_after)} · paid on {fmtDate(paidOn)}</p>
                    </div>
                )}
                {err && <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
                <p className="text-xs text-gray-400">You can edit the mode, reference or date for 48 hours. After that, ask iTarang.</p>
            </div>
        </Modal>
    );
}
