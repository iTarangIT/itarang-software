'use client';

/** Other Finance Phase 2 — Battery Monitoring (doc §6.2): every file inside its access period, risk-sorted. */
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Battery, BatteryWarning, MapPin, Phone, Power, PowerOff, Radio, Receipt, Search, ShieldAlert, WifiOff } from 'lucide-react';
import { Btn, Card, EmptyState, ErrorBox, fmtDate, fmtDateTime, money, PageSkeleton, Pills, Tile, useOtherFinance } from '../_components/shared';
import RecordPaymentModal from '../_components/RecordPaymentModal';
import DeviceRequestSheet from '../_components/DeviceRequestSheet';

type Row = {
    plan_id: string; file_no: string; lead_id: string; customer: string; phone: string | null; city: string | null; status: string;
    battery: { serial: string | null; model: string | null; has_device: boolean; position_visible: boolean; last_seen: string | null; freshness: string; freshness_cell: string; soc_pct: number | null; soh_pct: number | null; health_band: string; temp_c: number | null; location: { lat: number; lng: number; at: string | null } | null; alerts: Array<{ kind: string; label: string; severity: string }>; immobiliser: { state: 'on' | 'off' | 'unknown' } };
    progress: { paid: number; total: number; outstanding: number; paid_count: number; total_count: number; next_due: { due_date: string; remaining: number } | null; overdue_count: number };
    emi_label: string; overdue_days: number; risk: 'critical' | 'warning' | 'info' | 'ok'; access: { read_only: boolean; label: string; days_left: number | null; state: string };
    open_request: { id: string; type: string; status: string; expires_at: string } | null;
};
type Data = { rows: Row[]; tiles: { total: number; critical: number; warning: number; info: number; geo: number; offline_overdue: number; switched_off: number }; iot_connected: boolean };

const FILTERS = ['all', 'critical', 'warning', 'offline', 'overdue', 'switched_off'] as const;
type Filter = (typeof FILTERS)[number];
const FILTER_LABEL: Record<Filter, string> = { all: 'All', critical: 'Critical', warning: 'Warning', offline: 'Offline', overdue: 'EMI overdue', switched_off: 'Switched off' };
const RISK_TONE: Record<Row['risk'], string> = { critical: 'bg-rose-50 text-rose-700 ring-rose-200', warning: 'bg-amber-50 text-amber-700 ring-amber-200', info: 'bg-blue-50 text-blue-700 ring-blue-200', ok: 'bg-emerald-50 text-emerald-700 ring-emerald-200' };
const RISK_LABEL: Record<Row['risk'], string> = { critical: 'Critical', warning: 'Warning', info: 'Info', ok: 'OK' };
const FRESH_TONE: Record<string, string> = { fresh: 'text-emerald-700', idle: 'text-blue-700', stale: 'text-amber-700', offline: 'text-rose-700', never: 'text-gray-500' };

export default function BatteryMonitoringPage() {
    const { data, error, loading, reload } = useOtherFinance<Data>('/api/dealer/other-finance/batteries');
    const [filter, setFilter] = useState<Filter>('all');
    const [q, setQ] = useState('');
    const [sel, setSel] = useState<Row | null>(null);
    const [sheet, setSheet] = useState<{ row: Row; type: 'off' | 'on' } | null>(null);
    const [rec, setRec] = useState<Row | null>(null);

    const rows = useMemo(() => {
        if (!data) return [];
        const s = q.trim().toLowerCase();
        return data.rows.filter((r) => {
            if (filter === 'critical' && r.risk !== 'critical') return false;
            if (filter === 'warning' && r.risk !== 'warning') return false;
            if (filter === 'offline' && !['offline', 'never'].includes(r.battery.freshness)) return false;
            if (filter === 'overdue' && r.overdue_days <= 0) return false;
            if (filter === 'switched_off' && r.battery.immobiliser.state !== 'off') return false;
            if (s && !`${r.customer} ${r.file_no} ${r.battery.serial ?? ''} ${r.phone ?? ''} ${r.city ?? ''}`.toLowerCase().includes(s)) return false;
            return true;
        });
    }, [data, filter, q]);

    if (loading && !data) return <PageSkeleton />;
    if (error && !data) return <ErrorBox error={error} retry={reload} />;
    if (!data) return null;
    const t = data.tiles;

    return (
        <div className="space-y-6">
            <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
                <div>
                    <nav className="text-xs text-gray-400"><Link href="/dealer-portal/other-finance" className="hover:text-[#0047AB]">Other/Self Finance</Link> / Battery Monitoring</nav>
                    <h1 className="mt-1 text-2xl font-bold text-gray-900">Battery Monitoring</h1>
                    <p className="mt-1 text-sm text-gray-500">Every financed battery inside its access period. Charge, health, last seen, position and EMI side by side — switch-off only by request to the Sales Head.</p>
                </div>
                {!data.iot_connected && <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800"><Radio className="h-3.5 w-3.5" /> Live telemetry link not connected — showing the CRM mirror</span>}
            </div>

            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
                <Tile icon={<Battery className="h-5 w-5" />} label="Batteries" value={t.total} sub="inside access period" />
                <Tile icon={<ShieldAlert className="h-5 w-5" />} label="Critical" value={t.critical} tone="rose" sub="act today" />
                <Tile icon={<BatteryWarning className="h-5 w-5" />} label="Warning" value={t.warning} tone="amber" />
                <Tile icon={<WifiOff className="h-5 w-5" />} label="Offline + overdue" value={t.offline_overdue} tone="rose" sub="silent and not paying" />
                <Tile icon={<MapPin className="h-5 w-5" />} label="Out of city" value={t.geo} tone="indigo" />
                <Tile icon={<PowerOff className="h-5 w-5" />} label="Switched off" value={t.switched_off} tone="amber" />
            </div>

            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                <Pills options={FILTERS} value={filter} onChange={setFilter} render={(f) => FILTER_LABEL[f]} />
                <label className="relative block md:w-72"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" /><input className="h-10 w-full rounded-xl border-2 border-gray-100 pl-9 pr-3 text-sm outline-none focus:border-[#0047AB]" placeholder="Customer, serial, file no…" value={q} onChange={(e) => setQ(e.target.value)} /></label>
            </div>

            {rows.length === 0 ? <EmptyState title={data.rows.length ? 'Nothing matches this filter' : 'No batteries to monitor yet'} body={data.rows.length ? undefined : 'Dispatched Other/Self Finance files appear here for their access period.'} /> : (
                <>
                    {/* Desktop table */}
                    <Card className="hidden overflow-hidden md:block">
                        <table className="w-full text-sm">
                            <thead className="bg-gray-50 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                                <tr><th className="px-4 py-3">Risk</th><th className="px-3 py-3">Customer · battery</th><th className="px-3 py-3">Charge</th><th className="px-3 py-3">Health</th><th className="px-3 py-3">Last seen</th><th className="px-3 py-3">Position</th><th className="px-3 py-3">EMI</th><th className="px-3 py-3">Power</th><th className="px-3 py-3 text-right">Actions</th></tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100">
                                {rows.map((r) => (
                                    <tr key={r.plan_id} className="hover:bg-blue-50/40">
                                        <td className="px-4 py-3"><button onClick={() => setSel(r)} className={`rounded-full px-2.5 py-1 text-xs font-bold ring-1 ${RISK_TONE[r.risk]}`}>{RISK_LABEL[r.risk]}</button>{r.battery.alerts.length > 0 && <div className="mt-1 max-w-[160px] truncate text-[11px] text-gray-500">{r.battery.alerts.map((a) => a.label).join(' · ')}</div>}</td>
                                        <td className="px-3 py-3"><Link href={`/dealer-portal/other-finance/${r.plan_id}`} className="font-semibold text-gray-900 hover:text-[#0047AB]">{r.customer}</Link><div className="font-mono text-[11px] text-gray-500">{r.battery.serial ?? r.file_no}{r.city ? ` · ${r.city}` : ''}</div></td>
                                        <td className="px-3 py-3">{r.battery.soc_pct != null ? <Bar pct={r.battery.soc_pct} low={15} /> : <span className="text-gray-400">—</span>}</td>
                                        <td className="px-3 py-3">{r.battery.soh_pct != null ? <span className={`font-semibold ${r.battery.health_band === 'poor' ? 'text-rose-600' : r.battery.health_band === 'watch' ? 'text-amber-600' : 'text-emerald-700'}`}>{Math.round(r.battery.soh_pct)}%</span> : <span className="text-gray-400">—</span>}</td>
                                        <td className={`px-3 py-3 text-xs font-semibold ${FRESH_TONE[r.battery.freshness] ?? ''}`}>{r.battery.freshness_cell}</td>
                                        <td className="px-3 py-3 text-xs">{!r.battery.position_visible ? <span className="text-gray-400">Hidden</span> : r.battery.location ? <a className="inline-flex items-center gap-1 text-[#0047AB] hover:underline" target="_blank" rel="noreferrer" href={`https://maps.google.com/?q=${r.battery.location.lat},${r.battery.location.lng}`}><MapPin className="h-3.5 w-3.5" /> Map</a> : <span className="text-gray-400">No fix</span>}</td>
                                        <td className="px-3 py-3"><div className={`text-xs font-semibold ${r.overdue_days > 0 ? 'text-rose-600' : 'text-gray-700'}`}>{r.emi_label}</div><div className="text-[11px] text-gray-500">{r.progress.paid_count}/{r.progress.total_count} paid · {money(r.progress.outstanding)} left</div></td>
                                        <td className="px-3 py-3">{r.battery.immobiliser.state === 'off' ? <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700"><PowerOff className="h-3 w-3" /> Off</span> : <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700"><Power className="h-3 w-3" /> On</span>}{r.open_request && <div className="mt-1 text-[11px] text-amber-700">Switch-{r.open_request.type} pending</div>}</td>
                                        <td className="px-3 py-3"><RowActions r={r} onRecord={() => setRec(r)} onReq={(type) => setSheet({ row: r, type })} /></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </Card>
                    {/* Mobile cards */}
                    <div className="space-y-3 md:hidden">
                        {rows.map((r) => (
                            <Card key={r.plan_id} className="p-4">
                                <div className="flex items-start justify-between gap-2">
                                    <div><Link href={`/dealer-portal/other-finance/${r.plan_id}`} className="font-semibold text-gray-900">{r.customer}</Link><div className="font-mono text-[11px] text-gray-500">{r.battery.serial ?? r.file_no}</div></div>
                                    <span className={`rounded-full px-2.5 py-1 text-xs font-bold ring-1 ${RISK_TONE[r.risk]}`}>{RISK_LABEL[r.risk]}</span>
                                </div>
                                <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                                    <div><p className="text-gray-500">Charge</p><p className="font-semibold">{r.battery.soc_pct != null ? `${Math.round(r.battery.soc_pct)}%` : '—'}</p></div>
                                    <div><p className="text-gray-500">Health</p><p className="font-semibold">{r.battery.soh_pct != null ? `${Math.round(r.battery.soh_pct)}%` : '—'}</p></div>
                                    <div><p className="text-gray-500">Seen</p><p className={`font-semibold ${FRESH_TONE[r.battery.freshness] ?? ''}`}>{r.battery.freshness_cell}</p></div>
                                </div>
                                <p className={`mt-2 text-xs font-semibold ${r.overdue_days > 0 ? 'text-rose-600' : 'text-gray-700'}`}>{r.emi_label} · {money(r.progress.outstanding)} left</p>
                                {r.battery.alerts.length > 0 && <p className="mt-1 text-[11px] text-amber-700">{r.battery.alerts.map((a) => a.label).join(' · ')}</p>}
                                <div className="mt-3"><RowActions r={r} onRecord={() => setRec(r)} onReq={(type) => setSheet({ row: r, type })} /></div>
                            </Card>
                        ))}
                    </div>
                </>
            )}

            {/* Case sheet */}
            {sel && (
                <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" onClick={() => setSel(null)}>
                    <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-t-3xl bg-white p-6 shadow-2xl sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-start justify-between gap-3">
                            <div><p className="text-xs font-mono text-gray-500">{sel.file_no}</p><h2 className="text-xl font-bold text-gray-900">{sel.customer}</h2><p className="text-sm text-gray-500">{sel.battery.serial ?? '—'} {sel.battery.model ?? ''}{sel.city ? ` · ${sel.city}` : ''}</p></div>
                            <span className={`rounded-full px-2.5 py-1 text-xs font-bold ring-1 ${RISK_TONE[sel.risk]}`}>{RISK_LABEL[sel.risk]}</span>
                        </div>
                        <div className="mt-4 grid gap-3 sm:grid-cols-3">
                            <Section title="Telemetry"><L k="Charge" v={sel.battery.soc_pct != null ? `${Math.round(sel.battery.soc_pct)}%` : '—'} /><L k="Health" v={sel.battery.soh_pct != null ? `${Math.round(sel.battery.soh_pct)}%` : '—'} /><L k="Temp" v={sel.battery.temp_c != null ? `${Math.round(sel.battery.temp_c)} °C` : '—'} /><L k="Last seen" v={sel.battery.freshness_cell} /><L k="Power" v={sel.battery.immobiliser.state === 'off' ? 'Switched off' : 'On'} /></Section>
                            <Section title="EMI"><L k="Status" v={sel.emi_label} /><L k="Paid" v={`${sel.progress.paid_count}/${sel.progress.total_count}`} /><L k="Outstanding" v={money(sel.progress.outstanding)} /><L k="Next due" v={sel.progress.next_due ? `${fmtDate(sel.progress.next_due.due_date)} · ${money(sel.progress.next_due.remaining)}` : '—'} /><L k="Access" v={sel.access.label} /></Section>
                            <Section title="Alerts">{sel.battery.alerts.length ? sel.battery.alerts.map((a) => <p key={a.kind} className={`text-xs font-semibold ${a.severity === 'critical' ? 'text-rose-700' : a.severity === 'warning' ? 'text-amber-700' : 'text-blue-700'}`}>{a.label}</p>) : <p className="text-xs text-emerald-700">None</p>}{sel.open_request && <p className="mt-2 text-xs text-amber-700">Switch-{sel.open_request.type} request pending · expires {fmtDateTime(sel.open_request.expires_at)}</p>}</Section>
                        </div>
                        <div className="mt-5 flex flex-wrap gap-2">
                            <Btn href={`/dealer-portal/other-finance/${sel.plan_id}`} variant="secondary" size="sm">Open file</Btn>
                            <RowActions r={sel} onRecord={() => { setRec(sel); setSel(null); }} onReq={(type) => { setSheet({ row: sel, type }); setSel(null); }} />
                        </div>
                    </div>
                </div>
            )}

            <DeviceRequestSheet open={!!sheet} onClose={() => setSheet(null)} planId={sheet?.row.plan_id ?? null} fileNo={sheet?.row.file_no} type={sheet?.type ?? 'off'} onRaised={reload} />
            <RecordPaymentModal open={!!rec} onClose={() => setRec(null)} planId={rec?.plan_id ?? ''} fileNo={rec?.file_no ?? ''} customer={rec?.customer ?? ''} suggestedAmount={rec?.progress.next_due?.remaining ?? null} onRecorded={reload} />
        </div>
    );
}

function RowActions({ r, onRecord, onReq }: { r: Row; onRecord: () => void; onReq: (t: 'off' | 'on') => void }) {
    const canOff = r.status === 'active' && r.battery.has_device && r.battery.immobiliser.state !== 'off' && !r.open_request && !r.access.read_only;
    const canOn = r.battery.immobiliser.state === 'off' && !r.open_request && !r.access.read_only;
    return (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
            {r.phone && <a href={`tel:${r.phone}`} className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50"><Phone className="h-3.5 w-3.5" /> Call</a>}
            {r.status === 'active' && <Btn size="sm" variant="secondary" onClick={onRecord}><Receipt className="h-3.5 w-3.5" /> Record</Btn>}
            {canOn && <Btn size="sm" onClick={() => onReq('on')} className="bg-emerald-600 hover:bg-emerald-700"><Power className="h-3.5 w-3.5" /> Switch-on</Btn>}
            {canOff && <Btn size="sm" onClick={() => onReq('off')} className="bg-rose-600 hover:bg-rose-700" disabled={r.overdue_days <= 0} title={r.overdue_days <= 0 ? 'Only when an EMI is overdue' : undefined}><PowerOff className="h-3.5 w-3.5" /> Switch-off</Btn>}
        </div>
    );
}
function Bar({ pct, low }: { pct: number; low: number }) {
    return <div className="flex items-center gap-2"><div className="h-2 w-16 overflow-hidden rounded-full bg-gray-100"><div className={`h-full rounded-full ${pct < low ? 'bg-rose-500' : pct < 40 ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} /></div><span className="text-xs font-semibold text-gray-700">{Math.round(pct)}%</span></div>;
}
function Section({ title, children }: { title: string; children: React.ReactNode }) { return <div className="rounded-2xl border border-gray-100 bg-gray-50 p-3"><p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">{title}</p><div className="mt-2 space-y-1">{children}</div></div>; }
function L({ k, v }: { k: string; v: string }) { return <div className="flex justify-between gap-2 text-xs"><span className="text-gray-500">{k}</span><span className="text-right font-semibold text-gray-900">{v}</span></div>; }
