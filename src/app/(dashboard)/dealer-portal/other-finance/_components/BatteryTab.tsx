'use client';

/**
 * Other Finance Phase 2 — the file's Battery tab (doc §6.1): telemetry tiles,
 * position + 7-day trail (logged, ID 181), alerts, immobiliser state, switch-off
 * / switch-on by request with the Sales Head's decision history.
 */
import { useState } from 'react';
import { toast } from 'sonner';
import { Activity, AlertTriangle, BatteryCharging, Clock, Gauge, MapPin, Navigation, Power, PowerOff, Radio, ShieldAlert, Thermometer, Waves, XCircle } from 'lucide-react';
import { api, Btn, Card, EmptyState, ErrorBox, fmtDate, fmtDateTime, money, OfApiError, Skeleton, useOtherFinance } from './shared';
import DeviceRequestSheet, { type DeviceContextView, type Eligibility } from './DeviceRequestSheet';

type Alert = { kind: string; label: string; severity: 'critical' | 'warning' | 'info'; detail?: string | null };
type Snapshot = {
    serial: string | null; device_id: string | null; imei: string | null; model: string | null; vehicle_number: string | null; has_device: boolean; position_visible: boolean; registry_dealer: string | null;
    source: 'vps' | 'crm' | 'none'; last_seen: string | null; freshness: { freshness: string; badge: string } | string; freshness_cell: string; soc_pct: number | null; soh_pct: number | null; soh_delta_30d: number | null; health_band: string; cycles: number | null; voltage_v: number | null; temp_c: number | null; bms_status: string | null;
    location: { lat: number; lng: number; at: string | null } | null; today_km: number | null; trail: Array<{ lat: number; lng: number; at: string }>; alerts: Alert[]; stored_alerts: Array<{ rule: string; severity: string; triggered_at: string }>;
    immobiliser: { state: 'on' | 'off' | 'unknown'; since: string | null; source: string };
};
type Req = { id: string; type: 'off' | 'on'; status: string; reason: string; note: string | null; created_at: string; expires_at: string; decided_at: string | null; decided_by_name: string | null; decision_reason: string | null; notice_sent_at: string | null; command_sent_at: string | null; acked_at: string | null; failed_reason: string | null; raised_via: string };
type Data = { access: { state: string; read_only: boolean; label: string; until: string | null; days_left: number | null; renewable: boolean }; read_only: boolean; battery: Snapshot | null; eligibility: { off: Eligibility; on: Eligibility }; context: DeviceContextView; history: Req[]; iot_connected?: boolean };

const REQ_STATUS: Record<string, string> = { raised: 'With Sales Head', approved: 'Approved', rejected: 'Rejected', expired: 'Expired', cancelled: 'Cancelled', notice_sent: 'Customer notified', command_sent: 'Awaiting device confirmation', acked: 'Done', failed: 'Failed' };
const REQ_TONE: Record<string, string> = { raised: 'bg-amber-50 text-amber-700', approved: 'bg-blue-50 text-blue-700', notice_sent: 'bg-blue-50 text-blue-700', command_sent: 'bg-indigo-50 text-indigo-700', acked: 'bg-emerald-50 text-emerald-700', rejected: 'bg-rose-50 text-rose-700', failed: 'bg-rose-50 text-rose-700', expired: 'bg-gray-100 text-gray-600', cancelled: 'bg-gray-100 text-gray-600' };
const REASON: Record<string, string> = { emis_overdue: 'EMIs overdue', unreachable: 'Customer unreachable', moved_out_of_city: 'Moved out of city', payment_received: 'Payment received', other: 'Other' };
const FRESH_TONE: Record<string, string> = { fresh: 'bg-emerald-50 text-emerald-700', idle: 'bg-blue-50 text-blue-700', stale: 'bg-amber-50 text-amber-700', offline: 'bg-rose-50 text-rose-700', never: 'bg-gray-100 text-gray-600' };

/** The API sends `{ freshness, badge }` (lib/iot/freshness); older payloads sent the bare label. */
export function freshKey(f: { freshness: string } | string | null | undefined): string {
    return typeof f === 'string' ? f : f?.freshness ?? 'never';
}

export default function BatteryTab({ planId, fileNo, onChanged }: { planId: string; fileNo: string; onChanged?: () => void }) {
    const { data, error, loading, reload } = useOtherFinance<Data>(`/api/dealer/other-finance/files/${planId}/battery`);
    const [sheet, setSheet] = useState<'off' | 'on' | null>(null);
    const [busy, setBusy] = useState<string | null>(null);

    if (loading && !data) return <div className="space-y-3"><Skeleton className="h-28" /><Skeleton className="h-48" /></div>;
    if (error && !data) return <ErrorBox error={error} retry={reload} />;
    if (!data) return null;
    const b = data.battery;
    const c = data.context;
    const open = data.history.find((r) => ['raised', 'approved', 'notice_sent', 'command_sent'].includes(r.status)) ?? null;

    const cancel = async (id: string) => {
        setBusy(id);
        try { await api(`/api/dealer/other-finance/device-requests/${id}/cancel`, { method: 'POST' }); toast.success('Request cancelled'); reload(); onChanged?.(); }
        catch (e) { toast.error(e instanceof OfApiError ? e.message : 'Could not cancel'); }
        finally { setBusy(null); }
    };

    return (
        <div className="space-y-4">
            {data.read_only && (
                <div className="flex gap-3 rounded-2xl border border-gray-200 bg-gray-50 p-4 text-sm text-gray-700">
                    <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-gray-500" />
                    <div><p className="font-semibold text-gray-900">Access period ended {data.access.until ? fmtDate(data.access.until) : ''}</p><p>Battery view and switch-off requests are off for this file; EMI recording continues. Renew from the header to switch them back on.</p></div>
                </div>
            )}

            {!data.read_only && b && (
                <>
                    {/* Device identity + immobiliser */}
                    <div className="grid gap-3 md:grid-cols-3">
                        <Card className="p-4 md:col-span-2">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                                <div>
                                    <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">Battery · IoT device</p>
                                    <p className="mt-1 text-lg font-bold text-gray-900">{b.serial ?? '—'} <span className="text-sm font-medium text-gray-500">{b.model ?? ''}</span></p>
                                    <p className="text-xs text-gray-500">{b.has_device ? `Device ${b.device_id ?? ''}${b.imei ? ` · IMEI ${b.imei}` : ''}${b.vehicle_number ? ` · ${b.vehicle_number}` : ''}` : 'No IoT device linked to this battery yet — telemetry appears once the device registry maps it.'}</p>
                                </div>
                                <div className="flex flex-col items-end gap-1.5">
                                    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${FRESH_TONE[freshKey(b.freshness)] ?? 'bg-gray-100 text-gray-600'}`}><Radio className="h-3 w-3" /> {b.freshness_cell}</span>
                                    <span className="text-[11px] text-gray-400">{b.source === 'vps' ? 'Live telemetry' : b.source === 'crm' ? 'CRM mirror' : 'No data yet'}</span>
                                </div>
                            </div>
                        </Card>
                        <Card className={`p-4 ${b.immobiliser.state === 'off' ? 'border-rose-200 bg-rose-50' : ''}`}>
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">Battery power</p>
                            <p className={`mt-1 flex items-center gap-2 text-lg font-bold ${b.immobiliser.state === 'off' ? 'text-rose-700' : 'text-gray-900'}`}>{b.immobiliser.state === 'off' ? <PowerOff className="h-5 w-5" /> : <Power className="h-5 w-5 text-emerald-600" />}{b.immobiliser.state === 'off' ? 'Switched off' : b.immobiliser.state === 'on' ? 'On' : 'On (assumed)'}</p>
                            <p className="text-xs text-gray-500">{b.immobiliser.since ? `Since ${fmtDateTime(b.immobiliser.since)}` : 'Changes only by approved request'}</p>
                        </Card>
                    </div>

                    {/* Telemetry tiles */}
                    <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
                        <Tele icon={<BatteryCharging className="h-4 w-4" />} label="Charge" value={b.soc_pct != null ? `${Math.round(b.soc_pct)}%` : '—'} tone={b.soc_pct != null && b.soc_pct < 15 ? 'rose' : 'blue'} />
                        <Tele icon={<Activity className="h-4 w-4" />} label="Health (SoH)" value={b.soh_pct != null ? `${Math.round(b.soh_pct)}%` : '—'} sub={b.soh_delta_30d != null ? `${b.soh_delta_30d > 0 ? '+' : ''}${b.soh_delta_30d.toFixed(1)} pts / 30 d` : b.health_band === 'unknown' ? undefined : b.health_band} tone={b.health_band === 'poor' ? 'rose' : b.health_band === 'watch' ? 'amber' : 'emerald'} />
                        <Tele icon={<Thermometer className="h-4 w-4" />} label="Temperature" value={b.temp_c != null ? `${Math.round(b.temp_c)} °C` : '—'} tone={b.temp_c != null && b.temp_c > 55 ? 'rose' : 'blue'} />
                        <Tele icon={<Waves className="h-4 w-4" />} label="Voltage" value={b.voltage_v != null ? `${b.voltage_v.toFixed(1)} V` : '—'} />
                        <Tele icon={<Gauge className="h-4 w-4" />} label="Cycles" value={b.cycles != null ? String(b.cycles) : '—'} />
                        <Tele icon={<Navigation className="h-4 w-4" />} label="Today" value={b.today_km != null ? `${b.today_km.toFixed(0)} km` : '—'} sub={b.bms_status ? `BMS ${b.bms_status}` : undefined} />
                    </div>

                    <div className="grid gap-3 lg:grid-cols-5">
                        {/* Position */}
                        <Card className="p-4 lg:col-span-3">
                            <div className="flex items-center justify-between">
                                <h3 className="flex items-center gap-2 text-sm font-bold text-gray-900"><MapPin className="h-4 w-4 text-[#0047AB]" /> Position · last 7 days</h3>
                                {b.location?.at && <span className="text-xs text-gray-500">GPS {fmtDateTime(b.location.at)}</span>}
                            </div>
                            {!b.position_visible ? (
                                <p className="mt-3 rounded-xl bg-gray-50 p-3 text-sm text-gray-600">Position is hidden: the device registry lists this battery under another dealer.</p>
                            ) : b.location ? (
                                <div className="mt-3 space-y-2">
                                    <Trail trail={b.trail} current={b.location} />
                                    <div className="flex flex-wrap items-center gap-3 text-xs text-gray-600">
                                        <span className="font-mono">{b.location.lat.toFixed(5)}, {b.location.lng.toFixed(5)}</span>
                                        <a className="font-semibold text-[#0047AB] hover:underline" href={`https://maps.google.com/?q=${b.location.lat},${b.location.lng}`} target="_blank" rel="noreferrer">Open in Maps</a>
                                        <span className="text-gray-400">· {b.trail.length} point{b.trail.length === 1 ? '' : 's'} · every view is logged</span>
                                    </div>
                                </div>
                            ) : (
                                <p className="mt-3 text-sm text-gray-500">No GPS fix yet.</p>
                            )}
                        </Card>
                        {/* Alerts */}
                        <Card className="p-4 lg:col-span-2">
                            <h3 className="flex items-center gap-2 text-sm font-bold text-gray-900"><AlertTriangle className="h-4 w-4 text-amber-500" /> Alerts</h3>
                            {b.alerts.length === 0 && b.stored_alerts.length === 0 ? <p className="mt-3 text-sm text-emerald-700">No alerts — all good.</p> : (
                                <ul className="mt-3 space-y-2">
                                    {b.alerts.map((a) => (
                                        <li key={a.kind} className={`rounded-xl px-3 py-2 text-sm ${a.severity === 'critical' ? 'bg-rose-50 text-rose-800' : a.severity === 'warning' ? 'bg-amber-50 text-amber-800' : 'bg-blue-50 text-blue-800'}`}><b>{a.label}</b>{a.detail && <span className="block text-xs opacity-80">{a.detail}</span>}</li>
                                    ))}
                                    {b.stored_alerts.map((a, i) => <li key={`s${i}`} className="rounded-xl bg-gray-50 px-3 py-2 text-xs text-gray-600">{a.rule} · {a.severity} · {fmtDateTime(a.triggered_at)}</li>)}
                                </ul>
                            )}
                        </Card>
                    </div>
                </>
            )}

            {/* Device requests */}
            <Card className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <h3 className="text-sm font-bold text-gray-900">Switch-off / switch-on by request</h3>
                        <p className="text-xs text-gray-500">You ask, the Sales Head decides, the customer is told first, then the device acts. Off needs EMI ≥ {c.overdue_threshold} days overdue.</p>
                    </div>
                    <div className="flex gap-2">
                        <Btn size="sm" variant="secondary" disabled={!data.eligibility.on.allowed} onClick={() => setSheet('on')} title={data.eligibility.on.reasons.join(' ')}><Power className="h-4 w-4" /> Request switch-on</Btn>
                        <Btn size="sm" disabled={!data.eligibility.off.allowed} onClick={() => setSheet('off')} className="bg-rose-600 hover:bg-rose-700" title={data.eligibility.off.reasons.join(' ')}><PowerOff className="h-4 w-4" /> Request switch-off</Btn>
                    </div>
                </div>
                {!data.eligibility.off.allowed && !open && <p className="mt-2 text-xs text-gray-500">{data.eligibility.off.reasons[0]}</p>}
                {open && (
                    <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm">
                        <Clock className="h-4 w-4 text-amber-600" />
                        <span className="font-semibold text-amber-900">Switch-{open.type} request · {REQ_STATUS[open.status]}</span>
                        <span className="text-amber-800">{open.status === 'raised' ? `Expires ${fmtDateTime(open.expires_at)}` : open.status === 'command_sent' ? 'The device has not confirmed yet.' : ''}</span>
                        {open.status === 'raised' && <Btn size="sm" variant="ghost" loading={busy === open.id} onClick={() => cancel(open.id)} className="ml-auto text-rose-600 hover:bg-rose-100"><XCircle className="h-4 w-4" /> Cancel</Btn>}
                    </div>
                )}
                {data.history.length === 0 ? <div className="mt-3"><EmptyState title="No requests yet" body="Requests and the Sales Head's decisions appear here." /></div> : (
                    <ol className="mt-4 space-y-3">
                        {data.history.map((r) => (
                            <li key={r.id} className="flex gap-3 text-sm">
                                <div className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${r.type === 'off' ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'}`}>{r.type === 'off' ? <PowerOff className="h-3.5 w-3.5" /> : <Power className="h-3.5 w-3.5" />}</div>
                                <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="font-semibold text-gray-900">Switch-{r.type} · {REASON[r.reason] ?? r.reason}</span>
                                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${REQ_TONE[r.status] ?? 'bg-gray-100 text-gray-600'}`}>{REQ_STATUS[r.status] ?? r.status}</span>
                                        <span className="text-xs text-gray-400">{fmtDateTime(r.created_at)} via {r.raised_via}</span>
                                    </div>
                                    {r.note && <p className="text-xs text-gray-600">“{r.note}”</p>}
                                    <p className="text-xs text-gray-500">
                                        {r.decided_at && <>{r.status === 'rejected' ? 'Rejected' : 'Approved'} by {r.decided_by_name ?? 'Sales Head'} {fmtDateTime(r.decided_at)}{r.decision_reason ? ` — ${r.decision_reason}` : ''}. </>}
                                        {r.notice_sent_at && <>Customer notified {fmtDateTime(r.notice_sent_at)}. </>}
                                        {r.command_sent_at && <>Command sent {fmtDateTime(r.command_sent_at)}. </>}
                                        {r.acked_at && <>Device confirmed {fmtDateTime(r.acked_at)}. </>}
                                        {r.failed_reason && <span className="text-rose-600">Failed: {r.failed_reason}</span>}
                                    </p>
                                </div>
                            </li>
                        ))}
                    </ol>
                )}
            </Card>

            <DeviceRequestSheet open={sheet !== null} onClose={() => setSheet(null)} planId={planId} fileNo={fileNo} type={sheet ?? 'off'} onRaised={() => { reload(); onChanged?.(); }} />
        </div>
    );
}

function Tele({ icon, label, value, sub, tone = 'blue' }: { icon: React.ReactNode; label: string; value: string; sub?: string; tone?: 'blue' | 'rose' | 'amber' | 'emerald' }) {
    const t = { blue: 'text-[#0047AB] bg-blue-50', rose: 'text-rose-700 bg-rose-50', amber: 'text-amber-700 bg-amber-50', emerald: 'text-emerald-700 bg-emerald-50' }[tone];
    return (
        <Card className="p-3">
            <p className={`inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 text-[11px] font-semibold ${t}`}>{icon} {label}</p>
            <p className="mt-1.5 text-lg font-bold text-gray-900">{value}</p>
            {sub && <p className="truncate text-[11px] text-gray-500">{sub}</p>}
        </Card>
    );
}

/** Tiny inline SVG of the trail — no map tiles needed; the Maps link opens the real one. */
function Trail({ trail, current }: { trail: Array<{ lat: number; lng: number; at: string }>; current: { lat: number; lng: number } }) {
    const pts = trail.length ? trail : [{ ...current, at: '' }];
    const lats = pts.map((p) => p.lat).concat(current.lat), lngs = pts.map((p) => p.lng).concat(current.lng);
    const minLat = Math.min(...lats), maxLat = Math.max(...lats), minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
    const pad = 0.0005, W = 600, H = 200;
    const sx = (lng: number) => ((lng - minLng + pad) / (maxLng - minLng + 2 * pad)) * W;
    const sy = (lat: number) => H - ((lat - minLat + pad) / (maxLat - minLat + 2 * pad)) * H;
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.lng).toFixed(1)},${sy(p.lat).toFixed(1)}`).join(' ');
    return (
        <svg viewBox={`0 0 ${W} ${H}`} className="h-44 w-full rounded-xl bg-[linear-gradient(#f1f5f9_1px,transparent_1px),linear-gradient(90deg,#f1f5f9_1px,transparent_1px)] bg-[size:24px_24px] bg-slate-50">
            {pts.length > 1 && <path d={d} fill="none" stroke="#0047AB" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" opacity="0.6" />}
            {pts.length > 1 && <circle cx={sx(pts[0].lng)} cy={sy(pts[0].lat)} r="5" fill="#94a3b8" />}
            <circle cx={sx(current.lng)} cy={sy(current.lat)} r="9" fill="#0047AB" opacity="0.2" />
            <circle cx={sx(current.lng)} cy={sy(current.lat)} r="5" fill="#0047AB" />
        </svg>
    );
}
