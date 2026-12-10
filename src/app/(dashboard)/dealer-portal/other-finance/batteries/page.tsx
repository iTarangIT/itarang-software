'use client';

/**
 * Other/Self Finance — Battery Management (Kartik review, 10 Dec 2026).
 * Simple list of every financed battery inside its access period → pick one to
 * see its full detail (health, charge, last seen, position, power, switch
 * requests). Battery actions live only in the detail panel; calling the
 * customer and recording payments stay on Collections / the file page.
 */
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Battery, ChevronRight, MapPin, Power, PowerOff, Radio, Search, ShieldAlert, WifiOff, X } from 'lucide-react';
import { Card, EmptyState, ErrorBox, PageSkeleton, Pills, Tile, useOtherFinance } from '../_components/shared';
import BatteryTab, { freshKey } from '../_components/BatteryTab';

type Row = {
    plan_id: string; file_no: string; lead_id: string; customer: string; phone: string | null; city: string | null; status: string;
    battery: { serial: string | null; model: string | null; has_device: boolean; position_visible: boolean; last_seen: string | null; freshness: { freshness: string; badge: string } | string; freshness_cell: string; soc_pct: number | null; soh_pct: number | null; health_band: string; temp_c: number | null; location: { lat: number; lng: number; at: string | null } | null; alerts: Array<{ kind: string; label: string; severity: string }>; immobiliser: { state: 'on' | 'off' | 'unknown' } };
    overdue_days: number; risk: 'critical' | 'warning' | 'info' | 'ok';
    open_request: { id: string; type: string; status: string; expires_at: string } | null;
};
type Data = { rows: Row[]; tiles: { total: number; critical: number; warning: number; info: number; geo: number; offline_overdue: number; switched_off: number }; iot_connected: boolean };

const FILTERS = ['all', 'attention', 'offline', 'switched_off'] as const;
type Filter = (typeof FILTERS)[number];
const FILTER_LABEL: Record<Filter, string> = { all: 'All', attention: 'Needs attention', offline: 'Offline', switched_off: 'Switched off' };
const RISK_TONE: Record<Row['risk'], string> = { critical: 'bg-rose-500', warning: 'bg-amber-500', info: 'bg-blue-500', ok: 'bg-emerald-500' };
const FRESH_TONE: Record<string, string> = { fresh: 'text-emerald-700', idle: 'text-blue-700', stale: 'text-amber-700', offline: 'text-rose-700', never: 'text-gray-500' };

export default function BatteryManagementPage() {
    const { data, error, loading, reload } = useOtherFinance<Data>('/api/dealer/other-finance/batteries');
    const [filter, setFilter] = useState<Filter>('all');
    const [q, setQ] = useState('');
    const [sel, setSel] = useState<Row | null>(null);

    const rows = useMemo(() => {
        if (!data) return [];
        const s = q.trim().toLowerCase();
        return data.rows.filter((r) => {
            const fresh = freshKey(r.battery.freshness);
            if (filter === 'attention' && !(r.risk === 'critical' || r.risk === 'warning')) return false;
            if (filter === 'offline' && !['offline', 'never'].includes(fresh)) return false;
            if (filter === 'switched_off' && r.battery.immobiliser.state !== 'off') return false;
            if (s && !`${r.customer} ${r.file_no} ${r.battery.serial ?? ''} ${r.phone ?? ''} ${r.city ?? ''}`.toLowerCase().includes(s)) return false;
            return true;
        });
    }, [data, filter, q]);

    if (loading && !data) return <PageSkeleton />;
    if (error && !data) return <ErrorBox error={error} retry={reload} />;
    if (!data) return null;
    const t = data.tiles;
    const offline = data.rows.filter((r) => ['offline', 'never'].includes(freshKey(r.battery.freshness))).length;

    return (
        <div className="space-y-6">
            <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
                <div>
                    <nav className="text-xs text-gray-400"><Link href="/dealer-portal/other-finance" className="hover:text-[#0047AB]">Other/Self Finance</Link> / Battery Management</nav>
                    <h1 className="mt-1 text-2xl font-bold text-gray-900">Battery Management</h1>
                    <p className="mt-1 text-sm text-gray-500">All your financed batteries. Tap one to see its health, charge, last seen, position and power.</p>
                </div>
                {!data.iot_connected && <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800"><Radio className="h-3.5 w-3.5" /> Live telemetry link not connected — showing the CRM mirror</span>}
            </div>

            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Tile icon={<Battery className="h-5 w-5" />} label="Batteries" value={t.total} />
                <Tile icon={<ShieldAlert className="h-5 w-5" />} label="Needs attention" value={t.critical + t.warning} tone="rose" />
                <Tile icon={<WifiOff className="h-5 w-5" />} label="Offline" value={offline} tone="amber" />
                <Tile icon={<PowerOff className="h-5 w-5" />} label="Switched off" value={t.switched_off} tone="amber" />
            </div>

            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                <Pills options={FILTERS} value={filter} onChange={setFilter} render={(f) => FILTER_LABEL[f]} />
                <label className="relative block md:w-72"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" /><input className="h-10 w-full rounded-xl border-2 border-gray-100 pl-9 pr-3 text-sm outline-none focus:border-[#0047AB]" placeholder="Customer, serial, file no…" value={q} onChange={(e) => setQ(e.target.value)} /></label>
            </div>

            {rows.length === 0 ? <EmptyState title={data.rows.length ? 'Nothing matches this filter' : 'No batteries yet'} body={data.rows.length ? undefined : 'Dispatched Other/Self Finance batteries appear here for their access period.'} /> : (
                <Card className="overflow-hidden">
                    <ul className="divide-y divide-gray-100">
                        {rows.map((r) => {
                            const fresh = freshKey(r.battery.freshness);
                            return (
                                <li key={r.plan_id}>
                                    <button onClick={() => setSel(r)} className="flex w-full items-center gap-4 px-4 py-3 text-left hover:bg-blue-50/40">
                                        <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${RISK_TONE[r.risk]}`} title={r.risk} />
                                        <div className="min-w-0 flex-1">
                                            <p className="truncate font-semibold text-gray-900">{r.battery.serial ?? r.file_no} <span className="font-normal text-gray-500">· {r.customer}</span></p>
                                            <p className="truncate text-[11px] text-gray-500">{r.battery.model ?? ''}{r.city ? ` · ${r.city}` : ''}{r.battery.alerts.length ? ` · ${r.battery.alerts.map((a) => a.label).join(' · ')}` : ''}</p>
                                        </div>
                                        <Metric label="Charge" value={r.battery.soc_pct != null ? `${Math.round(r.battery.soc_pct)}%` : '—'} tone={r.battery.soc_pct != null && r.battery.soc_pct < 15 ? 'text-rose-600' : 'text-gray-900'} />
                                        <Metric label="Health" value={r.battery.soh_pct != null ? `${Math.round(r.battery.soh_pct)}%` : '—'} tone={r.battery.health_band === 'poor' ? 'text-rose-600' : r.battery.health_band === 'watch' ? 'text-amber-600' : 'text-emerald-700'} />
                                        <Metric label="Last seen" value={r.battery.freshness_cell} tone={FRESH_TONE[fresh] ?? 'text-gray-700'} className="hidden sm:block" />
                                        <div className="hidden w-20 text-xs md:block">
                                            <p className="text-[10px] uppercase tracking-wide text-gray-400">Position</p>
                                            {!r.battery.position_visible ? <span className="text-gray-400">Hidden</span> : r.battery.location ? <span className="inline-flex items-center gap-1 text-[#0047AB]"><MapPin className="h-3 w-3" /> Known</span> : <span className="text-gray-400">No fix</span>}
                                        </div>
                                        <div className="w-16 text-xs">
                                            <p className="text-[10px] uppercase tracking-wide text-gray-400">Power</p>
                                            {r.battery.immobiliser.state === 'off' ? <span className="inline-flex items-center gap-1 font-semibold text-rose-700"><PowerOff className="h-3 w-3" /> Off</span> : <span className="inline-flex items-center gap-1 font-semibold text-emerald-700"><Power className="h-3 w-3" /> On</span>}
                                        </div>
                                        <ChevronRight className="h-4 w-4 shrink-0 text-gray-300" />
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                </Card>
            )}

            {/* Detail panel — the one place for this battery's information and actions. */}
            {sel && (
                <div className="fixed inset-0 z-50 flex justify-end bg-black/40" onClick={() => setSel(null)}>
                    <div className="h-full w-full max-w-4xl overflow-y-auto bg-gray-50 p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
                        <div className="mb-4 flex items-start justify-between gap-3">
                            <div>
                                <p className="font-mono text-xs text-gray-500">{sel.file_no}</p>
                                <h2 className="text-xl font-bold text-gray-900">{sel.battery.serial ?? 'Battery'}</h2>
                                <p className="text-sm text-gray-500">{sel.customer}{sel.city ? ` · ${sel.city}` : ''}</p>
                            </div>
                            <div className="flex items-center gap-2">
                                <Link href={`/dealer-portal/other-finance/${sel.plan_id}`} className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50">Open file</Link>
                                <button onClick={() => setSel(null)} className="rounded-lg p-1.5 text-gray-500 hover:bg-gray-200" aria-label="Close"><X className="h-5 w-5" /></button>
                            </div>
                        </div>
                        <BatteryTab planId={sel.plan_id} fileNo={sel.file_no} onChanged={reload} />
                    </div>
                </div>
            )}
        </div>
    );
}

function Metric({ label, value, tone, className = '' }: { label: string; value: string; tone: string; className?: string }) {
    return (
        <div className={`w-16 text-xs ${className}`}>
            <p className="text-[10px] uppercase tracking-wide text-gray-400">{label}</p>
            <p className={`font-semibold ${tone}`}>{value}</p>
        </div>
    );
}
