'use client';

/** Other Finance — one file: verification, plan entry → OTP → dispatch, schedule, payments, history. */
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, Clock, Download, ExternalLink, FileCheck2, FileText, Landmark, Pencil, Phone, PowerOff, Receipt, RefreshCw, Send, ShieldCheck, XCircle } from 'lucide-react';
import { api, Btn, Card, EmptyState, ErrorBox, Field, fmtDate, fmtDateTime, inputCls, KIND_LABELS, Modal, MODE_LABELS, money, OfApiError, PageSkeleton, Pills, Progress, StatusChip, todayIso, useOtherFinance } from '../_components/shared';
import RecordPaymentModal from '../_components/RecordPaymentModal';
import BatteryTab from '../_components/BatteryTab';
import { VerificationLinkCard } from '../_components/VerificationLinkCard';
import KycVerificationDetails from '@/components/kyc/KycVerificationDetails';
import { PlanTab, planTermsLabel, PRE_DECISION, type Detail, type Payment } from '../_components/PlanSteps';
import { ChevronDown as PayOpenIcon, ChevronRight as PayClosedIcon } from 'lucide-react';
import { balancesAfter, duplicateIds } from '@/lib/other-finance/payment-history';

const TABS = ['plan', 'verification', 'payments', 'history', 'battery'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = { plan: 'Plan & schedule', verification: 'Verification', payments: 'Payments', history: 'History', battery: 'Battery' };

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
                    <Stat label="Instalment" value={money(plan.emi)} sub={planTermsLabel(plan)} />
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

type KycViewRows = Parameters<typeof KycVerificationDetails>[0]['rows'];
type KycViewAadhaar = Parameters<typeof KycVerificationDetails>[0]['aadhaar'];
type KycViewDocs = NonNullable<Parameters<typeof KycVerificationDetails>[0]['docs']>;
interface KycView { customer: KycViewRows; coBorrower: KycViewRows; aadhaar: KycViewAadhaar; docs: KycViewDocs; aadhaarPdfUrl: string | null }

/**
 * Kartik review (10 Dec 2026): the same per-check results iTarang sees (Aadhaar /
 * PAN / Bank / RC / credit report), with "View details" — read-only, no actions.
 */
function KycResultsTable({ planId }: { planId: string }) {
    const { data, error, loading } = useOtherFinance<KycView>(`/api/dealer/other-finance/files/${planId}/verifications`);
    return (
        <Card className="p-5">
            <h3 className="flex items-center gap-2 text-sm font-bold text-gray-900"><ShieldCheck className="h-4 w-4 text-[#0047AB]" /> KYC verifications</h3>
            <p className="mt-0.5 text-xs text-gray-500">Aadhaar / PAN / Bank / RC / credit report — results as iTarang sees them. View only.</p>
            <div className="mt-3">
                {loading && !data ? <p className="text-sm text-gray-400">Loading…</p>
                    : error ? <p className="text-sm text-rose-600">Could not load the verification details.</p>
                    : data ? (
                        <div className="space-y-4">
                            <KycVerificationDetails rows={data.customer} aadhaar={data.aadhaar} docs={data.docs} viewerRole="dealer" aadhaarPdfUrl={data.aadhaarPdfUrl} />
                            {data.coBorrower.length > 0 && (
                                <div>
                                    <p className="mb-2 text-[11px] font-bold uppercase tracking-wide text-gray-400">Co-borrower</p>
                                    <KycVerificationDetails rows={data.coBorrower} aadhaar={null} viewerRole="dealer" />
                                </div>
                            )}
                        </div>
                    ) : null}
            </div>
        </Card>
    );
}

function VerificationDetails({ d }: { d: Detail }) {
    const cards = d.cards ?? [];
    const docs = d.documents ?? [];
    const groups = ['customer', 'co_borrower', 'supporting', 'consent'].map((g) => ({ g, rows: docs.filter((x) => x.group === g) })).filter((x) => x.rows.length > 0);
    return (
        <div className="space-y-4">
        <KycResultsTable planId={d.plan.id} />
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
        </div>
    );
}

function VerificationTab({ d, reload }: { d: Detail; reload: () => void }) {
    const v = d.verification; const p = d.plan;
    const [busy, setBusy] = useState(false);
    const full = p.charge_mode ? p.charge_mode === 'full_file' : d.prices.charge_mode === 'full_file';
    const reportOn = d.checks.includes('credit_report');
    // A file not submitted yet needs its whole plan up front; after Submit only the report is left to pay.
    const needed = full ? d.prices.full_file_charge : Array.isArray(p.required_checks) ? d.prices.processing_charge : d.prices.upfront;
    const recheck = async () => {
        setBusy(true);
        try { const r = await api<{ message: string }>(`/api/dealer/other-finance/files/${p.id}/recheck`, { method: 'POST' }); toast.success(r.message ?? 'Checked'); reload(); }
        catch (e) { toast.error(e instanceof OfApiError ? e.message : 'Could not re-check'); } finally { setBusy(false); }
    };
    const decisionTone = p.status === 'rejected' ? 'rose' : p.status === 'document_requested' ? 'amber' : ['approved', 'active', 'closed'].includes(p.status) ? 'emerald' : 'gray';
    return (
        <div className="space-y-4">
            {/* Customer verification link (E-408) — created on its own at Submit. */}
            <VerificationLinkCard planId={p.id} />
            {p.status === 'waiting_wallet' && (
                <Card className="flex flex-col gap-4 border-amber-200 bg-gradient-to-br from-amber-50 to-orange-50 p-5 md:flex-row md:items-center md:justify-between">
                    <div className="flex items-start gap-3"><div className="rounded-xl bg-amber-100 p-2.5 text-amber-700"><AlertTriangle className="h-5 w-5" /></div><div><p className="font-bold text-amber-900">File waiting — this file needs {money(needed)}</p><p className="mt-0.5 text-sm text-amber-800">Your wallet has {money(d.wallet_balance)}. The checks go on the moment the balance covers {money(needed)}; the results then come to you.</p></div></div>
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
                            <p className="font-semibold text-gray-900">{v?.credit_report_status === 'done' || v?.credit_report_status === 'success' ? 'Report received' : v?.credit_report_status === 'failed' ? 'Report failed' : v?.credit_report_status === 'running' ? 'Running…' : !reportOn ? 'Not needed for this file' : 'Not run yet'}</p>
                            <p className="mt-1 text-xs">{!reportOn ? 'iTarang has switched the credit report off for your dealership.' : v?.credit_report_mode === 'auto' ? 'Runs automatically once consent + wallet are in.' : 'iTarang runs it by hand for your dealership.'}</p>
                            {v?.credit_report_run_at && <p className="mt-1 text-xs text-gray-400">{fmtDateTime(v.credit_report_run_at)}{v.credit_report_runs > 1 ? ` · ${v.credit_report_runs} runs` : ''}</p>}
                            {v?.credit_report_error && <p className="mt-1 text-xs text-rose-600">{v.credit_report_error}</p>}
                            {reportOn && <p className="mt-2 text-xs text-gray-400">{full ? `Included in the one-time payment of ${money(d.prices.full_file_charge)}.` : `Charged ${money(d.prices.processing_charge)} once, on success.`}</p>}
                            {d.credit_report_download && <a href={`/api/dealer/other-finance/files/${p.id}/credit-report`} className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-semibold text-[#0047AB] hover:bg-blue-50"><Download className="h-3.5 w-3.5" /> Download credit report</a>}
                        </div>
                    </div>
                </Card>

                {/* Documents — live from the lead (views.ts recomputes every open), so an upload shows here straight away. */}
                <Card className="p-5">
                    <h3 className="flex items-center gap-2 text-sm font-bold text-gray-900"><FileCheck2 className="h-4 w-4 text-[#0047AB]" /> Documents</h3>
                    {d.doc_results.length === 0 ? <p className="mt-3 text-sm text-gray-500">No documents uploaded yet.</p> : (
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
                    <h3 className="flex items-center gap-2 text-sm font-bold text-gray-900"><Landmark className="h-4 w-4 text-[#0047AB]" /> Verification result</h3>
                    {!v?.decision ? (
                        <div className="mt-3 text-sm text-gray-500">{p.status === 'needs_decision' ? <span className="inline-flex items-center gap-2 rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700"><Clock className="h-3.5 w-3.5" /> {d.file.plan_waits_for ? `Waiting for ${d.file.plan_waits_for}` : 'Results coming to you now'}</span> : 'The results come to you automatically once the checks above are done.'}</div>
                    ) : (
                        <div className="mt-3 space-y-2 text-sm">
                            <span className={`inline-flex rounded-full px-3 py-1 text-xs font-bold ${decisionTone === 'emerald' ? 'bg-emerald-50 text-emerald-700' : decisionTone === 'rose' ? 'bg-rose-50 text-rose-700' : decisionTone === 'amber' ? 'bg-amber-50 text-amber-800' : 'bg-gray-100 text-gray-700'}`}>
                                {v.decision === 'approved' ? (v.decided_by_name === 'System' ? 'Results ready — make your plan' : 'Approved') : v.decision === 'approved_with_condition' ? 'Approved with a condition' : v.decision === 'ask_document' ? 'Document requested' : 'Rejected'}
                            </span>
                            {d.condition?.text && <p className="rounded-xl bg-amber-50 px-3 py-2 text-amber-900"><b>Condition:</b> {d.condition.text}</p>}
                            {(d.condition?.min_down_pct || d.condition?.max_tenure || d.condition?.max_loan) ? (
                                <ul className="text-xs text-gray-600">{d.condition?.min_down_pct ? <li>• Down payment at least {d.condition.min_down_pct}%</li> : null}{d.condition?.max_tenure ? <li>• Tenure up to {d.condition.max_tenure} months</li> : null}{d.condition?.max_loan ? <li>• Loan up to {money(d.condition.max_loan)}</li> : null}</ul>
                            ) : null}
                            {v.decided_by_name === 'System' ? (
                                // 9 Dec 2026: automatic release — show live facts, not the note saved at release time (its document count was a stale snapshot).
                                <p className="text-gray-600">{v.credit_score != null ? `Credit score ${v.credit_score}. ` : ''}Each document check is listed under Verification checks below.</p>
                            ) : v.decision_reason && v.decision !== 'ask_document' && <p className="text-gray-600">{v.decision_reason}</p>}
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
function PaymentsTab({ d, reload, onRecord }: { d: Detail; reload: () => void; onRecord: () => void }) {
    const [edit, setEdit] = useState<Payment | null>(null);
    const [now] = useState(() => Date.now());
    const canRecord = d.plan.status === 'active' && d.file.full_access;
    // Kartik review: balance after every payment, its per-EMI split, and possible duplicates flagged.
    const [openPay, setOpenPay] = useState<Record<string, boolean>>({});
    const scheduleTotal = d.schedule.reduce((s, r) => s + (Number(r.amount_num) || 0), 0);
    const balance = balancesAfter(d.payments, scheduleTotal);
    const dups = duplicateIds(d.payments);
    const [sending, setSending] = useState<string | null>(null);
    const receiptUrl = (paymentId: string) => `/api/dealer/other-finance/files/${d.plan.id}/payments/${paymentId}/receipt`;
    const sendReceipt = async (paymentId: string) => {
        setSending(paymentId);
        try {
            const r = await api<{ status: string; error: string | null }>(receiptUrl(paymentId), { method: 'POST' });
            if (r.status === 'sent') toast.success('Receipt sent to the customer on WhatsApp');
            else toast.error(`Receipt not sent yet: ${r.error ?? 'please try again'}`);
            reload();
        } catch (e) { toast.error(e instanceof OfApiError ? e.message : 'Could not send the receipt'); } finally { setSending(null); }
    };
    return (
        <Card>
            <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4"><div><h3 className="text-sm font-bold text-gray-900">Payments</h3><p className="text-xs text-gray-500">Every transaction, newest first. Tap + to see which EMIs it paid.</p></div>{canRecord && <Btn size="sm" onClick={onRecord}><Receipt className="h-3.5 w-3.5" /> Record payment</Btn>}</div>
            {d.payments.length === 0 ? <EmptyState title="No payments yet" body={canRecord ? 'Record the first EMI when the customer pays.' : undefined} /> : (
                <div className="divide-y divide-gray-50">
                    {d.payments.map((pm) => {
                        const editable = !pm.reversed_at && now - new Date(pm.recorded_at).getTime() < EDIT_WINDOW_MS && d.file.full_access;
                        const split = pm.allocations ?? [];
                        const isOpen = !!openPay[pm.id];
                        const after = balance.get(pm.id);
                        const hasReceipt = pm.kind === 'emi' && !pm.reversed_at;
                        const sent = d.emi_receipts?.[pm.id];
                        return (
                            <div key={pm.id} className={pm.reversed_at ? 'opacity-60' : ''}>
                            <div className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
                                <div className="flex items-start gap-3">
                                    {split.length > 0 ? (
                                        <button type="button" onClick={() => setOpenPay((o) => ({ ...o, [pm.id]: !o[pm.id] }))} aria-expanded={isOpen} title={isOpen ? 'Hide split' : 'Show which EMIs it paid'} className="mt-1.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#0047AB] hover:bg-blue-50">
                                            {isOpen ? <PayOpenIcon className="h-4 w-4" /> : <PayClosedIcon className="h-4 w-4" />}
                                        </button>
                                    ) : <span className="w-6 shrink-0" />}
                                    <div className={`rounded-xl p-2 ${pm.reversed_at ? 'bg-gray-100 text-gray-400' : pm.kind === 'down_payment' ? 'bg-indigo-50 text-indigo-600' : 'bg-emerald-50 text-emerald-600'}`}><Receipt className="h-4 w-4" /></div>
                                    <div>
                                        <p className="text-sm font-semibold text-gray-900">{money(pm.amount)} <span className="text-xs font-normal text-gray-500">· {MODE_LABELS[pm.mode] ?? pm.mode}{pm.kind === 'down_payment' ? ' · down payment' : ''}</span>{pm.reversed_at && <span className="ml-2 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700">Reversed</span>}{dups.has(pm.id) && <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700" title="Same reference, or the same amount on the same day, as an earlier payment">Possible duplicate</span>}</p>
                                        {after !== undefined && <p className="text-xs font-medium text-gray-700">Balance after this payment: <span className={after > 0 ? 'text-gray-900' : 'text-emerald-700'}>{after > 0 ? money(after) : 'nothing left'}</span></p>}
                                        <p className="text-xs text-gray-500">Paid {fmtDate(pm.paid_on)}{pm.reference ? ` · ${pm.reference}` : ''}{pm.note ? ` · ${pm.note}` : ''}</p>
                                        <p className="text-[11px] text-gray-400">Recorded {fmtDateTime(pm.recorded_at)}{pm.recorded_by_name ? ` by ${pm.recorded_by_name}` : ''} via {pm.channel}{pm.reversed_at ? ` · reversed: ${pm.reversal_reason ?? ''}` : ''}</p>
                                        {hasReceipt && sent && <p className={`text-[11px] ${sent.status === 'sent' ? 'text-emerald-700' : 'text-amber-700'}`}>{sent.status === 'sent' ? `Receipt sent to the customer ${fmtDateTime(sent.at)}` : sent.error === 'sending' ? 'Receipt is being sent to the customer' : `Receipt not sent: ${sent.error ?? 'unknown reason'}`}</p>}
                                    </div>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    {hasReceipt && <Btn size="sm" variant="secondary" onClick={() => window.open(receiptUrl(pm.id), '_blank', 'noopener')}><Download className="h-3.5 w-3.5" /> Receipt</Btn>}
                                    {hasReceipt && <Btn size="sm" variant="secondary" loading={sending === pm.id} disabled={!!sending} onClick={() => void sendReceipt(pm.id)}><Send className="h-3.5 w-3.5" /> {sent ? 'Send again' : 'Send to customer'}</Btn>}
                                    {editable && <Btn size="sm" variant="secondary" onClick={() => setEdit(pm)}><Pencil className="h-3.5 w-3.5" /> Edit</Btn>}
                                </div>
                            </div>
                            {isOpen && split.length > 0 && (
                                <div className="mx-5 mb-3 ml-14 rounded-xl border border-blue-100 bg-blue-50/40 px-3 py-2 text-xs">
                                    {split.map((a) => (
                                        <div key={`${pm.id}-${a.installment_id}`} className="flex justify-between py-0.5">
                                            <span>EMI #{a.seq}</span>
                                            <span className="font-medium">{money(a.amount)}{typeof a.remaining_after === 'number' ? (a.remaining_after > 0 ? <span className="text-gray-500"> · {money(a.remaining_after)} still due then</span> : <span className="text-emerald-700"> · cleared</span>) : null}</span>
                                        </div>
                                    ))}
                                </div>
                            )}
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
    if (v?.results_ready_at) events.push({ at: v.results_ready_at, title: 'Checks complete — results shared with you', tone: 'blue' });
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
                {d.ledger.length === 0 ? <EmptyState title="No charges yet" body={d.prices.charge_mode === 'full_file' ? `The one-time payment of ${money(d.prices.full_file_charge)} is taken when you submit the KYC.` : 'Each check is charged when it succeeds, then dispatch.'} /> : (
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
                <p>{d.plan.charge_mode === 'full_file' ? 'The one-time payment covers the whole file and is not refunded.' : dispatched ? `The plan is active. Stopping it inside ${d.prices.refund_days_after_dispatch} days of dispatch refunds the ${money(d.prices.disbursal_charge)} disbursal charge; the ${money(d.prices.processing_charge)} report charge stays.` : 'Nothing more is charged. The report charge, if already taken, stays.'}</p>
                <div className="flex flex-wrap gap-2">{(['cancelled', 'converted_to_cash'] as const).map((v) => <button key={v} onClick={() => setAs(v)} className={`rounded-full border px-3.5 py-1.5 text-sm font-semibold ${as === v ? 'border-[#0047AB] bg-[#0047AB] text-white' : 'border-gray-200 text-gray-700'}`}>{v === 'cancelled' ? 'Cancel the file' : 'Customer paying cash instead'}</button>)}</div>
                <Field label="Reason"><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. customer changed their mind" autoFocus /></Field>
            </div>
        </Modal>
    );
}
