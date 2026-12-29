'use client';

/** Other Finance — dealer home: wallet card, tiles, every file. */
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { ArrowRight, BadgeIndianRupee, CalendarClock, ChevronRight, Download, FileText, Landmark, Phone, Search, ShieldCheck, Sparkles, TrendingUp, Wallet, X } from 'lucide-react';
import { istDate } from '@/lib/other-finance/collections-rules';
import { cityOptions, EMI_STATES, EMPTY_FILTERS, FILE_TABS, filterFiles, filterFilesExceptTab, filtersToQuery, inTab, type EmiState, type FileFilters } from '@/lib/other-finance/file-filters';
import { Btn, Card, EmptyState, ErrorBox, fmtDate, money, PageSkeleton, Progress, StatusChip, Tile, useOtherFinance, type FileRowView, type Prices, type WalletSummary } from './_components/shared';
import { ReceiptTestCard } from './_components/ReceiptTestCard';

type Summary = {
    wallet: WalletSummary; enabled: boolean; prices: Prices; dealer_code: string;
    tiles: { active: number; with_itarang: number; waiting_wallet: number; approved: number; due_week: number; due_week_amount: number; overdue: number; overdue_amount: number; collected_month: number };
    files: FileRowView[];
};

export default function OtherFinanceHome() {
    const { data, error, loading, reload } = useOtherFinance<Summary>('/api/dealer/other-finance/summary');
    const [filters, setFilters] = useState<FileFilters>(EMPTY_FILTERS);
    const set = (patch: Partial<FileFilters>) => setFilters((f) => ({ ...f, ...patch }));
    const today = istDate();

    const files = useMemo(() => (data ? filterFiles(data.files, filters, today) : []), [data, filters, today]);
    const beforeTab = useMemo(() => (data ? filterFilesExceptTab(data.files, filters, today) : []), [data, filters, today]);
    const cities = useMemo(() => (data ? cityOptions(data.files) : []), [data]);
    const narrowed = !!(filters.q.trim() || filters.emi || filters.city || filters.from || filters.to);
    const qs = filtersToQuery(filters);

    if (loading && !data) return <PageSkeleton />;
    if (error && !data) return <ErrorBox error={error} retry={reload} />;
    if (!data) return null;

    if (!data.enabled) {
        return (
            <div className="mx-auto max-w-xl pt-10">
                <Card className="overflow-hidden">
                    <div className="bg-gradient-to-br from-[#0047AB] to-[#1D4ED8] px-6 py-8 text-white">
                        <Landmark className="h-8 w-8 opacity-90" />
                        <h1 className="mt-3 text-2xl font-bold">Other/Self Finance</h1>
                        <p className="mt-1 text-sm text-blue-100">Finance your customers yourself — iTarang verifies them and keeps your EMI book.</p>
                    </div>
                    <div className="p-6 text-sm text-gray-600">
                        <p>Other/Self Finance is not switched on for your dealership yet. Ask your iTarang contact to enable it, and this page will show your wallet, files and collections.</p>
                        <Btn href="/dealer-portal" variant="secondary" className="mt-5">Back to dashboard</Btn>
                    </div>
                </Card>
            </div>
        );
    }

    const w = data.wallet;
    const counts = Object.fromEntries(FILE_TABS.map((t) => [t.id, beforeTab.filter((r) => inTab(r, t.id)).length]));
    const field = 'h-9 rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-700 focus:border-[#0047AB] focus:outline-none focus:ring-2 focus:ring-blue-100';

    return (
        <div className="space-y-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div>
                    <h1 className="text-2xl font-bold text-gray-900">Other/Self Finance</h1>
                    <p className="mt-1 text-sm text-gray-500">You finance the customer · iTarang verifies · EMIs tracked here.</p>
                </div>
                <div className="flex gap-2">
                    <Btn href="/dealer-portal/other-finance/collections" variant="secondary"><CalendarClock className="h-4 w-4" /> Collections</Btn>
                    <Btn href="/dealer-portal/leads/new"><Sparkles className="h-4 w-4" /> New lead</Btn>
                </div>
            </div>

            {/* Wallet card */}
            <div className={`relative overflow-hidden rounded-2xl p-6 text-white shadow-lg ${w.low ? 'bg-gradient-to-br from-amber-500 to-orange-600' : 'bg-gradient-to-br from-[#0047AB] to-[#1D4ED8]'}`}>
                <div className="pointer-events-none absolute -right-10 -top-10 h-48 w-48 rounded-full bg-white/10" />
                <div className="pointer-events-none absolute -bottom-16 right-24 h-40 w-40 rounded-full bg-white/10" />
                <div className="relative flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
                    <div>
                        <p className="flex items-center gap-2 text-sm font-medium text-white/80"><Wallet className="h-4 w-4" /> Wallet balance</p>
                        <p className="mt-1 text-4xl font-extrabold tracking-tight">{money(w.balance)}</p>
                        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm text-white/85">
                            <span><b className="text-white">{Number.isFinite(w.files_left) ? w.files_left : '∞'}</b> file{w.files_left === 1 ? '' : 's'} left</span>
                            <span>{money(data.prices.per_file)} per complete file <span className="text-white/60">({data.prices.charge_mode === 'full_file' ? 'one-time full payment' : 'step-by-step payments'})</span></span>
                            <span>Last recharge: {w.last_recharge ? `${money(w.last_recharge.amount)} · ${fmtDate(w.last_recharge.at)}` : 'none yet'}</span>
                        </div>
                        {w.low && <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-white/20 px-3 py-1 text-xs font-semibold">⚠ Running low — new files pause until you recharge</p>}
                    </div>
                    <div className="flex gap-2">
                        <Btn href="/dealer-portal/other-finance/wallet" variant="white"><BadgeIndianRupee className="h-4 w-4" /> Recharge</Btn>
                        <Btn href="/dealer-portal/other-finance/wallet" variant="ghost" className="text-white hover:bg-white/15"><FileText className="h-4 w-4" /> Statement</Btn>
                    </div>
                </div>
            </div>

            {/* Tiles */}
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <Tile icon={<TrendingUp className="h-5 w-5" />} label="Active plans" value={data.tiles.active} sub={`${money(data.tiles.collected_month)} collected this month`} tone="blue" />
                <Tile icon={<ShieldCheck className="h-5 w-5" />} label="With iTarang" value={data.tiles.with_itarang} sub={data.tiles.approved ? `${data.tiles.approved} approved — enter plan` : 'checks & decisions'} tone="indigo" />
                <Tile icon={<CalendarClock className="h-5 w-5" />} label="Due this week" value={data.tiles.due_week} sub={money(data.tiles.due_week_amount)} tone="amber" href="/dealer-portal/other-finance/collections" />
                <Tile icon={<BadgeIndianRupee className="h-5 w-5" />} label="Overdue" value={data.tiles.overdue} sub={money(data.tiles.overdue_amount)} tone={data.tiles.overdue ? 'rose' : 'emerald'} href="/dealer-portal/other-finance/collections?view=overdue" />
            </div>

            <ReceiptTestCard />

            {/* Files */}
            <Card>
                <div className="flex flex-col gap-3 border-b border-gray-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                    <h2 className="text-base font-bold text-gray-900">Files</h2>
                    <div className="flex flex-wrap gap-1.5">
                        {FILE_TABS.map((t) => (
                            <button key={t.id} onClick={() => set({ tab: t.id })} className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${filters.tab === t.id ? 'bg-[#0047AB] text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}>
                                {t.label} <span className={filters.tab === t.id ? 'text-blue-200' : 'text-gray-400'}>{counts[t.id]}</span>
                            </button>
                        ))}
                    </div>
                </div>

                {/* Search + filters + CSV (the CSV is exactly the filtered list) */}
                <div className="flex flex-col gap-2 border-b border-gray-100 px-5 py-3 lg:flex-row lg:items-center">
                    <div className="relative flex-1">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                        <input value={filters.q} onChange={(e) => set({ q: e.target.value })} placeholder="Search name, phone, file no, battery serial…" className={`${field} w-full pl-9`} aria-label="Search files" />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <select value={filters.emi} onChange={(e) => set({ emi: e.target.value as EmiState })} className={field} aria-label="EMI state">
                            {EMI_STATES.map((st) => <option key={st.id} value={st.id}>{st.label}</option>)}
                        </select>
                        <select value={filters.city} onChange={(e) => set({ city: e.target.value })} className={field} aria-label="City">
                            <option value="">All cities</option>
                            {cities.map((c) => <option key={c} value={c}>{c}</option>)}
                        </select>
                        <label className="flex items-center gap-1 text-xs text-gray-500" title="Dispatch date, or the day the file was opened">
                            File date
                            <input type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => set({ from: e.target.value })} className={field} aria-label="File date from" />
                            <span>–</span>
                            <input type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => set({ to: e.target.value })} className={field} aria-label="File date to" />
                        </label>
                        {(narrowed || filters.tab !== 'all') && (
                            <button type="button" onClick={() => setFilters(EMPTY_FILTERS)} className="inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-gray-500 hover:bg-gray-100"><X className="h-3.5 w-3.5" /> Clear</button>
                        )}
                        <a href={`/api/dealer/other-finance/files/export${qs ? `?${qs}` : ''}`} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white px-3 text-sm font-semibold text-gray-700 ring-1 ring-gray-200 hover:bg-gray-50"><Download className="h-4 w-4" /> Download CSV <span className="text-gray-400">({files.length})</span></a>
                    </div>
                </div>

                {files.length === 0 ? (
                    <EmptyState title={data.files.length === 0 ? 'No Other/Self Finance files yet' : 'Nothing here'} body={data.files.length === 0 ? 'Create a lead and pick “Other/Self Finance” as the payment method. After the customer signs consent, the file appears here.' : 'No file matches the search and filters.'} action={data.files.length === 0 ? <Btn href="/dealer-portal/leads/new">New lead</Btn> : undefined} />
                ) : (
                    <>
                        {/* Desktop table */}
                        <div className="hidden md:block overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
                                    <tr><th className="px-5 py-3">Customer</th><th className="px-3 py-3">File</th><th className="px-3 py-3">Battery</th><th className="px-3 py-3">Plan</th><th className="px-3 py-3 w-44">Paid</th><th className="px-3 py-3">Next due</th><th className="px-3 py-3">Status</th><th className="px-3 py-3" /></tr>
                                </thead>
                                <tbody className="divide-y divide-gray-50">
                                    {files.map((r) => <Row key={r.id} r={r} />)}
                                </tbody>
                            </table>
                        </div>
                        {/* Mobile cards */}
                        <div className="divide-y divide-gray-100 md:hidden">
                            {files.map((r) => <MobileRow key={r.id} r={r} />)}
                        </div>
                    </>
                )}
            </Card>
        </div>
    );
}

function PlanCell({ r }: { r: FileRowView }) {
    if (!r.plan) return <span className="text-gray-400">—</span>;
    return <div><div className="font-semibold text-gray-900">{money(r.plan.loan)}</div><div className="text-xs text-gray-500">{money(r.plan.emi)} × {r.plan.months} mo</div></div>;
}
function PaidCell({ r }: { r: FileRowView }) {
    if (!r.progress) return <span className="text-xs text-gray-400">—</span>;
    return (
        <div>
            <div className="mb-1 flex justify-between text-xs"><span className="font-medium text-gray-700">{money(r.progress.paid)}</span><span className="text-gray-400">of {money(r.progress.total)}</span></div>
            <Progress value={r.progress.paid} max={r.progress.total} tone={r.progress.overdue_count ? 'rose' : r.status === 'closed' ? 'emerald' : 'blue'} />
            <div className="mt-1 text-[11px] text-gray-500">{r.progress.paid_count}/{r.progress.total_count} EMIs{r.progress.overdue_count ? <span className="text-rose-600"> · {r.progress.overdue_count} overdue</span> : ''}</div>
        </div>
    );
}
function NextDue({ r }: { r: FileRowView }) {
    const nd = r.progress?.next_due;
    if (!nd) return <span className="text-gray-400">—</span>;
    return <div><div className="font-medium text-gray-900">{fmtDate(nd.due_date, { day: 'numeric', month: 'short' })}</div><div className="text-xs text-gray-500">{money(nd.remaining)}</div></div>;
}
function StatusCell({ r }: { r: FileRowView }) {
    return (
        <div className="flex flex-col items-start gap-1">
            <StatusChip status={r.status} label={r.status_label} />
            {r.status === 'waiting_wallet' && <Link href="/dealer-portal/other-finance/wallet" className="text-xs font-semibold text-amber-700 underline">Recharge to continue</Link>}
            {r.status === 'active' && r.access_until && <span className="text-[11px] text-gray-400">access till {fmtDate(r.access_until, { month: 'short', year: 'numeric' })}</span>}
        </div>
    );
}

function Row({ r }: { r: FileRowView }) {
    return (
        <tr className="group hover:bg-blue-50/40">
            <td className="px-5 py-3"><Link href={`/dealer-portal/other-finance/${r.id}`} className="block"><div className="font-semibold text-gray-900 group-hover:text-[#0047AB]">{r.customer}</div>{r.phone && <div className="flex items-center gap-1 text-xs text-gray-500"><Phone className="h-3 w-3" />{r.phone}</div>}</Link></td>
            <td className="px-3 py-3 font-mono text-xs text-gray-600">{r.file_no}</td>
            <td className="px-3 py-3 text-gray-700">{r.battery ?? <span className="text-gray-400">—</span>}{r.battery_serial && <div className="font-mono text-[11px] text-gray-400">{r.battery_serial}</div>}</td>
            <td className="px-3 py-3"><PlanCell r={r} /></td>
            <td className="px-3 py-3"><PaidCell r={r} /></td>
            <td className="px-3 py-3"><NextDue r={r} /></td>
            <td className="px-3 py-3"><StatusCell r={r} /></td>
            <td className="px-3 py-3 text-right"><Link href={`/dealer-portal/other-finance/${r.id}`} className="inline-flex items-center gap-1 text-sm font-semibold text-[#0047AB]">Open <ArrowRight className="h-4 w-4" /></Link></td>
        </tr>
    );
}
function MobileRow({ r }: { r: FileRowView }) {
    return (
        <Link href={`/dealer-portal/other-finance/${r.id}`} className="block px-5 py-4 active:bg-blue-50/40">
            <div className="flex items-start justify-between gap-3">
                <div><div className="font-semibold text-gray-900">{r.customer}</div><div className="font-mono text-[11px] text-gray-400">{r.file_no}{r.battery ? ` · ${r.battery}` : ''}</div></div>
                <ChevronRight className="h-5 w-5 shrink-0 text-gray-300" />
            </div>
            <div className="mt-2 flex items-center justify-between gap-3"><StatusCell r={r} /><div className="text-right text-sm"><PlanCell r={r} /></div></div>
            {r.progress && <div className="mt-3"><PaidCell r={r} /></div>}
            {r.progress?.next_due && <p className="mt-2 text-xs text-gray-500">Next due {fmtDate(r.progress.next_due.due_date)} · {money(r.progress.next_due.remaining)}</p>}
        </Link>
    );
}
