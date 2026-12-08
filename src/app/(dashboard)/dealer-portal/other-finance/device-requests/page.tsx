'use client';

/** Other Finance Phase 2 — Device requests: open (with Sales Head / device) and history. */
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { Clock, Power, PowerOff, XCircle } from 'lucide-react';
import { api, Btn, Card, EmptyState, ErrorBox, fmtDateTime, OfApiError, PageSkeleton, Pills, useOtherFinance } from '../_components/shared';

type Req = { id: string; plan_id: string; file_no: string; customer: string; type: 'off' | 'on'; status: string; status_label: string; reason: string; reason_label: string; note: string | null; created_at: string; expires_at: string; expiry_label: string | null; decided_at: string | null; decided_by_name: string | null; decision_reason: string | null; notice_sent_at: string | null; command_sent_at: string | null; acked_at: string | null; failed_reason: string | null; raised_via: string; battery_serial: string | null };
type Data = { rows: Req[]; open: number };
const TONE: Record<string, string> = { raised: 'bg-amber-50 text-amber-700', approved: 'bg-blue-50 text-blue-700', notice_sent: 'bg-blue-50 text-blue-700', command_sent: 'bg-indigo-50 text-indigo-700', acked: 'bg-emerald-50 text-emerald-700', rejected: 'bg-rose-50 text-rose-700', failed: 'bg-rose-50 text-rose-700', expired: 'bg-gray-100 text-gray-600', cancelled: 'bg-gray-100 text-gray-600' };
const VIEWS = ['open', 'history'] as const;

export default function DeviceRequestsPage() {
    const [view, setView] = useState<(typeof VIEWS)[number]>('open');
    const { data, error, loading, reload } = useOtherFinance<Data>(`/api/dealer/other-finance/device-requests?open=${view === 'open' ? 1 : 0}`, [view]);
    const [busy, setBusy] = useState<string | null>(null);
    const cancel = async (id: string) => {
        setBusy(id);
        try { await api(`/api/dealer/other-finance/device-requests/${id}/cancel`, { method: 'POST' }); toast.success('Request cancelled'); reload(); }
        catch (e) { toast.error(e instanceof OfApiError ? e.message : 'Could not cancel'); } finally { setBusy(null); }
    };
    if (loading && !data) return <PageSkeleton />;
    if (error && !data) return <ErrorBox error={error} retry={reload} />;
    if (!data) return null;
    return (
        <div className="space-y-6">
            <div>
                <nav className="text-xs text-gray-400"><Link href="/dealer-portal/other-finance" className="hover:text-[#0047AB]">Other/Self Finance</Link> / Device requests</nav>
                <h1 className="mt-1 text-2xl font-bold text-gray-900">Device requests</h1>
                <p className="mt-1 text-sm text-gray-500">Switch-off and switch-on requests go to the Sales Head. On approval the customer is told first, then the device acts. A request nobody actions in 24 hours expires.</p>
            </div>
            <div className="flex items-center justify-between gap-3">
                <Pills options={VIEWS} value={view} onChange={setView} render={(v) => (v === 'open' ? `Open${data.open ? ` (${data.open})` : ''}` : 'History')} />
                <Btn href="/dealer-portal/other-finance/batteries" variant="secondary" size="sm">Battery Monitoring</Btn>
            </div>
            {data.rows.length === 0 ? <EmptyState title={view === 'open' ? 'No open requests' : 'No past requests'} body="Raise one from a file’s Battery tab or from Battery Monitoring." action={<Btn href="/dealer-portal/other-finance/batteries" size="sm">Open Battery Monitoring</Btn>} /> : (
                <div className="space-y-3">
                    {data.rows.map((r) => (
                        <Card key={r.id} className="p-4">
                            <div className="flex flex-wrap items-start gap-3">
                                <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${r.type === 'off' ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'}`}>{r.type === 'off' ? <PowerOff className="h-5 w-5" /> : <Power className="h-5 w-5" />}</div>
                                <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <Link href={`/dealer-portal/other-finance/${r.plan_id}`} className="font-semibold text-gray-900 hover:text-[#0047AB]">{r.customer}</Link>
                                        <span className="font-mono text-[11px] text-gray-500">{r.battery_serial ?? r.file_no}</span>
                                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${TONE[r.status] ?? 'bg-gray-100 text-gray-600'}`}>{r.status_label}</span>
                                    </div>
                                    <p className="mt-0.5 text-sm text-gray-700">Switch-{r.type} · {r.reason_label}{r.note ? ` — “${r.note}”` : ''}</p>
                                    <p className="mt-1 text-xs text-gray-500">
                                        Raised {fmtDateTime(r.created_at)} via {r.raised_via}.
                                        {r.status === 'raised' && r.expiry_label && <> <Clock className="inline h-3 w-3" /> {r.expiry_label}.</>}
                                        {r.decided_at && <> {r.status === 'rejected' ? 'Rejected' : 'Approved'} by {r.decided_by_name ?? 'Sales Head'} {fmtDateTime(r.decided_at)}{r.decision_reason ? ` — ${r.decision_reason}` : ''}.</>}
                                        {r.notice_sent_at && <> Customer notified {fmtDateTime(r.notice_sent_at)}.</>}
                                        {r.command_sent_at && <> Command sent {fmtDateTime(r.command_sent_at)}.</>}
                                        {r.acked_at && <> Device confirmed {fmtDateTime(r.acked_at)}.</>}
                                        {r.failed_reason && <span className="text-rose-600"> Failed: {r.failed_reason}</span>}
                                    </p>
                                </div>
                                {r.status === 'raised' && <Btn size="sm" variant="ghost" loading={busy === r.id} onClick={() => cancel(r.id)} className="text-rose-600 hover:bg-rose-50"><XCircle className="h-4 w-4" /> Cancel</Btn>}
                            </div>
                        </Card>
                    ))}
                </div>
            )}
        </div>
    );
}
