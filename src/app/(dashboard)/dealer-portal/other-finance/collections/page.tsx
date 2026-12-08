'use client';

/** Other Finance — collections: this week / this month / overdue / paid. */
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Phone, Receipt } from 'lucide-react';
import { AgedChip, Btn, Card, EmptyState, ErrorBox, fmtDate, money, PageSkeleton, useOtherFinance } from '../_components/shared';
import RecordPaymentModal from '../_components/RecordPaymentModal';

type Row = { installment_id: string; plan_id: string; file_no: string; lead_id: string; customer: string; phone: string | null; seq: number; total_seq: number; due_date: string; amount: number; remaining: number; status: string; label: string; overdue_days: number; paid_at: string | null };
type Data = { view: string; rows: Row[]; totals: { count: number; amount: number } };

const VIEWS = [
    { id: 'week', label: 'This week' }, { id: 'month', label: 'This month' }, { id: 'overdue', label: 'Overdue' }, { id: 'paid', label: 'Paid' },
] as const;

function CollectionsInner() {
    const sp = useSearchParams();
    const initial = (sp.get('view') as (typeof VIEWS)[number]['id'] | null) ?? 'week';
    const [view, setView] = useState<(typeof VIEWS)[number]['id']>(VIEWS.some((v) => v.id === initial) ? initial : 'week');
    const { data, error, loading, reload } = useOtherFinance<Data>(`/api/dealer/other-finance/collections?view=${view}`);
    const [rec, setRec] = useState<Row | null>(null);

    return (
        <div className="space-y-6">
            <div>
                <nav className="text-xs text-gray-400"><Link href="/dealer-portal/other-finance" className="hover:text-[#0047AB]">Other/Self Finance</Link> / Collections</nav>
                <h1 className="mt-1 text-2xl font-bold text-gray-900">Collections</h1>
                <p className="mt-1 text-sm text-gray-500">Who owes what, and when. Tap Record when a customer pays.</p>
            </div>

            <div className="flex flex-wrap gap-1.5">
                {VIEWS.map((v) => (
                    <button key={v.id} onClick={() => setView(v.id)} className={`rounded-full px-4 py-2 text-sm font-semibold transition ${view === v.id ? 'bg-[#0047AB] text-white shadow-sm' : 'bg-white text-gray-600 ring-1 ring-gray-200 hover:bg-gray-50'}`}>{v.label}</button>
                ))}
            </div>

            {loading && !data ? <PageSkeleton /> : error && !data ? <ErrorBox error={error} retry={reload} /> : data && (
                <>
                    <div className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl px-5 py-4 ${view === 'overdue' ? 'bg-rose-50 text-rose-900' : view === 'paid' ? 'bg-emerald-50 text-emerald-900' : 'bg-blue-50 text-[#0047AB]'}`}>
                        <p className="text-sm font-semibold">{data.totals.count} EMI{data.totals.count === 1 ? '' : 's'} {view === 'paid' ? 'paid' : view === 'overdue' ? 'overdue' : 'due'}</p>
                        <p className="text-2xl font-extrabold">{money(data.totals.amount)}</p>
                    </div>

                    <Card>
                        {data.rows.length === 0 ? (
                            <EmptyState title={view === 'overdue' ? 'Nothing overdue 🎉' : view === 'paid' ? 'No payments recorded yet' : 'Nothing due in this period'} body={view === 'overdue' ? 'Every customer is up to date.' : undefined} />
                        ) : (
                            <>
                                <div className="hidden md:block overflow-x-auto">
                                    <table className="w-full text-sm">
                                        <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500"><tr><th className="px-5 py-3">Customer</th><th className="px-3 py-3">File</th><th className="px-3 py-3">EMI</th><th className="px-3 py-3">Due</th><th className="px-3 py-3 text-right">{view === 'paid' ? 'Amount' : 'Remaining'}</th><th className="px-3 py-3">Status</th><th className="px-3 py-3" /></tr></thead>
                                        <tbody className="divide-y divide-gray-50">
                                            {data.rows.map((r) => (
                                                <tr key={r.installment_id} className="hover:bg-blue-50/40">
                                                    <td className="px-5 py-3"><Link href={`/dealer-portal/other-finance/${r.plan_id}`} className="font-semibold text-gray-900 hover:text-[#0047AB]">{r.customer}</Link>{r.phone && <div className="text-xs text-gray-500">{r.phone}</div>}</td>
                                                    <td className="px-3 py-3 font-mono text-xs text-gray-600">{r.file_no}</td>
                                                    <td className="px-3 py-3 text-gray-700">#{r.seq} <span className="text-gray-400">of {r.total_seq}</span></td>
                                                    <td className="px-3 py-3 text-gray-700">{fmtDate(r.due_date)}{r.overdue_days > 0 && <div className="text-xs font-semibold text-rose-600">{r.overdue_days} days late</div>}</td>
                                                    <td className="px-3 py-3 text-right font-semibold text-gray-900">{money(view === 'paid' ? r.amount : r.remaining)}</td>
                                                    <td className="px-3 py-3"><AgedChip status={r.status} label={r.label} /></td>
                                                    <td className="px-3 py-3 text-right whitespace-nowrap">
                                                        {r.phone && <a href={`tel:${r.phone}`} className="mr-2 inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50"><Phone className="h-3.5 w-3.5" /> Call</a>}
                                                        {view !== 'paid' && <Btn size="sm" onClick={() => setRec(r)}><Receipt className="h-3.5 w-3.5" /> Record</Btn>}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                                <div className="divide-y divide-gray-100 md:hidden">
                                    {data.rows.map((r) => (
                                        <div key={r.installment_id} className="px-5 py-4">
                                            <div className="flex items-start justify-between gap-3">
                                                <div><Link href={`/dealer-portal/other-finance/${r.plan_id}`} className="font-semibold text-gray-900">{r.customer}</Link><p className="text-[11px] text-gray-400">{r.file_no} · EMI #{r.seq}/{r.total_seq}</p></div>
                                                <p className="text-base font-bold text-gray-900">{money(view === 'paid' ? r.amount : r.remaining)}</p>
                                            </div>
                                            <div className="mt-2 flex items-center justify-between gap-2"><div className="flex items-center gap-2 text-xs text-gray-600"><AgedChip status={r.status} label={r.label} /><span>{fmtDate(r.due_date)}</span></div>
                                                <div className="flex gap-2">{r.phone && <a href={`tel:${r.phone}`} className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-semibold text-gray-700"><Phone className="h-3.5 w-3.5" /></a>}{view !== 'paid' && <Btn size="sm" onClick={() => setRec(r)}>Record</Btn>}</div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </>
                        )}
                    </Card>
                </>
            )}

            <RecordPaymentModal open={!!rec} onClose={() => setRec(null)} planId={rec?.plan_id ?? ''} fileNo={rec?.file_no} customer={rec?.customer} suggestedAmount={rec?.remaining ?? null} onRecorded={reload} />
        </div>
    );
}

export default function CollectionsPage() {
    return <Suspense fallback={<PageSkeleton />}><CollectionsInner /></Suspense>;
}
