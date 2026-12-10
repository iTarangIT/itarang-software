'use client';

/** Other Finance — wallet & statement: balance, recharge (Checkout), ledger, CSV. */
import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { ArrowDownLeft, ArrowUpRight, BadgeIndianRupee, Download, Wallet } from 'lucide-react';
import Link from 'next/link';
import { api, Btn, Card, EmptyState, ErrorBox, fmtDateTime, inputCls, KIND_LABELS, money, OfApiError, PageSkeleton, Pills, useOtherFinance, type Prices, type WalletSummary } from '../_components/shared';
import { PricingCard } from '../_components/PricingCard';
import { AutoRechargeCard, StatementsCard } from '../_components/WalletExtras';

type Ledger = { id: string; kind: string; charge_type: string | null; description: string | null; amount: string; balance_after: string; plan_id: string | null; lead_id: string | null; provider_event_id: string | null; reason: string | null; created_at: string };
type Data = { wallet: WalletSummary; prices: Prices; ledger: Ledger[]; month: string | null };
type Order = { order_id: string; key_id: string; amount: number; currency: string; amount_rupees: number; name: string; description: string };

const CHIPS = [500, 1000, 2000, 5000] as const;

function loadCheckout(): Promise<boolean> {
    return new Promise((resolve) => {
        if (typeof window === 'undefined') return resolve(false);
        const w = window as unknown as { Razorpay?: unknown };
        if (w.Razorpay) return resolve(true);
        const src = 'https://checkout.razorpay.com/v1/checkout.js';
        const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
        if (existing) { existing.addEventListener('load', () => resolve(true)); existing.addEventListener('error', () => resolve(false)); return; }
        const s = document.createElement('script'); s.src = src; s.onload = () => resolve(true); s.onerror = () => resolve(false); document.body.appendChild(s);
    });
}

export default function WalletPage() {
    const [month, setMonth] = useState<string>('');
    const path = `/api/dealer/other-finance/wallet${month ? `?month=${month}` : ''}`;
    const { data, error, loading, reload } = useOtherFinance<Data>(path);
    const [pick, setPick] = useState<number | 'other'>(1000);
    const [other, setOther] = useState('');
    const [paying, setPaying] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);

    const amount = pick === 'other' ? Number(other) : pick;

    const recharge = useCallback(async () => {
        if (!data) return;
        if (!(amount >= data.prices.recharge_min)) { toast.error(`Minimum recharge is ${money(data.prices.recharge_min)}`); return; }
        setPaying(true); setNotice(null);
        try {
            const order = await api<Order>('/api/dealer/other-finance/wallet/recharge', { method: 'POST', json: { amount } });
            const ok = await loadCheckout();
            if (!ok) throw new Error('Could not load the payment window. Check your connection and try again.');
            const w = window as unknown as { Razorpay: new (o: Record<string, unknown>) => { open: () => void } };
            const rzp = new w.Razorpay({
                key: order.key_id, order_id: order.order_id, amount: order.amount, currency: order.currency || 'INR',
                name: order.name, description: order.description, theme: { color: '#0047AB' },
                modal: { ondismiss: () => setPaying(false) },
                handler: async (resp: { razorpay_payment_id?: string; razorpay_order_id?: string; razorpay_signature?: string }) => {
                    try {
                        const r = await api<{ credited: boolean; idempotent: boolean; advanced: number; wallet: WalletSummary }>('/api/dealer/other-finance/wallet/recharge/confirm', {
                            method: 'POST', json: { order_id: resp.razorpay_order_id, payment_id: resp.razorpay_payment_id, signature: resp.razorpay_signature, amount: order.amount_rupees },
                        });
                        toast.success(`${money(order.amount_rupees)} added · balance ${money(r.wallet.balance)}${r.advanced ? ` · ${r.advanced} waiting file${r.advanced === 1 ? '' : 's'} moved on` : ''}`);
                        reload();
                    } catch (e) {
                        toast.error(e instanceof OfApiError ? e.message : 'Payment made but not yet confirmed — it will be credited by the bank callback shortly.');
                    } finally { setPaying(false); }
                },
            });
            rzp.open();
        } catch (e) {
            setPaying(false);
            if (e instanceof OfApiError && e.code === 'checkout_unavailable') setNotice(e.message);
            else toast.error(e instanceof Error ? e.message : 'Could not start the recharge');
        }
    }, [amount, data, reload]);

    if (loading && !data) return <PageSkeleton />;
    if (error && !data) return <ErrorBox error={error} retry={reload} />;
    if (!data) return null;
    const w = data.wallet;

    return (
        <div className="space-y-6">
            <div>
                <nav className="text-xs text-gray-400"><Link href="/dealer-portal/other-finance" className="hover:text-[#0047AB]">Other/Self Finance</Link> / Wallet</nav>
                <h1 className="mt-1 text-2xl font-bold text-gray-900">Wallet & statement</h1>
                <p className="mt-1 text-sm text-gray-500">One complete file costs {money(data.prices.per_file)} — see Pricing below for what is charged when.</p>
            </div>

            <PricingCard onChanged={reload} />

            <div className="grid gap-6 lg:grid-cols-5">
                {/* Balance */}
                <div className={`relative overflow-hidden rounded-2xl p-6 text-white shadow-lg lg:col-span-2 ${w.low ? 'bg-gradient-to-br from-amber-500 to-orange-600' : 'bg-gradient-to-br from-[#0047AB] to-[#1D4ED8]'}`}>
                    <div className="pointer-events-none absolute -right-8 -top-8 h-40 w-40 rounded-full bg-white/10" />
                    <p className="flex items-center gap-2 text-sm font-medium text-white/80"><Wallet className="h-4 w-4" /> Balance</p>
                    <p className="mt-1 text-4xl font-extrabold tracking-tight">{money(w.balance)}</p>
                    <p className="mt-2 text-sm text-white/85">Covers <b className="text-white">{Number.isFinite(w.files_left) ? w.files_left : '∞'}</b> more file{w.files_left === 1 ? '' : 's'} at {money(data.prices.per_file)} each</p>
                    {w.low && <p className="mt-3 inline-flex rounded-full bg-white/20 px-3 py-1 text-xs font-semibold">⚠ Low balance — files wait for a recharge</p>}
                    <p className="mt-4 text-xs text-white/70">Last recharge: {w.last_recharge ? `${money(w.last_recharge.amount)} on ${fmtDateTime(w.last_recharge.at)}` : 'none yet'}</p>
                </div>

                {/* Recharge */}
                <Card className="p-6 lg:col-span-3">
                    <h2 className="flex items-center gap-2 text-base font-bold text-gray-900"><BadgeIndianRupee className="h-5 w-5 text-[#0047AB]" /> Recharge</h2>
                    <p className="mt-1 text-sm text-gray-500">Pay by UPI, card or net banking. The balance updates the moment the payment succeeds.</p>
                    <div className="mt-4">
                        <Pills options={[...CHIPS, 'other'] as const} value={pick} onChange={(v) => setPick(v)} render={(v) => (v === 'other' ? 'Other' : money(v))} />
                    </div>
                    {pick === 'other' && (
                        <input className={`${inputCls} mt-3 max-w-xs`} type="number" min={data.prices.recharge_min} step={100} placeholder={`Amount (min ${money(data.prices.recharge_min)})`} value={other} onChange={(e) => setOther(e.target.value)} />
                    )}
                    <div className="mt-4 flex flex-wrap items-center gap-3">
                        <Btn onClick={recharge} loading={paying} disabled={!(amount >= data.prices.recharge_min)}>Pay {amount > 0 ? money(amount) : ''}</Btn>
                        <span className="text-xs text-gray-400">{amount > 0 && data.prices.per_file > 0 ? `≈ ${Math.floor(amount / data.prices.per_file)} more files` : `Minimum ${money(data.prices.recharge_min)}`}</span>
                    </div>
                    {notice && <p className="mt-4 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">{notice}</p>}
                </Card>
            </div>

            {/* Ledger */}
            {/* Phase 3 — auto-recharge + monthly statement */}
            <div className="grid gap-6 lg:grid-cols-2">
                <AutoRechargeCard rechargeMin={data.prices.recharge_min} />
                <StatementsCard />
            </div>

            <Card>
                <div className="flex flex-col gap-3 border-b border-gray-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                    <h2 className="text-base font-bold text-gray-900">Statement</h2>
                    <div className="flex items-center gap-2">
                        <input type="month" className="h-10 rounded-xl border-2 border-gray-100 px-3 text-sm font-medium outline-none focus:border-[#0047AB]" value={month} onChange={(e) => setMonth(e.target.value)} />
                        {month && <button onClick={() => setMonth('')} className="text-xs font-semibold text-gray-500 hover:text-gray-800">Clear</button>}
                        <a href={`${path}${path.includes('?') ? '&' : '?'}format=csv`} className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50"><Download className="h-4 w-4" /> CSV</a>
                    </div>
                </div>
                {data.ledger.length === 0 ? (
                    <EmptyState title="No transactions yet" body={month ? 'Nothing in this month.' : 'Your first recharge will appear here.'} />
                ) : (
                    <>
                        <div className="hidden md:block overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500"><tr><th className="px-5 py-3">Date</th><th className="px-3 py-3">Type</th><th className="px-3 py-3">Description</th><th className="px-3 py-3 text-right">Amount</th><th className="px-3 py-3 text-right">Balance after</th><th className="px-3 py-3">File</th></tr></thead>
                                <tbody className="divide-y divide-gray-50">
                                    {data.ledger.map((l) => {
                                        const amt = Number(l.amount);
                                        return (
                                            <tr key={l.id} className="hover:bg-gray-50/60">
                                                <td className="px-5 py-3 whitespace-nowrap text-gray-600">{fmtDateTime(l.created_at)}</td>
                                                <td className="px-3 py-3"><span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${amt >= 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-100 text-gray-700'}`}>{amt >= 0 ? <ArrowDownLeft className="h-3 w-3" /> : <ArrowUpRight className="h-3 w-3" />}{KIND_LABELS[l.kind] ?? l.kind}{l.charge_type ? ` · ${l.charge_type}` : ''}</span></td>
                                                <td className="px-3 py-3 text-gray-700">{l.description ?? l.reason ?? '—'}</td>
                                                <td className={`px-3 py-3 text-right font-semibold ${amt >= 0 ? 'text-emerald-700' : 'text-gray-900'}`}>{amt >= 0 ? '+' : '−'}{money(Math.abs(amt))}</td>
                                                <td className="px-3 py-3 text-right text-gray-600">{money(l.balance_after)}</td>
                                                <td className="px-3 py-3">{l.plan_id ? <Link href={`/dealer-portal/other-finance/${l.plan_id}`} className="text-xs font-semibold text-[#0047AB]">Open file</Link> : <span className="text-gray-300">—</span>}</td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                        <div className="divide-y divide-gray-100 md:hidden">
                            {data.ledger.map((l) => {
                                const amt = Number(l.amount);
                                return (
                                    <div key={l.id} className="px-5 py-3">
                                        <div className="flex items-start justify-between gap-3"><div><p className="text-sm font-semibold text-gray-900">{KIND_LABELS[l.kind] ?? l.kind}{l.charge_type ? ` · ${l.charge_type}` : ''}</p><p className="text-xs text-gray-500">{l.description ?? l.reason ?? ''}</p></div><p className={`text-sm font-bold ${amt >= 0 ? 'text-emerald-700' : 'text-gray-900'}`}>{amt >= 0 ? '+' : '−'}{money(Math.abs(amt))}</p></div>
                                        <div className="mt-1 flex justify-between text-[11px] text-gray-400"><span>{fmtDateTime(l.created_at)}</span><span>Balance {money(l.balance_after)}</span></div>
                                    </div>
                                );
                            })}
                        </div>
                    </>
                )}
            </Card>
        </div>
    );
}
