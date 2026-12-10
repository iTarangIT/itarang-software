'use client';

/** Record an EMI payment on an Other Finance file — shared by the file page and Collections. */
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { api, Btn, Field, inputCls, Modal, money, OfApiError, Pills, MODE_LABELS, todayIso, fmtDate } from './shared';

const MODES = ['cash', 'upi', 'bank_transfer', 'cheque', 'qr'] as const;

type DuplicateOf = { message: string; id?: string; amount?: number; paid_on?: string; mode?: string; reference?: string | null; recorded_by_name?: string | null; channel?: string | null };

type Preview = { allocations: Array<{ installment_id: string; seq: number; amount: number; after: 'paid' | 'partial'; remaining_after: number }>; leftover: number; outstanding_after: number; summary: string };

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
    /** 409 possible_duplicate — the earlier payment it looks like; Record again sends confirm_duplicate. */
    const [dup, setDup] = useState<DuplicateOf | null>(null);

    useEffect(() => {
        if (open) { setAmount(suggestedAmount ? String(Math.round(suggestedAmount)) : ''); setMode('upi'); setPaidOn(todayIso()); setReference(''); setNote(''); setErr(null); setPreview(null); setDup(null); }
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

    // Any change to what is being recorded clears the duplicate warning.
    useEffect(() => { setDup(null); }, [amount, paidOn, reference]);

    async function save(confirmDuplicate = false) {
        const n = Number(amount);
        if (!(n > 0)) { setErr('Enter the amount received.'); return; }
        setSaving(true); setErr(null);
        try {
            await api(`/api/dealer/other-finance/files/${planId}/payments`, { method: 'POST', json: { amount: n, mode, paid_on: paidOn, reference: reference || null, note: note || null, confirm_duplicate: confirmDuplicate || undefined } });
            toast.success(`${money(n)} recorded${customer ? ` for ${customer}` : ''}`);
            onRecorded?.(); onClose();
        } catch (e) {
            if (e instanceof OfApiError && e.code === 'possible_duplicate') {
                setDup({ message: e.message, ...((e.extra as unknown as { duplicate_of?: Omit<DuplicateOf, 'message'> }).duplicate_of ?? {}) } as DuplicateOf);
            } else {
                setErr(e instanceof OfApiError ? e.message : 'Could not record the payment');
            }
        } finally { setSaving(false); }
    }

    return (
        <Modal open={open} onClose={onClose} title={`Record payment${fileNo ? ` · ${fileNo}` : ''}`}
            footer={<><Btn variant="secondary" onClick={onClose}>Cancel</Btn>{dup ? <Btn onClick={() => save(true)} loading={saving}><AlertTriangle className="h-4 w-4" /> Record anyway</Btn> : <Btn onClick={() => save()} loading={saving}><CheckCircle2 className="h-4 w-4" /> Record {Number(amount) > 0 ? money(amount) : ''}</Btn>}</>}>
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
                {dup && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                        <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle className="h-4 w-4" /> Possible duplicate</p>
                        <p className="mt-1">{dup.message}</p>
                        {dup.id && (
                            <p className="mt-1.5 text-xs text-amber-800">
                                Already recorded: {money(dup.amount ?? 0)} · {dup.mode ? MODE_LABELS[dup.mode] ?? dup.mode : ''} · paid {dup.paid_on ? fmtDate(dup.paid_on) : '—'}{dup.reference ? ` · ref ${dup.reference}` : ''}{dup.recorded_by_name ? ` · by ${dup.recorded_by_name}` : ''}{dup.channel === 'whatsapp' ? ' (WhatsApp)' : ''}
                            </p>
                        )}
                        <p className="mt-1.5 text-xs">Check with the customer. Tap <b>Record anyway</b> only if this is a separate payment.</p>
                    </div>
                )}
                {err && <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
                <p className="text-xs text-gray-400">You can edit the mode, reference or date for 48 hours. After that, ask iTarang.</p>
            </div>
        </Modal>
    );
}
