'use client';

/**
 * Other Finance — collections: week / month / overdue / paid.
 * Kartik review (10 Dec): Mon–Sun week picker, Due · Collected · Pending tiles, CSV download.
 */
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Phone, Receipt } from 'lucide-react';
import { addDaysIso, istDate, monthEnd, weekWindow } from '@/lib/other-finance/collections-rules';
import { AgedChip, Btn, Card, EmptyState, ErrorBox, fmtDate, money, PageSkeleton, useOtherFinance } from '../_components/shared';
import RecordPaymentModal from '../_components/RecordPaymentModal';

type Row = { installment_id: string; plan_id: string; file_no: string; lead_id: string; customer: string; phone: string | null; seq: number; total_seq: number; due_date: string; amount: number; paid?: number; remaining: number; status: string; label: string; overdue_days: number; paid_at: string | null; payments_count?: number; last_payment?: { paid_on: string; amount: number; mode: string; reference: string | null } | null };
type Summary = { from: string; to: string; due: number; due_count: number; collected: number; pending: number; overdue_before: number; days: Array<{ date: string; due: number; collected: number; pending: number }> };
type Data = { view: string; rows: Row[]; totals: { count: number; amount: number }; summary?: Summary };

const monthWindow = (iso: string) => ({ from: `${iso.slice(0, 7)}-01`, to: monthEnd(iso) });
const shortDay = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

const VIEWS = [
    { id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }, { id: 'overdue', label: 'Overdue' }, { id: 'paid', label: 'Paid' },
] as const;

function CollectionsInner() {
    const sp = useSearchParams();
    const initial = (sp.get('view') as (typeof VIEWS)[number]['id'] | null) ?? 'week';
    const [view, setView] = useState<(typeof VIEWS)[number]['id']>(VIEWS.some((v) => v.id === initial) ? initial : 'week');
    // The week (or month) the page looks at; arrows move it. Overdue ignores it.
    const [anchor, setAnchor] = useState(() => istDate());
    const win = view === 'month' ? monthWindow(anchor) : weekWindow(anchor);
    const ranged = view !== 'overdue';
    const qs = `view=${view}${ranged ? `&from=${win.from}&to=${win.to}` : ''}`;
    const { data, error, loading, reload } = useOtherFinance<Data>(`/api/dealer/other-finance/collections?${qs}`);
    const step = (dir: -1 | 1) => setAnchor((a) => (view === 'month' ? addDaysIso(`${a.slice(0, 7)}-15`, dir * 30) : addDaysIso(a, dir * 7)));
    const isCurrent = ranged && istDate() >= win.from && istDate() <= win.to;
    const periodLabel = view === 'month'
        ? new Date(win.from + 'T00:00:00Z').toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
        : `${fmtDate(win.from)} – ${fmtDate(win.to)}`;
    const [rec, setRec] = useState<Row | null>(null);

    return (
        <div className="space-y-6">
            <div>
                <nav className="text-xs text-gray-400"><Link href="/dealer-portal/other-finance" className="hover:text-[#0047AB]">Other/Self Finance</Link> / Collections</nav>
                <h1 className="mt-1 text-2xl font-bold text-gray-900">Collections</h1>
                <p className="mt-1 text-sm text-gray-500">Who owes what, and when. Tap Record when a customer pays.</p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-1.5">
                    {VIEWS.map((v) => (
                        <button key={v.id} onClick={() => setView(v.id)} className={`rounded-full px-4 py-2 text-sm font-semibold transition ${view === v.id ? 'bg-[#0047AB] text-white shadow-sm' : 'bg-white text-gray-600 ring-1 ring-gray-200 hover:bg-gray-50'}`}>{v.label}</button>
                    ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {ranged && (
                        <div className="flex items-center gap-1 rounded-full bg-white px-1 py-1 ring-1 ring-gray-200">
                            <button type="button" onClick={() => step(-1)} className="rounded-full p-1.5 text-gray-600 hover:bg-gray-100" aria-label="Previous"><ChevronLeft className="h-4 w-4" /></button>
                            <span className="min-w-[10rem] text-center text-sm font-semibold text-gray-800">{periodLabel}</span>
                            <button type="button" onClick={() => step(1)} className="rounded-full p-1.5 text-gray-600 hover:bg-gray-100" aria-label="Next"><ChevronRight className="h-4 w-4" /></button>
                            {!isCurrent && <button type="button" onClick={() => setAnchor(istDate())} className="rounded-full px-2.5 py-1 text-xs font-semibold text-[#0047AB] hover:bg-blue-50">Today</button>}
                        </div>
                    )}
                    <a href={`/api/dealer/other-finance/collections/export?view=${view}&from=${win.from}&to=${win.to}`} className="inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-sm font-semibold text-gray-700 ring-1 ring-gray-200 hover:bg-gray-50"><Download className="h-4 w-4" /> Download CSV</a>
                </div>
            </div>

            {loading && !data ? <PageSkeleton /> : error && !data ? <ErrorBox error={error} retry={reload} /> : data && (
                <>
                    {data.summary && (
                        <div className="grid gap-3 sm:grid-cols-3">
                            <div className="rounded-2xl bg-blue-50 px-5 py-4 text-[#0047AB]"><p className="text-xs font-semibold uppercase tracking-wide">Due in {view === 'month' ? 'this month' : 'this week'}</p><p className="mt-1 text-2xl font-extrabold">{money(data.summary.due)}</p><p className="text-xs opacity-80">{data.summary.due_count} EMI{data.summary.due_count === 1 ? '' : 's'} · {fmtDate(data.summary.from)} – {fmtDate(data.summary.to)}</p></div>
                            <div className="rounded-2xl bg-emerald-50 px-5 py-4 text-emerald-900"><p className="text-xs font-semibold uppercase tracking-wide">Collected</p><p className="mt-1 text-2xl font-extrabold">{money(data.summary.collected)}</p><p className="text-xs opacity-80">Payments received in the period</p></div>
                            <div className="rounded-2xl bg-amber-50 px-5 py-4 text-amber-900"><p className="text-xs font-semibold uppercase tracking-wide">Pending</p><p className="mt-1 text-2xl font-extrabold">{money(data.summary.pending)}</p><p className="text-xs opacity-80">{data.summary.overdue_before > 0 ? `+ ${money(data.summary.overdue_before)} overdue from before` : 'Still to collect on these EMIs'}</p></div>
                        </div>
                    )}
                    {data.summary && view !== 'month' && view !== 'overdue' && data.summary.days.length <= 7 && (
                        <Card>
                            <div className="overflow-x-auto"><div className="grid min-w-[560px] grid-cols-7 divide-x divide-gray-100 text-center text-xs">
                                {data.summary.days.map((d) => (
                                    <div key={d.date} className={`px-1 py-3 ${d.date === istDate() ? 'bg-blue-50/60' : ''}`}>
                                        <p className="font-semibold text-gray-700">{shortDay(d.date)}</p>
                                        <p className="mt-1 text-gray-500">Due {d.due ? money(d.due) : '—'}</p>
                                        <p className="text-emerald-700">In {d.collected ? money(d.collected) : '—'}</p>
                                        {d.pending > 0 && <p className="text-amber-700">Left {money(d.pending)}</p>}
                                    </div>
                                ))}
                            </div></div>
                        </Card>
                    )}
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
                                                        {view !== 'paid' && r.remaining > 0 && <Btn size="sm" onClick={() => setRec(r)}><Receipt className="h-3.5 w-3.5" /> Record</Btn>}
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
                                                <div className="flex gap-2">{r.phone && <a href={`tel:${r.phone}`} className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-semibold text-gray-700"><Phone className="h-3.5 w-3.5" /></a>}{view !== 'paid' && r.remaining > 0 && <Btn size="sm" onClick={() => setRec(r)}>Record</Btn>}</div>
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
