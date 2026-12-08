'use client';

/** Other Finance — one file: verification, plan entry → OTP → dispatch, schedule, payments, history. */
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, BatteryCharging, CheckCircle2, Clock, Download, ExternalLink, FileCheck2, FileText, Landmark, MessageSquare, PartyPopper, Pencil, Phone, PowerOff, Receipt, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import { AgedChip, api, Btn, Card, EmptyState, ErrorBox, Field, fmtDate, fmtDateTime, inputCls, KIND_LABELS, Modal, MODE_LABELS, money, OfApiError, PageSkeleton, Pills, Progress, StatusChip, todayIso, useOtherFinance, type FileRowView, type Prices } from '../_components/shared';
import RecordPaymentModal from '../_components/RecordPaymentModal';
import BatteryTab from '../_components/BatteryTab';

type PlanRow = {
    id: string; file_no: string; lead_id: string; dealer_code: string; status: string; channel: string;
    battery_serial: string | null; battery_model: string | null; selling_price: string | null; down_payment: string | null; loan_amount: string | null; interest_pct: string | null; tenure_months: number | null; emi: string | null; first_due_date: string | null;
    plan_entered_at: string | null; otp_verified_at: string | null; disbursed_at: string | null; access_until: string | null; processing_charge_amount: string | null; disbursal_charge_amount: string | null; refund_ledger_id: string | null;
    condition: { text?: string; min_down_pct?: number | null; max_tenure?: number | null; max_loan?: number | null } | null; created_at: string; closed_at: string | null; close_reason: string | null;
};
type Verification = { credit_report_mode: string; credit_report_status: string | null; credit_score: number | null; credit_report_run_at: string | null; credit_report_runs: number; credit_report_error: string | null; results_ready_at: string | null; decision: string | null; decision_reason: string | null; requested_doc: string | null; decided_by_name: string | null; decided_at: string | null } | null;
type Aged = { id: string; seq: number; due_date: string; amount: string; principal_part: string | null; interest_part: string | null; amount_paid: string; status: string; paid_at: string | null; aged: { status: string; overdue_days: number; remaining: number; label: string }; amount_num: number; paid_num: number };
type Payment = { id: string; kind: string; amount: string; mode: string; reference: string | null; paid_on: string; note: string | null; recorded_by_name: string | null; channel: string; recorded_at: string; reversed_at: string | null; reversal_reason: string | null };
type Ledger = { id: string; kind: string; charge_type: string | null; description: string | null; amount: string; balance_after: string; created_at: string };
type Detail = {
    file: FileRowView; plan: PlanRow; verification: Verification; doc_results: Array<{ doc_type: string; label: string; status: 'verified' | 'ok' | 'missing' | 'skipped' | 'failed' | 'pending'; reason?: string | null }>;
    schedule: Aged[]; payments: Payment[]; ledger: Ledger[]; prices: Prices; wallet_balance: number; blockers: Array<{ code: string; message: string }>;
    condition: PlanRow['condition']; options: { tenures: readonly number[]; modes: readonly string[]; mode_labels: Record<string, string> };
    access: { state: 'not_started' | 'active' | 'ending_soon' | 'ended'; until: string | null; days_left: number | null; read_only: boolean; renewable: boolean; label: string };
    open_device_request: { id: string; type: string; status: string; expires_at: string } | null; immobilised: boolean;
    documents?: Array<{ id: string; label: string; group: 'customer' | 'co_borrower' | 'supporting' | 'consent'; status: 'verified' | 'pending' | 'failed' | 'uploaded'; uploaded_at: string | null; href: string | null; locked?: boolean }>;
    cards?: Array<{ type: string; label: string; status: 'verified' | 'failed' | 'pending'; detail: string | null; at: string | null }>;
    credit_report_download?: boolean;
};
type Battery = { serial: string; model: string | null; type: string | null; price: number | null; voltage_v: number | null; capacity_ah: number | null; warranty_months: number | null };
type Preview = { loan: number; schedule: { emi: number; rows: Array<{ seq: number; due_date: string; amount: number; interest_part: number; principal_part: number; balance_after: number }>; total_payable: number; total_interest: number }; violations: string[] };

const TABS = ['plan', 'verification', 'payments', 'history', 'battery'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = { plan: 'Plan & schedule', verification: 'Verification', payments: 'Payments', history: 'History', battery: 'Battery' };
const PRE_DECISION = ['checks_pending', 'waiting_wallet', 'report_pending', 'needs_decision', 'document_requested'];

const nextMonth5th = () => { const d = new Date(); d.setUTCMonth(d.getUTCMonth() + 1, 5); return d.toISOString().slice(0, 10); };
const EDIT_WINDOW_MS = 48 * 3600 * 1000;

export default function OtherFinanceFilePage() {
    const { id } = useParams<{ id: string }>();
    const { data, error, loading, reload } = useOtherFinance<Detail>(`/api/dealer/other-finance/files/${id}`);
    // Until the dealer picks a tab, pre-decision files open on Verification, the rest on Plan.
    const [tabPick, setTab] = useState<Tab | null>(null);
    const status = data?.plan.status;
    const tab: Tab = tabPick ?? (status && [...PRE_DECISION, 'rejected'].includes(status) ? 'verification' : 'plan');
    const [rec, setRec] = useState(false);
    const [cancelOpen, setCancelOpen] = useState(false);
    const [renewing, setRenewing] = useState(false);
    // Clock sampled once per load — the lint rule (react-hooks/purity) forbids Date.now() in render.
    const [now] = useState(() => Date.now());

    const renew = async () => {
        setRenewing(true);
        try {
            const r = await api<{ access_until: string; charged: number }>(`/api/dealer/other-finance/files/${id}/renew`, { method: 'POST' });
            toast.success(`Access renewed until ${fmtDate(r.access_until)}${r.charged ? ` · ${money(r.charged)} taken from the wallet` : ''}`);
            reload();
        } catch (e) { toast.error(e instanceof OfApiError ? e.message : 'Could not renew'); } finally { setRenewing(false); }
    };

    if (loading && !data) return <PageSkeleton />;
    if (error && !data) return <ErrorBox error={error} retry={reload} />;
    if (!data) return null;
    const { file, plan } = data;
    const refundOpen = plan.status === 'active' && !!plan.disbursed_at && now - new Date(plan.disbursed_at).getTime() <= data.prices.refund_days_after_dispatch * 86400000;
    const canStop = [...PRE_DECISION, 'approved'].includes(plan.status) || refundOpen;
    const progress = file.progress;
    const batteryOn = ['active', 'closed'].includes(plan.status) && !!plan.disbursed_at;

    return (
        <div className="space-y-6">
            <div>
                <nav className="text-xs text-gray-400"><Link href="/dealer-portal/other-finance" className="hover:text-[#0047AB]">Other/Self Finance</Link> / {plan.file_no}</nav>
                <div className="mt-1 flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                    <div>
                        <div className="flex flex-wrap items-center gap-2">
                            <h1 className="text-2xl font-bold text-gray-900">{file.customer}</h1>
                            <StatusChip status={plan.status} label={file.status_label} />
                            {plan.status === 'active' && plan.access_until && <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${data.access.state === 'ended' ? 'bg-gray-100 text-gray-600' : data.access.state === 'ending_soon' ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700'}`}>{data.access.label}</span>}
                            {data.immobilised && <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700"><PowerOff className="h-3 w-3" /> Battery switched off</span>}
                        </div>
                        <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-gray-500">
                            <span className="font-mono text-xs">{plan.file_no}</span>
                            {file.phone && <a href={`tel:${file.phone}`} className="inline-flex items-center gap-1 hover:text-[#0047AB]"><Phone className="h-3.5 w-3.5" />{file.phone}</a>}
                            {file.city && <span>{file.city}</span>}
                            <span>Opened {fmtDate(plan.created_at)} via {plan.channel === 'whatsapp' ? 'WhatsApp' : 'web'}</span>
                        </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <Btn href={`/dealer-portal/leads/${plan.lead_id}/kyc`} variant="secondary" size="sm"><FileCheck2 className="h-4 w-4" /> Customer KYC</Btn>
                        {plan.status === 'active' && file.full_access && <Btn size="sm" onClick={() => setRec(true)}><Receipt className="h-4 w-4" /> Record payment</Btn>}
                        {data.access.renewable && <Btn size="sm" variant={data.access.state === 'ended' ? 'primary' : 'secondary'} loading={renewing} onClick={renew}><RefreshCw className="h-4 w-4" /> Renew access{data.prices.renewal_charge ? ` · ${money(data.prices.renewal_charge)}` : ''}</Btn>}
                        {canStop && <Btn size="sm" variant="ghost" className="text-rose-600 hover:bg-rose-50" onClick={() => setCancelOpen(true)}>Stop this file</Btn>}
                    </div>
                </div>
            </div>

            {(data.access.state === 'ending_soon' || data.access.state === 'ended') && (
                <div className={`flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3 text-sm ${data.access.state === 'ended' ? 'border-gray-200 bg-gray-50 text-gray-700' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
                    <Clock className="h-4 w-4 shrink-0" />
                    <span className="font-semibold">{data.access.state === 'ended' ? 'Access period ended' : `Access period ends in ${data.access.days_left} day${data.access.days_left === 1 ? '' : 's'}`}</span>
                    <span>{data.access.state === 'ended' ? 'Battery view and switch-off requests are off; EMI recording continues.' : 'After that the battery view and switch-off requests stop; EMI recording continues.'}</span>
                    {data.access.renewable && <Btn size="sm" className="ml-auto" loading={renewing} onClick={renew}>Renew {data.prices.access_months} months{data.prices.renewal_charge ? ` · ${money(data.prices.renewal_charge)}` : ' · free'}</Btn>}
                </div>
            )}

            {plan.selling_price && plan.tenure_months && (
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                    <Stat label="Battery" value={plan.battery_model ?? '—'} sub={plan.battery_serial ?? undefined} />
                    <Stat label="Loan" value={money(plan.loan_amount)} sub={`${money(plan.selling_price)} − ${money(plan.down_payment)} down`} />
                    <Stat label="EMI" value={money(plan.emi)} sub={`× ${plan.tenure_months} months @ ${Number(plan.interest_pct)}%`} />
                    <Stat label={progress ? 'Collected' : 'First EMI'} value={progress ? money(progress.paid) : fmtDate(plan.first_due_date)} sub={progress ? `${progress.paid_count}/${progress.total_count} EMIs · ${money(progress.outstanding)} left` : undefined} bar={progress ? { v: progress.paid, m: progress.total, overdue: progress.overdue_count > 0 } : undefined} />
                </div>
            )}

            <div className="flex gap-1 overflow-x-auto border-b border-gray-200">
                {TABS.map((t) => (
                    <button key={t} disabled={t === 'battery' && !batteryOn} onClick={() => setTab(t)} title={t === 'battery' && !batteryOn ? 'Available once the battery is dispatched' : undefined}
                        className={`whitespace-nowrap border-b-2 px-4 py-2.5 text-sm font-semibold transition disabled:cursor-not-allowed ${tab === t ? 'border-[#0047AB] text-[#0047AB]' : t === 'battery' && !batteryOn ? 'border-transparent text-gray-300' : 'border-transparent text-gray-500 hover:text-gray-800'}`}>
                        {TAB_LABEL[t]}{t === 'battery' && data.open_device_request && <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700">request</span>}{t === 'battery' && data.immobilised && <span className="ml-1.5 rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">off</span>}
                        {t === 'payments' && data.payments.length > 0 && <span className="ml-1.5 rounded-full bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold text-gray-500">{data.payments.filter((p) => !p.reversed_at).length}</span>}
                    </button>
                ))}
            </div>

            {tab === 'plan' && <PlanTab d={data} reload={reload} onRecord={() => setRec(true)} />}
            {tab === 'verification' && <VerificationTab d={data} reload={reload} />}
            {tab === 'payments' && <PaymentsTab d={data} reload={reload} onRecord={() => setRec(true)} />}
            {tab === 'history' && <HistoryTab d={data} />}
            {tab === 'battery' && batteryOn && <BatteryTab planId={plan.id} fileNo={plan.file_no} onChanged={reload} />}

            <RecordPaymentModal open={rec} onClose={() => setRec(false)} planId={plan.id} fileNo={plan.file_no} customer={file.customer} suggestedAmount={progress?.next_due?.remaining ?? null} onRecorded={reload} />
            <CancelModal open={cancelOpen} onClose={() => setCancelOpen(false)} d={data} reload={reload} />
        </div>
    );
}

function Stat({ label, value, sub, bar }: { label: string; value: ReactNode; sub?: string; bar?: { v: number; m: number; overdue: boolean } }) {
    return (
        <Card className="p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">{label}</p>
            <p className="mt-1 truncate text-lg font-bold text-gray-900">{value}</p>
            {sub && <p className="truncate text-xs text-gray-500">{sub}</p>}
            {bar && <div className="mt-2"><Progress value={bar.v} max={bar.m} tone={bar.overdue ? 'rose' : 'blue'} /></div>}
        </Card>
    );
}

// ── Verification ─────────────────────────────────────────────────────────────
function ScoreRing({ score }: { score: number | null }) {
    const pct = score == null ? 0 : Math.max(0, Math.min(1, (score - 300) / 600));
    const r = 44, c = 2 * Math.PI * r;
    const color = score == null ? '#D1D5DB' : score >= 750 ? '#059669' : score >= 650 ? '#D97706' : '#DC2626';
    return (
        <div className="relative h-28 w-28 shrink-0">
            <svg viewBox="0 0 100 100" className="h-28 w-28 -rotate-90">
                <circle cx="50" cy="50" r={r} fill="none" stroke="#F3F4F6" strokeWidth="9" />
                <circle cx="50" cy="50" r={r} fill="none" stroke={color} strokeWidth="9" strokeLinecap="round" strokeDasharray={`${c * pct} ${c}`} className="transition-all duration-700" />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-2xl font-extrabold" style={{ color }}>{score ?? '—'}</span>
                <span className="text-[10px] font-medium uppercase tracking-wide text-gray-400">{score == null ? 'not run' : score >= 750 ? 'good' : score >= 650 ? 'fair' : 'low'}</span>
            </div>
        </div>
    );
}

const DOC_GROUP_LABEL: Record<string, string> = { customer: 'Customer KYC', co_borrower: 'Co-borrower', supporting: 'Supporting documents', consent: 'Consent' };

function VerificationDetails({ d }: { d: Detail }) {
    const cards = d.cards ?? [];
    const docs = d.documents ?? [];
    const groups = ['customer', 'co_borrower', 'supporting', 'consent'].map((g) => ({ g, rows: docs.filter((x) => x.group === g) })).filter((x) => x.rows.length > 0);
    return (
        <div className="grid gap-4 lg:grid-cols-2">
            <Card className="p-5">
                <h3 className="flex items-center gap-2 text-sm font-bold text-gray-900"><ShieldCheck className="h-4 w-4 text-[#0047AB]" /> Verification checks</h3>
                {cards.length === 0 ? <p className="mt-3 text-sm text-gray-500">No verification has run yet.</p> : (
                    <ul className="mt-3 divide-y divide-gray-50">
                        {cards.map((c) => (
                            <li key={c.type} className="flex items-start justify-between gap-3 py-2.5 text-sm">
                                <div className="flex items-start gap-2">
                                    {c.status === 'verified' ? <CheckCircle2 className="mt-0.5 h-4 w-4 text-emerald-600" /> : c.status === 'failed' ? <XCircle className="mt-0.5 h-4 w-4 text-rose-500" /> : <Clock className="mt-0.5 h-4 w-4 text-gray-400" />}
                                    <div><p className="font-medium text-gray-800">{c.label}</p>{c.detail && <p className="text-xs text-gray-500">{c.detail}</p>}</div>
                                </div>
                                <div className="text-right">
                                    <span className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-bold ${c.status === 'verified' ? 'bg-emerald-50 text-emerald-700' : c.status === 'failed' ? 'bg-rose-50 text-rose-700' : 'bg-gray-100 text-gray-600'}`}>{c.status === 'verified' ? 'Verified' : c.status === 'failed' ? 'Failed' : 'Pending'}</span>
                                    {c.at && <p className="mt-0.5 text-[11px] text-gray-400">{fmtDateTime(c.at)}</p>}
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
            </Card>

            <Card className="p-5">
                <h3 className="flex items-center gap-2 text-sm font-bold text-gray-900"><FileText className="h-4 w-4 text-[#0047AB]" /> All documents</h3>
                {groups.length === 0 ? <p className="mt-3 text-sm text-gray-500">No documents uploaded yet.</p> : groups.map(({ g, rows }) => (
                    <div key={g} className="mt-3">
                        <p className="text-[11px] font-bold uppercase tracking-wide text-gray-400">{DOC_GROUP_LABEL[g]}</p>
                        <ul className="mt-1 divide-y divide-gray-50">
                            {rows.map((x) => (
                                <li key={x.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                                    <div className="min-w-0">
                                        <p className="truncate font-medium text-gray-800">{x.label}</p>
                                        <p className="text-[11px] text-gray-400">{x.status === 'verified' ? 'Verified' : x.status === 'failed' ? 'Rejected' : x.status === 'pending' ? 'Verification pending' : 'Uploaded'}{x.uploaded_at ? ` · ${fmtDateTime(x.uploaded_at)}` : ''}</p>
                                    </div>
                                    {x.href ? (
                                        <div className="flex shrink-0 gap-1.5">
                                            <a href={x.href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1 text-xs font-semibold text-gray-700 hover:bg-gray-50"><ExternalLink className="h-3.5 w-3.5" /> View</a>
                                            <a href={x.href} download className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1 text-xs font-semibold text-[#0047AB] hover:bg-blue-50"><Download className="h-3.5 w-3.5" /> Download</a>
                                        </div>
                                    ) : <span className="shrink-0 text-[11px] text-gray-400">{x.locked ? 'Not uploaded by you — opens for iTarang only' : 'Not available'}</span>}
                                </li>
                            ))}
                        </ul>
                    </div>
                ))}
            </Card>
        </div>
    );
}

function VerificationTab({ d, reload }: { d: Detail; reload: () => void }) {
    const v = d.verification; const p = d.plan;
    const [busy, setBusy] = useState(false);
    const needed = d.prices.processing_charge;
    const recheck = async () => {
        setBusy(true);
        try { const r = await api<{ message: string }>(`/api/dealer/other-finance/files/${p.id}/recheck`, { method: 'POST' }); toast.success(r.message ?? 'Checked'); reload(); }
        catch (e) { toast.error(e instanceof OfApiError ? e.message : 'Could not re-check'); } finally { setBusy(false); }
    };
    const decisionTone = p.status === 'rejected' ? 'rose' : p.status === 'document_requested' ? 'amber' : ['approved', 'active', 'closed'].includes(p.status) ? 'emerald' : 'gray';
    return (
        <div className="space-y-4">
            {p.status === 'waiting_wallet' && (
                <Card className="flex flex-col gap-4 border-amber-200 bg-gradient-to-br from-amber-50 to-orange-50 p-5 md:flex-row md:items-center md:justify-between">
                    <div className="flex items-start gap-3"><div className="rounded-xl bg-amber-100 p-2.5 text-amber-700"><AlertTriangle className="h-5 w-5" /></div><div><p className="font-bold text-amber-900">Credit report waiting — recharge {money(needed)}</p><p className="mt-0.5 text-sm text-amber-800">Your wallet has {money(d.wallet_balance)}. The customer’s credit report runs the moment the balance covers {money(needed)}; the file then goes to iTarang for a decision.</p></div></div>
                    <div className="flex gap-2"><Btn href="/dealer-portal/other-finance/wallet">Recharge now</Btn><Btn variant="secondary" onClick={recheck} loading={busy}><RefreshCw className="h-4 w-4" /> Re-check</Btn></div>
                </Card>
            )}
            {p.status === 'document_requested' && (
                <Card className="flex flex-col gap-4 border-amber-200 bg-amber-50 p-5 md:flex-row md:items-center md:justify-between">
                    <div className="flex items-start gap-3"><div className="rounded-xl bg-amber-100 p-2.5 text-amber-700"><FileCheck2 className="h-5 w-5" /></div><div><p className="font-bold text-amber-900">iTarang needs a document</p><p className="mt-0.5 text-sm text-amber-800">{v?.requested_doc ?? 'See the note from iTarang.'}{v?.decision_reason ? ` — ${v.decision_reason}` : ''}</p><p className="mt-1 text-xs text-amber-700">Upload it on the customer’s KYC page, then tap re-check.</p></div></div>
                    <div className="flex gap-2"><Btn href={`/dealer-portal/leads/${p.lead_id}/kyc`} variant="secondary">Open KYC</Btn><Btn onClick={recheck} loading={busy}><RefreshCw className="h-4 w-4" /> Documents uploaded — re-check</Btn></div>
                </Card>
            )}
            {(p.status === 'rejected' || p.status === 'cancelled') && (
                <Card className={`p-5 ${p.status === 'rejected' ? 'border-rose-200 bg-rose-50' : 'bg-gray-50'}`}>
                    <p className={`font-bold ${p.status === 'rejected' ? 'text-rose-900' : 'text-gray-800'}`}>{p.status === 'rejected' ? 'Not approved by iTarang' : 'File stopped'}</p>
                    <p className="mt-1 text-sm text-gray-700">{p.close_reason ?? v?.decision_reason ?? '—'}</p>
                    {p.closed_at && <p className="mt-1 text-xs text-gray-500">{fmtDateTime(p.closed_at)}{v?.decided_by_name ? ` · ${v.decided_by_name}` : ''}</p>}
                </Card>
            )}

            <div className="grid gap-4 lg:grid-cols-3">
                <Card className="p-5">
                    <h3 className="flex items-center gap-2 text-sm font-bold text-gray-900"><ShieldCheck className="h-4 w-4 text-[#0047AB]" /> Credit report</h3>
                    <div className="mt-4 flex items-center gap-5"><ScoreRing score={v?.credit_score ?? null} />
                        <div className="text-sm text-gray-600">
                            <p className="font-semibold text-gray-900">{v?.credit_report_status === 'done' || v?.credit_report_status === 'success' ? 'Report received' : v?.credit_report_status === 'failed' ? 'Report failed' : v?.credit_report_status === 'running' ? 'Running…' : 'Not run yet'}</p>
                            <p className="mt-1 text-xs">{v?.credit_report_mode === 'auto' ? 'Runs automatically once consent + wallet are in.' : 'iTarang runs it by hand for your dealership.'}</p>
                            {v?.credit_report_run_at && <p className="mt-1 text-xs text-gray-400">{fmtDateTime(v.credit_report_run_at)}{v.credit_report_runs > 1 ? ` · ${v.credit_report_runs} runs` : ''}</p>}
                            {v?.credit_report_error && <p className="mt-1 text-xs text-rose-600">{v.credit_report_error}</p>}
                            <p className="mt-2 text-xs text-gray-400">Charged {money(d.prices.processing_charge)} once, on success.</p>
                            {d.credit_report_download && <a href={`/api/dealer/other-finance/files/${p.id}/credit-report`} className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-semibold text-[#0047AB] hover:bg-blue-50"><Download className="h-3.5 w-3.5" /> Download credit report</a>}
                        </div>
                    </div>
                </Card>

                <Card className="p-5">
                    <h3 className="flex items-center gap-2 text-sm font-bold text-gray-900"><FileCheck2 className="h-4 w-4 text-[#0047AB]" /> Documents</h3>
                    {d.doc_results.length === 0 ? <p className="mt-3 text-sm text-gray-500">Checked after the customer signs consent.</p> : (
                        <ul className="mt-3 space-y-2">
                            {d.doc_results.map((r) => (
                                <li key={r.doc_type} className="flex items-start gap-2 text-sm">
                                    {r.status === 'verified' || r.status === 'ok' ? <CheckCircle2 className="mt-0.5 h-4 w-4 text-emerald-600" /> : r.status === 'skipped' ? <Clock className="mt-0.5 h-4 w-4 text-gray-400" /> : <XCircle className="mt-0.5 h-4 w-4 text-rose-500" />}
                                    <div><span className="font-medium text-gray-800">{r.label}</span><span className={`ml-2 text-xs ${r.status === 'verified' || r.status === 'ok' ? 'text-emerald-700' : r.status === 'skipped' || r.status === 'pending' ? 'text-gray-500' : 'text-rose-600'}`}>{r.status === 'verified' ? 'verified' : r.status === 'ok' ? 'received' : r.status === 'pending' ? 'received — verification pending' : r.status}</span>{r.reason && <p className="text-xs text-gray-500">{r.reason}</p>}</div>
                                </li>
                            ))}
                        </ul>
                    )}
                </Card>

                <Card className="p-5">
                    <h3 className="flex items-center gap-2 text-sm font-bold text-gray-900"><Landmark className="h-4 w-4 text-[#0047AB]" /> iTarang decision</h3>
                    {!v?.decision ? (
                        <div className="mt-3 text-sm text-gray-500">{p.status === 'needs_decision' ? <span className="inline-flex items-center gap-2 rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700"><Clock className="h-3.5 w-3.5" /> With iTarang — usually within a working day</span> : 'Waiting for the checks above.'}</div>
                    ) : (
                        <div className="mt-3 space-y-2 text-sm">
                            <span className={`inline-flex rounded-full px-3 py-1 text-xs font-bold ${decisionTone === 'emerald' ? 'bg-emerald-50 text-emerald-700' : decisionTone === 'rose' ? 'bg-rose-50 text-rose-700' : decisionTone === 'amber' ? 'bg-amber-50 text-amber-800' : 'bg-gray-100 text-gray-700'}`}>
                                {v.decision === 'approved' ? 'Approved' : v.decision === 'approved_with_condition' ? 'Approved with a condition' : v.decision === 'ask_document' ? 'Document requested' : 'Rejected'}
                            </span>
                            {d.condition?.text && <p className="rounded-xl bg-amber-50 px-3 py-2 text-amber-900"><b>Condition:</b> {d.condition.text}</p>}
                            {(d.condition?.min_down_pct || d.condition?.max_tenure || d.condition?.max_loan) ? (
                                <ul className="text-xs text-gray-600">{d.condition?.min_down_pct ? <li>• Down payment at least {d.condition.min_down_pct}%</li> : null}{d.condition?.max_tenure ? <li>• Tenure up to {d.condition.max_tenure} months</li> : null}{d.condition?.max_loan ? <li>• Loan up to {money(d.condition.max_loan)}</li> : null}</ul>
                            ) : null}
                            {v.decision_reason && v.decision !== 'ask_document' && <p className="text-gray-600">{v.decision_reason}</p>}
                            <p className="text-xs text-gray-400">{fmtDateTime(v.decided_at)}{v.decided_by_name ? ` · ${v.decided_by_name === 'System' ? 'automatic' : v.decided_by_name}` : ''}</p>
                        </div>
                    )}
                </Card>
            </div>

            <VerificationDetails d={d} />

            {d.blockers.filter((b) => b.code !== 'rerun_window').length > 0 && (
                <Card className="p-5">
                    <h3 className="text-sm font-bold text-gray-900">What is holding the file</h3>
                    <ul className="mt-2 space-y-1.5">{d.blockers.filter((b) => b.code !== 'rerun_window').map((b) => <li key={b.code} className="flex items-start gap-2 text-sm text-gray-700"><AlertTriangle className="mt-0.5 h-4 w-4 text-amber-500" />{b.message}</li>)}</ul>
                    {p.status === 'checks_pending' && <Btn className="mt-3" variant="secondary" size="sm" onClick={recheck} loading={busy}><RefreshCw className="h-3.5 w-3.5" /> Re-check now</Btn>}
                </Card>
            )}
        </div>
    );
}

// ── Plan ─────────────────────────────────────────────────────────────────────
function PlanTab({ d, reload, onRecord }: { d: Detail; reload: () => void; onRecord: () => void }) {
    const p = d.plan;
    const planSaved = !!(p.selling_price && p.tenure_months && p.emi);
    if (PRE_DECISION.includes(p.status)) {
        return <Card><EmptyState title="The plan is entered after iTarang approves" body="Once the customer is verified you will enter the battery, price, down payment and tenure here, and the customer confirms by OTP." /></Card>;
    }
    if (p.status === 'rejected' || p.status === 'cancelled') return <Card><EmptyState title={p.status === 'rejected' ? 'This file was not approved' : 'This file was stopped'} body={p.close_reason ?? undefined} /></Card>;
    if (p.status === 'approved' && !planSaved) return <PlanForm d={d} reload={reload} />;
    if (p.status === 'approved' && !p.otp_verified_at) return <><PlanSummary d={d} /><OtpCard d={d} reload={reload} /></>;
    if (p.status === 'approved') return <><PlanSummary d={d} /><DispatchCard d={d} reload={reload} /></>;
    return <ScheduleTable d={d} onRecord={onRecord} />;
}

function PlanSummary({ d }: { d: Detail }) {
    const p = d.plan;
    return (
        <Card className="p-5">
            <div className="flex items-start justify-between gap-3">
                <div><h3 className="text-sm font-bold text-gray-900">Plan saved</h3><p className="text-xs text-gray-500">{p.battery_model} · {p.battery_serial}</p></div>
                {!p.otp_verified_at && <Btn size="sm" variant="secondary" onClick={() => toast.message('To change the plan, stop this file and start again — the customer confirms the final numbers by OTP.')}><Pencil className="h-3.5 w-3.5" /> Change</Btn>}
            </div>
            <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                <div><dt className="text-xs text-gray-500">Selling price</dt><dd className="font-semibold">{money(p.selling_price)}</dd></div>
                <div><dt className="text-xs text-gray-500">Down payment</dt><dd className="font-semibold">{money(p.down_payment)}</dd></div>
                <div><dt className="text-xs text-gray-500">Loan</dt><dd className="font-semibold">{money(p.loan_amount)}</dd></div>
                <div><dt className="text-xs text-gray-500">EMI</dt><dd className="font-semibold">{money(p.emi)} × {p.tenure_months} @ {Number(p.interest_pct)}%</dd></div>
                <div><dt className="text-xs text-gray-500">First EMI</dt><dd className="font-semibold">{fmtDate(p.first_due_date)}</dd></div>
                <div><dt className="text-xs text-gray-500">Total payable</dt><dd className="font-semibold">{money(Number(p.emi) * Number(p.tenure_months) + Number(p.down_payment))}</dd></div>
            </dl>
        </Card>
    );
}

function PlanForm({ d, reload }: { d: Detail; reload: () => void }) {
    const p = d.plan;
    const [stock, setStock] = useState<Battery[] | null>(null);
    const [serial, setSerial] = useState('');
    const [price, setPrice] = useState('');
    const [down, setDown] = useState('');
    const [tenure, setTenure] = useState<number>(12);
    const [rate, setRate] = useState('18');
    const [firstDue, setFirstDue] = useState(nextMonth5th());
    const [preview, setPreview] = useState<Preview | null>(null);
    const [previewing, setPreviewing] = useState(false);
    const [saving, setSaving] = useState(false);
    const [showAll, setShowAll] = useState(false);

    useEffect(() => { api<{ batteries: Battery[] }>('/api/dealer/other-finance/stock').then((r) => setStock(r.batteries)).catch(() => setStock([])); }, []);

    const body = useMemo(() => ({ battery_serial: serial, selling_price: Number(price), down_payment: Number(down || 0), tenure_months: tenure, interest_pct: Number(rate), first_due_date: firstDue || null }), [serial, price, down, tenure, rate, firstDue]);

    useEffect(() => {
        if (!(Number(price) > 0)) { setPreview(null); return; }
        setPreviewing(true);
        const t = setTimeout(() => {
            api<Preview>(`/api/dealer/other-finance/files/${p.id}/plan`, { method: 'POST', json: { ...body, preview: true } })
                .then(setPreview).catch(() => setPreview(null)).finally(() => setPreviewing(false));
        }, 350);
        return () => clearTimeout(t);
    }, [body, p.id, price]);

    const pickBattery = (s: string) => { setSerial(s); const b = stock?.find((x) => x.serial === s); if (b?.price && !price) setPrice(String(Math.round(b.price))); };
    const setDownPct = (pct: number) => { const pr = Number(price); if (pr > 0) setDown(String(Math.round((pr * pct) / 100))); };

    const save = async () => {
        if (!serial) { toast.error('Pick the battery from your stock'); return; }
        setSaving(true);
        try { await api(`/api/dealer/other-finance/files/${p.id}/plan`, { method: 'POST', json: body }); toast.success('Plan saved — now send the code to the customer'); reload(); }
        catch (e) { toast.error(e instanceof OfApiError ? e.message : 'Could not save the plan'); } finally { setSaving(false); }
    };

    const rows = preview?.schedule.rows ?? [];
    const good = !!preview && preview.violations.length === 0;
    return (
        <div className="grid gap-4 lg:grid-cols-5">
            <Card className="p-5 lg:col-span-3">
                <h3 className="text-sm font-bold text-gray-900">Enter the plan</h3>
                <p className="mt-0.5 text-xs text-gray-500">You lend and collect; iTarang records it. The customer confirms these numbers by OTP.</p>
                {d.condition?.text && <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900"><b>iTarang’s condition:</b> {d.condition.text}</p>}
                <div className="mt-4 space-y-4">
                    <Field label="Battery (from your stock)">
                        {stock === null ? <div className="h-11 animate-pulse rounded-xl bg-gray-100" /> : stock.length === 0 ? <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">No available batteries in stock. Add stock first.</p> : (
                            <select className={inputCls} value={serial} onChange={(e) => pickBattery(e.target.value)}>
                                <option value="">Pick a battery…</option>
                                {stock.map((b) => <option key={b.serial} value={b.serial}>{b.model ?? b.type ?? 'Battery'} · {b.serial}{b.price ? ` · ${money(b.price)}` : ''}</option>)}
                            </select>
                        )}
                    </Field>
                    <div className="grid gap-4 sm:grid-cols-2">
                        <Field label="Selling price (₹)"><input className={inputCls} type="number" inputMode="numeric" min={1} value={price} onChange={(e) => setPrice(e.target.value)} placeholder="e.g. 120000" /></Field>
                        <Field label="Down payment (₹)">
                            <input className={inputCls} type="number" inputMode="numeric" min={0} value={down} onChange={(e) => setDown(e.target.value)} placeholder="e.g. 30000" />
                            <div className="mt-2 flex gap-1.5">{[10, 20, 30].map((pc) => <button key={pc} type="button" onClick={() => setDownPct(pc)} className="rounded-full bg-gray-100 px-2.5 py-1 text-xs font-semibold text-gray-600 hover:bg-blue-50 hover:text-[#0047AB]">{pc}%</button>)}</div>
                        </Field>
                    </div>
                    <Field label="Tenure (months)"><Pills options={d.options.tenures} value={tenure} onChange={setTenure} render={(m) => `${m} mo`} /></Field>
                    <div className="grid gap-4 sm:grid-cols-2">
                        <Field label="Interest (% per year)" hint="Reducing balance"><input className={inputCls} type="number" step="0.5" min={0} max={60} value={rate} onChange={(e) => setRate(e.target.value)} /></Field>
                        <Field label="First EMI date"><input className={inputCls} type="date" min={todayIso()} value={firstDue} onChange={(e) => setFirstDue(e.target.value)} /></Field>
                    </div>
                </div>
                {preview?.violations.length ? <ul className="mt-4 space-y-1 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{preview.violations.map((v) => <li key={v}>• {v}</li>)}</ul> : null}
                <div className="mt-5 flex items-center gap-3">
                    <Btn onClick={save} loading={saving} disabled={!serial || !good || previewing}>Save plan</Btn>
                    <span className="text-xs text-gray-400">Next: the customer confirms by OTP.</span>
                </div>
            </Card>

            <div className="space-y-4 lg:col-span-2">
                <div className="rounded-2xl bg-gradient-to-br from-[#0047AB] to-[#1D4ED8] p-5 text-white shadow-lg">
                    <p className="text-xs font-medium uppercase tracking-wide text-white/70">Monthly EMI</p>
                    <p className="mt-1 text-4xl font-extrabold">{good ? money(preview.schedule.emi) : '—'}</p>
                    <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
                        <div><p className="text-white/70">Loan</p><p className="font-semibold">{preview ? money(preview.loan) : '—'}</p></div>
                        <div><p className="text-white/70">Tenure</p><p className="font-semibold">{tenure} months</p></div>
                        <div><p className="text-white/70">Total payable</p><p className="font-semibold">{good ? money(preview.schedule.total_payable) : '—'}</p></div>
                        <div><p className="text-white/70">Interest</p><p className="font-semibold">{good ? money(preview.schedule.total_interest) : '—'}</p></div>
                    </div>
                </div>
                {rows.length > 0 && (
                    <Card className="overflow-hidden">
                        <div className="flex items-center justify-between px-4 py-3"><h4 className="text-sm font-bold text-gray-900">Schedule preview</h4><button onClick={() => setShowAll((s) => !s)} className="text-xs font-semibold text-[#0047AB]">{showAll ? 'Show less' : `Show all ${rows.length}`}</button></div>
                        <table className="w-full text-xs">
                            <thead className="bg-gray-50 text-left text-gray-500"><tr><th className="px-4 py-2">#</th><th className="px-2 py-2">Due</th><th className="px-2 py-2 text-right">EMI</th><th className="px-2 py-2 text-right">Interest</th><th className="px-4 py-2 text-right">Balance</th></tr></thead>
                            <tbody className="divide-y divide-gray-50">{(showAll ? rows : rows.slice(0, 4)).map((r) => <tr key={r.seq}><td className="px-4 py-1.5 text-gray-500">{r.seq}</td><td className="px-2 py-1.5">{fmtDate(r.due_date, { day: 'numeric', month: 'short', year: '2-digit' })}</td><td className="px-2 py-1.5 text-right font-medium">{money(r.amount)}</td><td className="px-2 py-1.5 text-right text-gray-500">{money(r.interest_part)}</td><td className="px-4 py-1.5 text-right text-gray-500">{money(r.balance_after)}</td></tr>)}</tbody>
                        </table>
                    </Card>
                )}
            </div>
        </div>
    );
}

function OtpCard({ d, reload }: { d: Detail; reload: () => void }) {
    const p = d.plan;
    const [channel, setChannel] = useState<'whatsapp' | 'sms' | 'call'>('whatsapp');
    const [sent, setSent] = useState<{ channel?: string; devOtp?: string; maskedPhone?: string } | null>(null);
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState<'send' | 'verify' | null>(null);
    const [err, setErr] = useState<string | null>(null);
    const send = async () => {
        setBusy('send'); setErr(null);
        try { const r = await api<{ channel?: string; devOtp?: string; maskedPhone?: string }>(`/api/dealer/other-finance/files/${p.id}/otp`, { method: 'POST', json: { prefer: channel } }); setSent(r); toast.success('Code sent to the customer'); }
        catch (e) { setErr(e instanceof OfApiError ? e.message : 'Could not send the code'); } finally { setBusy(null); }
    };
    const verify = async () => {
        setBusy('verify'); setErr(null);
        try { await api(`/api/dealer/other-finance/files/${p.id}/otp`, { method: 'PUT', json: { code } }); toast.success('Customer confirmed the plan'); reload(); }
        catch (e) { setErr(e instanceof OfApiError ? `${e.message}${e.extra.attemptsLeft != null ? ` (${e.extra.attemptsLeft} tries left)` : ''}` : 'Wrong code'); } finally { setBusy(null); }
    };
    return (
        <Card className="p-5">
            <h3 className="flex items-center gap-2 text-sm font-bold text-gray-900"><MessageSquare className="h-4 w-4 text-[#0047AB]" /> Customer confirms the plan</h3>
            <p className="mt-1 text-sm text-gray-500">A one-time code goes to {d.file.phone ?? 'the customer’s phone'}. Enter it below once the customer reads it out.</p>
            {!sent ? (
                <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
                    <Field label="Send by"><Pills options={['whatsapp', 'sms', 'call'] as const} value={channel} onChange={setChannel} render={(c) => (c === 'whatsapp' ? 'WhatsApp' : c === 'sms' ? 'SMS' : 'Voice call')} /></Field>
                    <Btn onClick={send} loading={busy === 'send'}>Send code</Btn>
                </div>
            ) : (
                <div className="mt-4 space-y-3">
                    <p className="text-xs text-emerald-700">Sent by {sent.channel ?? channel}{sent.maskedPhone ? ` to ${sent.maskedPhone}` : ''}. {sent.devOtp && <span className="ml-1 rounded bg-gray-900 px-1.5 py-0.5 font-mono text-white">dev code {sent.devOtp}</span>}</p>
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                        <Field label="Code"><input className={`${inputCls} w-48 text-center text-lg tracking-[0.4em]`} inputMode="numeric" maxLength={8} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="••••••" /></Field>
                        <Btn onClick={verify} loading={busy === 'verify'} disabled={code.length < 4}>Confirm</Btn>
                        <button onClick={send} disabled={busy !== null} className="text-sm font-semibold text-[#0047AB] disabled:opacity-50">Resend</button>
                    </div>
                </div>
            )}
            {err && <p className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
        </Card>
    );
}

function DispatchCard({ d, reload }: { d: Detail; reload: () => void }) {
    const p = d.plan;
    const [received, setReceived] = useState(true);
    const [amount, setAmount] = useState(String(Math.round(Number(p.down_payment ?? 0))));
    const [mode, setMode] = useState<string>('upi');
    const [reference, setReference] = useState('');
    const [busy, setBusy] = useState(false);
    const [done, setDone] = useState<{ access_until: string; warranty_id: string; charged: number } | null>(null);
    const needed = d.prices.disbursal_charge;
    const short = d.wallet_balance < needed;
    const go = async () => {
        setBusy(true);
        try {
            const r = await api<{ access_until: string; warranty_id: string; charged: number }>(`/api/dealer/other-finance/files/${p.id}/dispatch`, { method: 'POST', json: { down_payment: received && Number(amount) > 0 ? { amount: Number(amount), mode, reference: reference || null } : null } });
            setDone(r); toast.success('Battery dispatched — the plan is active');
            setTimeout(reload, 1800);
        } catch (e) { toast.error(e instanceof OfApiError ? e.message : 'Could not dispatch'); } finally { setBusy(false); }
    };
    if (done) {
        return (
            <Card className="overflow-hidden">
                <div className="bg-gradient-to-br from-emerald-500 to-teal-600 p-6 text-white"><PartyPopper className="h-8 w-8" /><h3 className="mt-2 text-xl font-bold">Plan is active</h3><p className="text-sm text-emerald-50">The battery is dispatched and the EMI schedule is live.</p></div>
                <dl className="grid grid-cols-1 gap-3 p-5 text-sm sm:grid-cols-3"><div><dt className="text-xs text-gray-500">Access until</dt><dd className="font-semibold">{fmtDate(done.access_until)}</dd></div><div><dt className="text-xs text-gray-500">Warranty</dt><dd className="font-mono text-xs font-semibold">{done.warranty_id}</dd></div><div><dt className="text-xs text-gray-500">Wallet charged</dt><dd className="font-semibold">{money(done.charged)}</dd></div></dl>
            </Card>
        );
    }
    return (
        <Card className="p-5">
            <h3 className="flex items-center gap-2 text-sm font-bold text-gray-900"><BatteryCharging className="h-4 w-4 text-[#0047AB]" /> Down payment & dispatch</h3>
            <p className="mt-1 text-sm text-gray-500">Customer confirmed by OTP. Record the down payment, then dispatch {p.battery_model} ({p.battery_serial}). iTarang charges {money(needed)} from your wallet now.</p>
            {short && <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">Wallet balance {money(d.wallet_balance)} is too low — this needs {money(needed)}. <Link href="/dealer-portal/other-finance/wallet" className="font-semibold underline">Recharge</Link></p>}
            <div className="mt-4 space-y-4">
                <div className="flex gap-2">{[true, false].map((v) => <button key={String(v)} onClick={() => setReceived(v)} className={`rounded-full border px-3.5 py-1.5 text-sm font-semibold ${received === v ? 'border-[#0047AB] bg-[#0047AB] text-white' : 'border-gray-200 text-gray-700'}`}>{v ? 'Down payment received' : 'Collect later'}</button>)}</div>
                {received && (
                    <div className="grid gap-4 sm:grid-cols-3">
                        <Field label="Amount (₹)"><input className={inputCls} type="number" min={0} value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
                        <Field label="Paid by"><select className={inputCls} value={mode} onChange={(e) => setMode(e.target.value)}>{d.options.modes.map((m) => <option key={m} value={m}>{d.options.mode_labels[m] ?? MODE_LABELS[m] ?? m}</option>)}</select></Field>
                        <Field label="Reference" hint="Optional"><input className={inputCls} value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
                    </div>
                )}
                <Btn onClick={go} loading={busy} disabled={short}><CheckCircle2 className="h-4 w-4" /> Confirm & dispatch</Btn>
            </div>
        </Card>
    );
}

function ScheduleTable({ d, onRecord }: { d: Detail; onRecord: () => void }) {
    const rows = d.schedule; const pr = d.file.progress;
    return (
        <Card>
            <div className="flex flex-col gap-3 border-b border-gray-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div><h3 className="text-sm font-bold text-gray-900">EMI schedule</h3>{pr && <p className="text-xs text-gray-500">{pr.paid_count}/{pr.total_count} paid · {money(pr.outstanding)} outstanding{pr.overdue_count ? <span className="text-rose-600"> · {pr.overdue_count} overdue ({money(pr.overdue_amount)})</span> : ''}</p>}</div>
                {d.plan.status === 'active' && d.file.full_access && <Btn size="sm" onClick={onRecord}><Receipt className="h-3.5 w-3.5" /> Record payment</Btn>}
            </div>
            <div className="overflow-x-auto">
                <table className="w-full text-sm">
                    <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500"><tr><th className="px-5 py-3">#</th><th className="px-3 py-3">Due</th><th className="px-3 py-3 text-right">EMI</th><th className="hidden px-3 py-3 text-right sm:table-cell">Paid</th><th className="px-3 py-3 text-right">Remaining</th><th className="px-3 py-3">Status</th></tr></thead>
                    <tbody className="divide-y divide-gray-50">
                        {rows.map((r) => (
                            <tr key={r.id} className={r.aged.overdue_days > 0 && r.aged.remaining > 0 ? 'bg-rose-50/40' : ''}>
                                <td className="px-5 py-2.5 text-gray-500">{r.seq}</td>
                                <td className="whitespace-nowrap px-3 py-2.5">{fmtDate(r.due_date)}{r.aged.overdue_days > 0 && r.aged.remaining > 0 && <div className="text-[11px] font-semibold text-rose-600">{r.aged.overdue_days} d late</div>}</td>
                                <td className="px-3 py-2.5 text-right font-medium">{money(r.amount_num)}</td>
                                <td className="hidden px-3 py-2.5 text-right text-gray-600 sm:table-cell">{r.paid_num ? money(r.paid_num) : '—'}</td>
                                <td className="px-3 py-2.5 text-right font-semibold text-gray-900">{r.aged.remaining ? money(r.aged.remaining) : <span className="text-emerald-600">✓</span>}</td>
                                <td className="px-3 py-2.5"><AgedChip status={r.aged.status} label={r.aged.label} /></td>
                            </tr>
                        ))}
                    </tbody>
                    {pr && <tfoot className="bg-gray-50 text-sm font-semibold"><tr><td className="px-5 py-3" colSpan={2}>Total</td><td className="px-3 py-3 text-right">{money(pr.total)}</td><td className="hidden px-3 py-3 text-right sm:table-cell">{money(pr.paid)}</td><td className="px-3 py-3 text-right">{money(pr.outstanding)}</td><td /></tr></tfoot>}
                </table>
            </div>
        </Card>
    );
}

// ── Payments ─────────────────────────────────────────────────────────────────
function PaymentsTab({ d, reload, onRecord }: { d: Detail; reload: () => void; onRecord: () => void }) {
    const [edit, setEdit] = useState<Payment | null>(null);
    const [now] = useState(() => Date.now());
    const canRecord = d.plan.status === 'active' && d.file.full_access;
    return (
        <Card>
            <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4"><h3 className="text-sm font-bold text-gray-900">Payments</h3>{canRecord && <Btn size="sm" onClick={onRecord}><Receipt className="h-3.5 w-3.5" /> Record payment</Btn>}</div>
            {d.payments.length === 0 ? <EmptyState title="No payments yet" body={canRecord ? 'Record the first EMI when the customer pays.' : undefined} /> : (
                <div className="divide-y divide-gray-50">
                    {d.payments.map((pm) => {
                        const editable = !pm.reversed_at && now - new Date(pm.recorded_at).getTime() < EDIT_WINDOW_MS && d.file.full_access;
                        return (
                            <div key={pm.id} className={`flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between ${pm.reversed_at ? 'opacity-60' : ''}`}>
                                <div className="flex items-start gap-3">
                                    <div className={`rounded-xl p-2 ${pm.reversed_at ? 'bg-gray-100 text-gray-400' : pm.kind === 'down_payment' ? 'bg-indigo-50 text-indigo-600' : 'bg-emerald-50 text-emerald-600'}`}><Receipt className="h-4 w-4" /></div>
                                    <div>
                                        <p className="text-sm font-semibold text-gray-900">{money(pm.amount)} <span className="text-xs font-normal text-gray-500">· {MODE_LABELS[pm.mode] ?? pm.mode}{pm.kind === 'down_payment' ? ' · down payment' : ''}</span>{pm.reversed_at && <span className="ml-2 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700">Reversed</span>}</p>
                                        <p className="text-xs text-gray-500">Paid {fmtDate(pm.paid_on)}{pm.reference ? ` · ${pm.reference}` : ''}{pm.note ? ` · ${pm.note}` : ''}</p>
                                        <p className="text-[11px] text-gray-400">Recorded {fmtDateTime(pm.recorded_at)}{pm.recorded_by_name ? ` by ${pm.recorded_by_name}` : ''} via {pm.channel}{pm.reversed_at ? ` · reversed: ${pm.reversal_reason ?? ''}` : ''}</p>
                                    </div>
                                </div>
                                {editable && <Btn size="sm" variant="secondary" onClick={() => setEdit(pm)}><Pencil className="h-3.5 w-3.5" /> Edit</Btn>}
                            </div>
                        );
                    })}
                </div>
            )}
            <EditPaymentModal payment={edit} planId={d.plan.id} modes={d.options.modes} onClose={() => setEdit(null)} onSaved={reload} />
        </Card>
    );
}

function EditPaymentModal({ payment, planId, modes, onClose, onSaved }: { payment: Payment | null; planId: string; modes: readonly string[]; onClose: () => void; onSaved: () => void }) {
    const [mode, setMode] = useState(''); const [reference, setReference] = useState(''); const [paidOn, setPaidOn] = useState(''); const [amount, setAmount] = useState(''); const [busy, setBusy] = useState(false);
    useEffect(() => { if (payment) { setMode(payment.mode); setReference(payment.reference ?? ''); setPaidOn(String(payment.paid_on).slice(0, 10)); setAmount(String(Math.round(Number(payment.amount)))); } }, [payment]);
    const save = async () => {
        if (!payment) return; setBusy(true);
        try {
            const patch: Record<string, unknown> = { payment_id: payment.id, mode, reference: reference || null, paid_on: paidOn };
            if (Number(amount) !== Math.round(Number(payment.amount))) patch.amount = Number(amount);
            await api(`/api/dealer/other-finance/files/${planId}/payments`, { method: 'PATCH', json: patch }); toast.success('Payment updated'); onSaved(); onClose();
        } catch (e) { toast.error(e instanceof OfApiError ? e.message : 'Could not update'); } finally { setBusy(false); }
    };
    return (
        <Modal open={!!payment} onClose={onClose} title="Edit payment" footer={<><Btn variant="secondary" onClick={onClose}>Cancel</Btn><Btn onClick={save} loading={busy}>Save</Btn></>}>
            <div className="space-y-4">
                <Field label="Amount (₹)" hint="Changing the amount re-allocates it to the oldest EMIs"><input className={inputCls} type="number" min={1} value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
                <Field label="Paid by"><Pills options={modes} value={mode} onChange={setMode} render={(m) => MODE_LABELS[m] ?? m} /></Field>
                <div className="grid gap-4 sm:grid-cols-2"><Field label="Paid on"><input className={inputCls} type="date" max={todayIso()} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field><Field label="Reference"><input className={inputCls} value={reference} onChange={(e) => setReference(e.target.value)} /></Field></div>
                <p className="text-xs text-gray-400">Edits are allowed for 48 hours after recording.</p>
            </div>
        </Modal>
    );
}

// ── History ──────────────────────────────────────────────────────────────────
type Tone = 'blue' | 'emerald' | 'amber' | 'rose' | 'gray';
function HistoryTab({ d }: { d: Detail }) {
    const v = d.verification; const p = d.plan;
    const events: Array<{ at: string | null; title: string; sub?: string; tone: Tone }> = [
        { at: p.created_at, title: 'File opened', sub: `via ${p.channel === 'whatsapp' ? 'WhatsApp' : 'web'}`, tone: 'blue' },
    ];
    if (v?.credit_report_run_at) events.push({ at: v.credit_report_run_at, title: v.credit_report_status === 'success' ? `Credit report received · score ${v.credit_score ?? '—'}` : 'Credit report failed', sub: v.credit_report_error ?? undefined, tone: v.credit_report_status === 'success' ? 'emerald' : 'rose' });
    if (v?.results_ready_at) events.push({ at: v.results_ready_at, title: 'Checks complete — with iTarang', tone: 'blue' });
    if (v?.decided_at) events.push({ at: v.decided_at, title: `iTarang: ${v.decision === 'approved' ? 'approved' : v.decision === 'approved_with_condition' ? 'approved with a condition' : v.decision === 'ask_document' ? 'asked for a document' : 'rejected'}`, sub: v.decision_reason ?? v.requested_doc ?? undefined, tone: v.decision === 'rejected' ? 'rose' : v.decision === 'ask_document' ? 'amber' : 'emerald' });
    if (p.plan_entered_at) events.push({ at: p.plan_entered_at, title: 'Plan entered', sub: `${money(p.loan_amount)} · ${money(p.emi)} × ${p.tenure_months}`, tone: 'blue' });
    if (p.otp_verified_at) events.push({ at: p.otp_verified_at, title: 'Customer confirmed by OTP', tone: 'emerald' });
    if (p.disbursed_at) events.push({ at: p.disbursed_at, title: 'Battery dispatched — plan active', sub: p.access_until ? `Access until ${fmtDate(p.access_until)}` : undefined, tone: 'emerald' });
    if (p.closed_at) events.push({ at: p.closed_at, title: p.status === 'closed' ? 'All EMIs paid — file closed' : p.status === 'rejected' ? 'File rejected' : 'File stopped', sub: p.close_reason ?? undefined, tone: p.status === 'closed' ? 'emerald' : 'gray' });
    events.sort((a, b) => new Date(a.at ?? 0).getTime() - new Date(b.at ?? 0).getTime());
    const dot: Record<Tone, string> = { blue: 'bg-[#0047AB]', emerald: 'bg-emerald-500', amber: 'bg-amber-500', rose: 'bg-rose-500', gray: 'bg-gray-400' };
    return (
        <div className="grid gap-4 lg:grid-cols-5">
            <Card className="p-5 lg:col-span-3">
                <h3 className="text-sm font-bold text-gray-900">Timeline</h3>
                <ol className="mt-4 space-y-4 border-l-2 border-gray-100 pl-5">
                    {events.map((e, i) => <li key={i} className="relative"><span className={`absolute -left-[27px] top-1 h-3 w-3 rounded-full ring-4 ring-white ${dot[e.tone]}`} /><p className="text-sm font-semibold text-gray-900">{e.title}</p>{e.sub && <p className="text-xs text-gray-600">{e.sub}</p>}<p className="text-[11px] text-gray-400">{fmtDateTime(e.at)}</p></li>)}
                </ol>
                <Link href={`/dealer-portal/leads/${p.lead_id}/kyc`} className="mt-4 inline-block text-xs font-semibold text-[#0047AB]">Full KYC history on the lead →</Link>
            </Card>
            <Card className="lg:col-span-2">
                <div className="border-b border-gray-100 px-5 py-4"><h3 className="text-sm font-bold text-gray-900">Wallet lines for this file</h3></div>
                {d.ledger.length === 0 ? <EmptyState title="No charges yet" body="The processing charge posts when the credit report succeeds; the disbursal charge at dispatch." /> : (
                    <ul className="divide-y divide-gray-50">{d.ledger.map((l) => { const a = Number(l.amount); return <li key={l.id} className="flex items-center justify-between px-5 py-3 text-sm"><div><p className="font-medium text-gray-800">{KIND_LABELS[l.kind] ?? l.kind}{l.charge_type ? ` · ${l.charge_type}` : ''}</p><p className="text-xs text-gray-500">{l.description}</p><p className="text-[11px] text-gray-400">{fmtDateTime(l.created_at)}</p></div><p className={`font-semibold ${a >= 0 ? 'text-emerald-700' : 'text-gray-900'}`}>{a >= 0 ? '+' : '−'}{money(Math.abs(a))}</p></li>; })}</ul>
                )}
            </Card>
        </div>
    );
}

// ── Cancel ───────────────────────────────────────────────────────────────────
function CancelModal({ open, onClose, d, reload }: { open: boolean; onClose: () => void; d: Detail; reload: () => void }) {
    const [reason, setReason] = useState(''); const [as, setAs] = useState<'cancelled' | 'converted_to_cash'>('cancelled'); const [busy, setBusy] = useState(false);
    const dispatched = d.plan.status === 'active';
    const go = async () => {
        setBusy(true);
        try { await api(`/api/dealer/other-finance/files/${d.plan.id}/cancel`, { method: 'POST', json: { reason, as } }); toast.success(as === 'converted_to_cash' ? 'Switched to a cash sale' : 'File stopped'); reload(); onClose(); }
        catch (e) { toast.error(e instanceof OfApiError ? e.message : 'Could not stop the file'); } finally { setBusy(false); }
    };
    return (
        <Modal open={open} onClose={onClose} title="Stop this file" footer={<><Btn variant="secondary" onClick={onClose}>Keep it</Btn><Btn variant="danger" onClick={go} loading={busy} disabled={reason.trim().length < 3}>{as === 'converted_to_cash' ? 'Switch to cash' : 'Stop file'}</Btn></>}>
            <div className="space-y-4 text-sm text-gray-700">
                <p>{dispatched ? `The plan is active. Stopping it inside ${d.prices.refund_days_after_dispatch} days of dispatch refunds the ${money(d.prices.disbursal_charge)} disbursal charge; the ${money(d.prices.processing_charge)} report charge stays.` : 'Nothing more is charged. The report charge, if already taken, stays.'}</p>
                <div className="flex flex-wrap gap-2">{(['cancelled', 'converted_to_cash'] as const).map((v) => <button key={v} onClick={() => setAs(v)} className={`rounded-full border px-3.5 py-1.5 text-sm font-semibold ${as === v ? 'border-[#0047AB] bg-[#0047AB] text-white' : 'border-gray-200 text-gray-700'}`}>{v === 'cancelled' ? 'Cancel the file' : 'Customer paying cash instead'}</button>)}</div>
                <Field label="Reason"><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. customer changed their mind" autoFocus /></Field>
            </div>
        </Modal>
    );
}
