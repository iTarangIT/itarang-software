'use client';

/** Other Finance Phase 3 — wallet page extras: auto-recharge mandate + monthly statements with GST. */
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { FileText, Repeat, ShieldCheck, Trash2 } from 'lucide-react';
import { api, Btn, Card, Field, fmtDateTime, inputCls, money, OfApiError, useOtherFinance } from './shared';

type AutoRecharge = { enabled: boolean; threshold: number | null; amount: number | null; status: 'none' | 'pending' | 'registered' | 'failed'; mandate_ref: string | null; last_fired_at: string | null; available: boolean };
type Checkout = { checkout: { order_id: string; key_id: string; customer_id: string; amount: number; currency: string }; mandate_ref: string; name: string };

function loadCheckout(): Promise<boolean> {
    return new Promise((res) => {
        if (typeof window === 'undefined') return res(false);
        if ((window as unknown as { Razorpay?: unknown }).Razorpay) return res(true);
        const s = document.createElement('script'); s.src = 'https://checkout.razorpay.com/v1/checkout.js'; s.onload = () => res(true); s.onerror = () => res(false); document.body.appendChild(s);
    });
}

export function AutoRechargeCard({ rechargeMin }: { rechargeMin: number }) {
    const { data, error, reload } = useOtherFinance<AutoRecharge>('/api/dealer/other-finance/wallet/auto-recharge');
    const [enabled, setEnabled] = useState(false);
    const [threshold, setThreshold] = useState('');
    const [amount, setAmount] = useState('');
    const [busy, setBusy] = useState<string | null>(null);
    useEffect(() => { if (data) { setEnabled(data.enabled); setThreshold(data.threshold?.toString() ?? '500'); setAmount(data.amount?.toString() ?? '2000'); } }, [data]);

    const save = useCallback(async () => {
        setBusy('save');
        try { await api('/api/dealer/other-finance/wallet/auto-recharge', { method: 'PUT', json: { enabled, threshold: Number(threshold) || null, amount: Number(amount) || null } }); toast.success(enabled ? 'Auto-recharge rule saved' : 'Auto-recharge switched off'); reload(); }
        catch (e) { toast.error(e instanceof OfApiError ? e.message : 'Could not save'); } finally { setBusy(null); }
    }, [enabled, threshold, amount, reload]);

    const register = useCallback(async () => {
        setBusy('register');
        try {
            const r = await api<Checkout>('/api/dealer/other-finance/wallet/auto-recharge/register', { method: 'POST' });
            if (!(await loadCheckout())) throw new Error('Could not load the payment window.');
            const w = window as unknown as { Razorpay: new (o: Record<string, unknown>) => { open: () => void } };
            new w.Razorpay({
                key: r.checkout.key_id, order_id: r.checkout.order_id, customer_id: r.checkout.customer_id, recurring: '1', amount: r.checkout.amount, currency: r.checkout.currency || 'INR',
                name: 'iTarang · Other/Self Finance', description: `Auto-recharge mandate · ${r.name}`, theme: { color: '#0047AB' }, modal: { ondismiss: () => setBusy(null) },
                handler: async (resp: { razorpay_payment_id?: string; razorpay_order_id?: string; razorpay_signature?: string }) => {
                    try { await api('/api/dealer/other-finance/wallet/auto-recharge/confirm', { method: 'POST', json: resp }); toast.success('Mandate registered — the wallet will top itself up'); reload(); }
                    catch (e) { toast.error(e instanceof OfApiError ? e.message : 'Mandate made but not yet confirmed — the bank callback will complete it.'); } finally { setBusy(null); }
                },
            }).open();
        } catch (e) { setBusy(null); toast.error(e instanceof OfApiError ? e.message : e instanceof Error ? e.message : 'Could not start the mandate'); }
    }, [reload]);

    const remove = useCallback(async () => {
        if (!confirm('Remove the auto-recharge mandate? The wallet will no longer top itself up.')) return;
        setBusy('remove');
        try { await api('/api/dealer/other-finance/wallet/auto-recharge', { method: 'DELETE' }); toast.success('Mandate removed'); reload(); }
        catch (e) { toast.error(e instanceof OfApiError ? e.message : 'Could not remove'); } finally { setBusy(null); }
    }, [reload]);

    return (
        <Card className="p-6">
            <div className="flex items-start justify-between gap-3">
                <div><h2 className="flex items-center gap-2 text-base font-bold text-gray-900"><Repeat className="h-5 w-5 text-[#0047AB]" /> Auto-recharge</h2><p className="mt-0.5 text-sm text-gray-500">When the balance drops below a threshold, iTarang debits a fixed amount from your bank mandate so files never wait.</p></div>
                {data && <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${data.status === 'registered' ? 'bg-emerald-50 text-emerald-700' : data.status === 'pending' ? 'bg-amber-50 text-amber-700' : data.status === 'failed' ? 'bg-rose-50 text-rose-700' : 'bg-gray-100 text-gray-600'}`}>{data.status === 'registered' ? 'Mandate active' : data.status === 'pending' ? 'Mandate pending' : data.status === 'failed' ? 'Mandate failed' : 'No mandate'}</span>}
            </div>
            {error && !data && <p className="mt-3 text-sm text-rose-600">{error.message}</p>}
            {data && (
                <div className="mt-4 space-y-4">
                    <label className="flex cursor-pointer items-center gap-3 text-sm"><input type="checkbox" className="h-4 w-4 accent-[#0047AB]" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /><span className="font-semibold text-gray-800">Recharge automatically</span></label>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="When balance falls below" hint="e.g. the cost of 5 files"><input className={inputCls} type="number" min={0} value={threshold} onChange={(e) => setThreshold(e.target.value)} disabled={!enabled} /></Field>
                        <Field label="Recharge by" hint={`Minimum ${money(rechargeMin)}`}><input className={inputCls} type="number" min={rechargeMin} value={amount} onChange={(e) => setAmount(e.target.value)} disabled={!enabled} /></Field>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <Btn size="sm" onClick={save} loading={busy === 'save'}>Save rule</Btn>
                        {data.status !== 'registered' && <Btn size="sm" variant="secondary" onClick={register} loading={busy === 'register'} disabled={!data.available} title={data.available ? undefined : 'Online payments are not configured on this server'}><ShieldCheck className="h-4 w-4" /> Set up bank mandate</Btn>}
                        {data.status !== 'none' && <Btn size="sm" variant="ghost" onClick={remove} loading={busy === 'remove'} className="text-rose-600 hover:bg-rose-50"><Trash2 className="h-4 w-4" /> Remove mandate</Btn>}
                        {data.last_fired_at && <span className="text-xs text-gray-500">Last auto-recharge {fmtDateTime(data.last_fired_at)}</span>}
                    </div>
                    {enabled && data.status !== 'registered' && <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">The rule is saved but nothing is debited until the bank mandate is registered.</p>}
                </div>
            )}
        </Card>
    );
}

type StatementData = { months: Array<{ month: string; label: string; lines: number }>; statement: { month: string; label: string; lines: Array<{ date: string; kind: string; charge_type: string | null; description: string; amount: number; plan_id: string | null }>; totals: { by_type: Record<string, { count: number; amount: number }>; charges: number; refunds: number; taxable: number; gst_pct: number; gst_amount: number; total: number; recharges: number; files_charged: number }; opening_balance: number; closing_balance: number } };

export function StatementsCard({ initialMonth }: { initialMonth?: string | null }) {
    const [month, setMonth] = useState<string>(initialMonth ?? '');
    const { data, error, loading } = useOtherFinance<StatementData>(`/api/dealer/other-finance/statements${month ? `?month=${month}` : ''}`, [month]);
    const st = data?.statement;
    return (
        <Card className="p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div><h2 className="flex items-center gap-2 text-base font-bold text-gray-900"><FileText className="h-5 w-5 text-[#0047AB]" /> Monthly statement</h2><p className="mt-0.5 text-sm text-gray-500">Charges of the month with GST, for your accounts. Recharges are prepaid and not taxed here.</p></div>
                <div className="flex items-center gap-2">
                    <select className="h-10 rounded-xl border-2 border-gray-100 px-3 text-sm font-medium outline-none focus:border-[#0047AB]" value={st?.month ?? month} onChange={(e) => setMonth(e.target.value)}>
                        {(data?.months ?? []).map((m) => <option key={m.month} value={m.month}>{m.label}</option>)}
                        {data && !data.months.some((m) => m.month === data.statement.month) && <option value={data.statement.month}>{data.statement.label}</option>}
                    </select>
                    {st && <a href={`/api/dealer/other-finance/statements/${st.month}/pdf`} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#0047AB] px-3 text-sm font-semibold text-white hover:bg-[#003a8c]">PDF</a>}
                </div>
            </div>
            {error && !data && <p className="mt-3 text-sm text-rose-600">{error.message}</p>}
            {loading && !data && <p className="mt-3 text-sm text-gray-500">Loading…</p>}
            {st && (
                <div className="mt-4 grid gap-3 sm:grid-cols-4">
                    <Mini label="Opening" value={money(st.opening_balance)} />
                    <Mini label="Recharges" value={money(st.totals.recharges)} tone="emerald" />
                    <Mini label={`Charges + GST ${st.totals.gst_pct}%`} value={money(st.totals.total)} sub={`${money(st.totals.taxable)} + ${money(st.totals.gst_amount)} GST · ${st.totals.files_charged} file${st.totals.files_charged === 1 ? '' : 's'}`} tone="blue" />
                    <Mini label="Closing" value={money(st.closing_balance)} />
                </div>
            )}
            {st && st.lines.length === 0 && <p className="mt-3 text-sm text-gray-500">No wallet activity in {st.label}.</p>}
        </Card>
    );
}
function Mini({ label, value, sub, tone = 'gray' }: { label: string; value: string; sub?: string; tone?: 'gray' | 'emerald' | 'blue' }) {
    const t = { gray: 'bg-gray-50 text-gray-900', emerald: 'bg-emerald-50 text-emerald-800', blue: 'bg-blue-50 text-[#0047AB]' }[tone];
    return <div className={`rounded-2xl p-3 ${t}`}><p className="text-[11px] font-semibold uppercase tracking-wide opacity-70">{label}</p><p className="mt-1 text-lg font-bold">{value}</p>{sub && <p className="text-[11px] opacity-80">{sub}</p>}</div>;
}
