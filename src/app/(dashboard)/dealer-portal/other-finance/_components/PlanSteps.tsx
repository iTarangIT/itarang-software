'use client';

/**
 * Other/Self Finance — the dealer's plan steps, shared by the file page (Plan &
 * schedule tab) and the lead's Step 4 (9 Dec: an Other/Self Finance lead picks
 * its plan at Step 4 instead of iTarang loan products):
 *   approved → enter the plan → customer confirms by OTP (SMS + call) →
 *   down payment & dispatch → EMI schedule.
 */
import Link from 'next/link';
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { BatteryCharging, CheckCircle2, ChevronDown, ChevronRight, Lock, MessageSquare, PartyPopper, Pencil, Receipt } from 'lucide-react';
import { paymentsByInstallment } from '@/lib/other-finance/payment-history';
import PlanHowItWorks from './PlanHowItWorks';
import { VerificationLinkCard, type Check } from './VerificationLinkCard';
import { AgedChip, api, Btn, Card, EmptyState, Field, fmtDate, inputCls, MODE_LABELS, money, OfApiError, Pills, todayIso, type FileRowView, type Prices } from './shared';

export const PRE_DECISION = ['checks_pending', 'waiting_wallet', 'report_pending', 'needs_decision', 'document_requested'];
const nextMonth5th = () => { const d = new Date(); d.setUTCMonth(d.getUTCMonth() + 1, 5); return d.toISOString().slice(0, 10); };

export type PlanRow = {
    id: string; file_no: string; lead_id: string; dealer_code: string; status: string; channel: string;
    battery_serial: string | null; battery_model: string | null; selling_price: string | null; down_payment: string | null; loan_amount: string | null; interest_pct: string | null; tenure_months: number | null; emi: string | null; first_due_date: string | null;
    plan_entered_at: string | null; otp_verified_at: string | null; disbursed_at: string | null; access_until: string | null; charge_mode: 'step' | 'full_file' | null; required_checks: string[] | null; processing_charge_amount: string | null; disbursal_charge_amount: string | null; refund_ledger_id: string | null;
    condition: { text?: string; min_down_pct?: number | null; max_tenure?: number | null; max_loan?: number | null } | null; created_at: string; closed_at: string | null; close_reason: string | null;
    battery_snapshot?: { dealer_plan?: { method?: string; frequency?: string; custom?: boolean } } | null;
};
export type Verification = { credit_report_mode: string; credit_report_status: string | null; credit_score: number | null; credit_report_run_at: string | null; credit_report_runs: number; credit_report_error: string | null; results_ready_at: string | null; decision: string | null; decision_reason: string | null; requested_doc: string | null; decided_by_name: string | null; decided_at: string | null } | null;
export type Aged = { id: string; seq: number; due_date: string; amount: string; principal_part: string | null; interest_part: string | null; amount_paid: string; status: string; paid_at: string | null; aged: { status: string; overdue_days: number; remaining: number; label: string }; amount_num: number; paid_num: number };
export type Payment = { id: string; kind: string; amount: string; mode: string; reference: string | null; paid_on: string; note: string | null; recorded_by_name: string | null; channel: string; recorded_at: string; reversed_at: string | null; reversal_reason: string | null; allocations?: Array<{ installment_id: string; seq: number; amount: number; after?: string; remaining_after?: number }> | null };
export type Ledger = { id: string; kind: string; charge_type: string | null; description: string | null; amount: string; balance_after: string; created_at: string };
export type Detail = {
    file: FileRowView; plan: PlanRow; verification: Verification; doc_results: Array<{ doc_type: string; label: string; status: 'verified' | 'ok' | 'missing' | 'skipped' | 'failed' | 'pending'; reason?: string | null }>;
    schedule: Aged[]; payments: Payment[]; emi_receipts?: Record<string, { status: string; error: string | null; at: string }>; ledger: Ledger[]; prices: Prices; wallet_balance: number; blockers: Array<{ code: string; message: string }>;
    condition: PlanRow['condition']; options: { tenures: readonly number[]; modes: readonly string[]; mode_labels: Record<string, string> };
    access: { state: 'not_started' | 'active' | 'ending_soon' | 'ended'; until: string | null; days_left: number | null; read_only: boolean; renewable: boolean; label: string };
    open_device_request: { id: string; type: string; status: string; expires_at: string } | null; immobilised: boolean;
    documents?: Array<{ id: string; label: string; group: 'customer' | 'co_borrower' | 'supporting' | 'consent'; status: 'verified' | 'pending' | 'failed' | 'uploaded'; uploaded_at: string | null; href: string | null; locked?: boolean }>;
    cards?: Array<{ type: string; label: string; status: 'verified' | 'failed' | 'pending'; detail: string | null; at: string | null }>;
    credit_report_download?: boolean;
    /** E-409 — the checks this file needs. */
    checks: string[];
};
export type Battery = { serial: string; model: string | null; type: string | null; price: number | null; voltage_v: number | null; capacity_ah: number | null; warranty_months: number | null };
export type Preview = { loan: number; schedule: { emi: number; rows: Array<{ seq: number; due_date: string; amount: number; interest_part: number; principal_part: number; balance_after: number }>; total_payable: number; total_interest: number }; violations: string[] };

/** The plan opens once Aadhaar and PAN are both verified; the link to send again is right here. */
export function PlanLocked({ d, reload }: { d: Detail; reload: () => void }) {
    const waitsFor = d.file.plan_waits_for;
    // The link card asks for the results every few seconds; the plan opens with them.
    const onChecks = useCallback((checks: Check[] | null) => {
        const ok = (t: string) => checks?.find((c) => c.type === t)?.status === 'success';
        if (ok('aadhaar') && ok('pan')) reload();
    }, [reload]);
    return (
        <div className="space-y-4">
            <Card className="flex items-start gap-3 border-amber-200 bg-amber-50 p-5">
                <Lock className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
                <div>
                    <p className="font-bold text-amber-900">The plan opens after Aadhaar and PAN are both verified</p>
                    <p className="mt-0.5 text-sm text-amber-800">Still waiting for {waitsFor}. The customer has to open the link sent to them and finish the steps. This page updates on its own.</p>
                </div>
            </Card>
            <VerificationLinkCard planId={d.plan.id} onChecks={onChecks} />
        </div>
    );
}

export function PlanTab({ d, reload, onRecord }: { d: Detail; reload: () => void; onRecord: () => void }) {
    const p = d.plan;
    const planSaved = !!(p.selling_price && p.tenure_months && p.emi);
    if (d.file.plan_waits_for) return <PlanLocked d={d} reload={reload} />;
    if (PRE_DECISION.includes(p.status)) {
        return <Card><EmptyState title="The plan is entered after iTarang approves" body="Once the customer is verified you make your own plan here — battery, price, down payment, how often and how many instalments, interest, or your own schedule — and the customer confirms by OTP." /></Card>;
    }
    if (p.status === 'rejected' || p.status === 'cancelled') return <Card><EmptyState title={p.status === 'rejected' ? 'This file was not approved' : 'This file was stopped'} body={p.close_reason ?? undefined} /></Card>;
    if (p.status === 'approved' && !planSaved) return <PlanForm d={d} reload={reload} />;
    if (p.status === 'approved' && !p.otp_verified_at) return <><PlanSummary d={d} /><OtpCard d={d} reload={reload} /></>;
    if (p.status === 'approved') return <><PlanSummary d={d} /><DispatchCard d={d} reload={reload} /></>;
    return <ScheduleTable d={d} onRecord={onRecord} />;
}

const METHOD_LABEL: Record<string, string> = { reducing: 'Reducing balance', flat: 'Flat', none: 'No interest' };
const FREQ_LABEL: Record<string, string> = { monthly: 'Monthly', fortnightly: 'Every 2 weeks', weekly: 'Weekly', daily: 'Daily' };
const FREQ_UNIT: Record<string, string> = { monthly: 'month', fortnightly: 'fortnight', weekly: 'week', daily: 'day' };
/** Keep in sync with INSTALMENTS_MAX in src/lib/other-finance/schedule.ts. */
const INSTALMENTS_MAX = 365;
const QUICK_COUNTS: Record<string, readonly number[]> = { fortnightly: [8, 12, 26, 52], weekly: [8, 12, 26, 52], daily: [30, 60, 90, 180] };
type DealerPlanMeta = { method?: string; frequency?: string; custom?: boolean };
const dealerPlanOf = (p: PlanRow): DealerPlanMeta | null => p.battery_snapshot?.dealer_plan ?? null;

/** "12 monthly instalments @ 18% reducing" — or the custom wording. */
export function planTermsLabel(p: PlanRow): string {
    const dp = dealerPlanOf(p);
    const n = Number(p.tenure_months ?? 0);
    if (dp?.custom) return `${n} instalment${n === 1 ? '' : 's'} · own schedule`;
    const freq = (dp?.frequency ?? 'monthly') as string;
    const method = dp?.method ?? 'reducing';
    return `${n} ${FREQ_LABEL[freq]?.toLowerCase() ?? freq} instalment${n === 1 ? '' : 's'} · ${method === 'none' ? 'no interest' : `${Number(p.interest_pct)}% ${method === 'flat' ? 'flat' : 'reducing'}`}`;
}

export function PlanSummary({ d }: { d: Detail }) {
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
                <div><dt className="text-xs text-gray-500">Terms</dt><dd className="font-semibold">{planTermsLabel(p)}</dd></div>
                <div><dt className="text-xs text-gray-500">First instalment</dt><dd className="font-semibold">{fmtDate(p.first_due_date)}</dd></div>
                <div><dt className="text-xs text-gray-500">Instalment</dt><dd className="font-semibold">{money(p.emi)}</dd></div>
            </dl>
        </Card>
    );
}

type EditRow = { due_date: string; amount: string };

function PlanForm({ d, reload }: { d: Detail; reload: () => void }) {
    const p = d.plan;
    const [stock, setStock] = useState<Battery[] | null>(null);
    const [serial, setSerial] = useState('');
    const [price, setPrice] = useState('');
    const [down, setDown] = useState('');
    const [count, setCount] = useState('12');
    const [frequency, setFrequency] = useState<'monthly' | 'fortnightly' | 'weekly' | 'daily'>('monthly');
    const [method, setMethod] = useState<'reducing' | 'flat' | 'none'>('reducing');
    const [rate, setRate] = useState('18');
    const [firstDue, setFirstDue] = useState(nextMonth5th());
    const [custom, setCustom] = useState<EditRow[] | null>(null);
    const [preview, setPreview] = useState<Preview | null>(null);
    const [previewing, setPreviewing] = useState(false);
    const [saving, setSaving] = useState(false);
    const [showAll, setShowAll] = useState(false);

    useEffect(() => { api<{ batteries: Battery[] }>('/api/dealer/other-finance/stock').then((r) => setStock(r.batteries)).catch(() => setStock([])); }, []);

    const body = useMemo(() => ({
        battery_serial: serial, selling_price: Number(price), down_payment: Number(down || 0),
        tenure_months: custom ? custom.length : Number(count || 0), interest_pct: method === 'none' ? 0 : Number(rate || 0),
        interest_method: method, frequency, first_due_date: firstDue || null,
        custom_rows: custom ? custom.map((r) => ({ due_date: r.due_date, amount: Number(r.amount || 0) })) : null,
    }), [serial, price, down, count, rate, method, frequency, firstDue, custom]);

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

    // "Edit the schedule myself": start from the schedule on screen, then every row is the dealer's.
    const startCustom = () => {
        const rows = preview?.schedule.rows ?? [];
        setCustom(rows.length ? rows.map((r) => ({ due_date: r.due_date, amount: String(r.amount) })) : [{ due_date: firstDue, amount: '' }]);
        setShowAll(true);
    };
    const setRow = (i: number, patch: Partial<EditRow>) => setCustom((c) => c && c.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    const addRow = () => setCustom((c) => {
        if (!c) return c;
        const last = c[c.length - 1];
        const next = last?.due_date ? (() => { const dt = new Date(last.due_date + 'T00:00:00Z'); dt.setUTCMonth(dt.getUTCMonth() + 1); return dt.toISOString().slice(0, 10); })() : firstDue;
        return [...c, { due_date: next, amount: last?.amount ?? '' }];
    });
    const removeRow = (i: number) => setCustom((c) => (c && c.length > 1 ? c.filter((_, j) => j !== i) : c));

    const save = async () => {
        if (!serial) { toast.error('Pick the battery from your stock'); return; }
        setSaving(true);
        try { await api(`/api/dealer/other-finance/files/${p.id}/plan`, { method: 'POST', json: body }); toast.success('Plan saved — now send the code to the customer'); reload(); }
        catch (e) { toast.error(e instanceof OfApiError ? e.message : 'Could not save the plan'); } finally { setSaving(false); }
    };

    const rows = preview?.schedule.rows ?? [];
    const good = !!preview && preview.violations.length === 0;
    const loanNow = Math.max(0, Number(price || 0) - Number(down || 0));
    const customTotal = custom ? custom.reduce((a, r) => a + (Number(r.amount) || 0), 0) : 0;
    return (
        <div className="grid gap-4 lg:grid-cols-5">
            <Card className="p-5 lg:col-span-3">
                <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-bold text-gray-900">Make your plan</h3>
                    {/* 9 Dec 2026 — formulas, a worked example and the dealer's own numbers. */}
                    <PlanHowItWorks now={{
                        loan: preview?.loan ?? loanNow,
                        ratePct: method === 'none' ? 0 : Number(rate || 0),
                        count: custom ? custom.length : Number(count || 0),
                        method, frequency, custom: !!custom,
                        emi: good ? preview!.schedule.emi : null,
                        totalPayable: good ? preview!.schedule.total_payable : null,
                        totalInterest: good ? preview!.schedule.total_interest : null,
                    }} />
                </div>
                <p className="mt-0.5 text-xs text-gray-500">Your own finance — no NBFC, no iTarang loan product. You decide the price, down payment, how often and how many instalments, the interest, or type the schedule yourself. The customer confirms it by OTP.</p>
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
                            <div className="mt-2 flex gap-1.5">{[0, 10, 20, 30].map((pc) => <button key={pc} type="button" onClick={() => setDownPct(pc)} className="rounded-full bg-gray-100 px-2.5 py-1 text-xs font-semibold text-gray-600 hover:bg-blue-50 hover:text-[#0047AB]">{pc}%</button>)}</div>
                        </Field>
                    </div>

                    {!custom ? (
                        <>
                            <Field label="How often the customer pays"><Pills options={['monthly', 'fortnightly', 'weekly', 'daily'] as const} value={frequency} onChange={setFrequency} render={(f) => FREQ_LABEL[f]} /></Field>
                            <Field label="Number of instalments" hint={`Any number from 1 to ${INSTALMENTS_MAX} ${FREQ_UNIT[frequency]}s`}>
                                <div className="flex flex-wrap items-center gap-2">
                                    <input className={`${inputCls} w-28`} type="number" inputMode="numeric" min={1} max={INSTALMENTS_MAX} value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, ''))} />
                                    {(frequency === 'monthly' ? d.options.tenures : QUICK_COUNTS[frequency]).map((m) => <button key={m} type="button" onClick={() => setCount(String(m))} className={`rounded-full px-2.5 py-1 text-xs font-semibold ${String(m) === count ? 'bg-[#0047AB] text-white' : 'bg-gray-100 text-gray-600 hover:bg-blue-50 hover:text-[#0047AB]'}`}>{m}</button>)}
                                </div>
                            </Field>
                            <Field label="Interest"><Pills options={['reducing', 'flat', 'none'] as const} value={method} onChange={setMethod} render={(m) => METHOD_LABEL[m]} /></Field>
                            <div className="grid gap-4 sm:grid-cols-2">
                                {method !== 'none' && <Field label="Interest (% per year)" hint={method === 'flat' ? 'On the full loan for the whole term' : 'On the balance still owed'}><input className={inputCls} type="number" step="0.5" min={0} max={60} value={rate} onChange={(e) => setRate(e.target.value)} /></Field>}
                                <Field label="First instalment date"><input className={inputCls} type="date" min={todayIso()} value={firstDue} onChange={(e) => setFirstDue(e.target.value)} /></Field>
                            </div>
                            <button type="button" onClick={startCustom} disabled={!(loanNow > 0)} className="text-sm font-semibold text-[#0047AB] disabled:opacity-40">✎ Edit the schedule myself (dates and amounts)</button>
                        </>
                    ) : (
                        <div className="rounded-2xl border border-blue-100 bg-blue-50/40 p-3">
                            <div className="flex items-center justify-between"><p className="text-sm font-bold text-gray-900">Your schedule</p><button type="button" onClick={() => setCustom(null)} className="text-xs font-semibold text-gray-500 hover:text-gray-800">Back to automatic</button></div>
                            <p className="mt-0.5 text-xs text-gray-500">Set each date and amount. The total must at least repay the loan of {money(loanNow)}; anything above it is your interest.</p>
                            <div className="mt-3 max-h-80 space-y-2 overflow-y-auto pr-1">
                                {custom.map((r, i) => (
                                    <div key={i} className="flex items-center gap-2">
                                        <span className="w-6 text-right text-xs text-gray-400">{i + 1}</span>
                                        <input className={`${inputCls} flex-1`} type="date" min={todayIso()} value={r.due_date} onChange={(e) => setRow(i, { due_date: e.target.value })} />
                                        <input className={`${inputCls} w-32`} type="number" inputMode="numeric" min={1} value={r.amount} onChange={(e) => setRow(i, { amount: e.target.value })} placeholder="₹" />
                                        <button type="button" onClick={() => removeRow(i)} disabled={custom.length <= 1} className="rounded-lg px-2 py-1 text-xs font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-30">Remove</button>
                                    </div>
                                ))}
                            </div>
                            <div className="mt-3 flex items-center justify-between text-xs">
                                <button type="button" onClick={addRow} disabled={custom.length >= INSTALMENTS_MAX} className="font-semibold text-[#0047AB] disabled:opacity-40">+ Add instalment</button>
                                <span className={customTotal >= loanNow ? 'text-emerald-700' : 'text-rose-600'}>Total {money(customTotal)} · {customTotal >= loanNow ? `interest ${money(customTotal - loanNow)}` : `${money(loanNow - customTotal)} short of the loan`}</span>
                            </div>
                        </div>
                    )}
                </div>
                {preview?.violations.length ? <ul className="mt-4 space-y-1 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{preview.violations.map((v) => <li key={v}>• {v}</li>)}</ul> : null}
                <div className="mt-5 flex items-center gap-3">
                    <Btn onClick={save} loading={saving} disabled={!serial || !good || previewing}>Save plan</Btn>
                    <span className="text-xs text-gray-400">Next: the customer confirms by OTP (SMS + call).</span>
                </div>
            </Card>

            <div className="space-y-4 lg:col-span-2">
                <div className="rounded-2xl bg-gradient-to-br from-[#0047AB] to-[#1D4ED8] p-5 text-white shadow-lg">
                    <p className="text-xs font-medium uppercase tracking-wide text-white/70">{custom ? 'First instalment' : `${FREQ_LABEL[frequency]} instalment`}</p>
                    <p className="mt-1 text-4xl font-extrabold">{good ? money(preview.schedule.emi) : '—'}</p>
                    <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
                        <div><p className="text-white/70">Loan</p><p className="font-semibold">{preview ? money(preview.loan) : '—'}</p></div>
                        <div><p className="text-white/70">Instalments</p><p className="font-semibold">{good ? rows.length : '—'}{good && rows.length ? ` · till ${fmtDate(rows[rows.length - 1].due_date, { month: 'short', year: 'numeric' })}` : ''}</p></div>
                        <div><p className="text-white/70">Total payable</p><p className="font-semibold">{good ? money(preview.schedule.total_payable) : '—'}</p></div>
                        <div><p className="text-white/70">Interest</p><p className="font-semibold">{good ? money(preview.schedule.total_interest) : '—'}</p></div>
                    </div>
                </div>
                {rows.length > 0 && (
                    <Card className="overflow-hidden">
                        <div className="flex items-center justify-between px-4 py-3"><h4 className="text-sm font-bold text-gray-900">Schedule preview</h4><button onClick={() => setShowAll((s) => !s)} className="text-xs font-semibold text-[#0047AB]">{showAll ? 'Show less' : `Show all ${rows.length}`}</button></div>
                        <table className="w-full text-xs">
                            <thead className="bg-gray-50 text-left text-gray-500"><tr><th className="px-4 py-2">#</th><th className="px-2 py-2">Due</th><th className="px-2 py-2 text-right">Amount</th><th className="px-2 py-2 text-right">Interest</th><th className="px-4 py-2 text-right">Balance</th></tr></thead>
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
    const [channel, setChannel] = useState<'sms' | 'whatsapp'>('sms');
    const [sent, setSent] = useState<{ channel?: string; also?: string[]; devOtp?: string; maskedPhone?: string } | null>(null);
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState<'send' | 'verify' | null>(null);
    const [err, setErr] = useState<string | null>(null);
    const send = async () => {
        setBusy('send'); setErr(null);
        try { const r = await api<{ channel?: string; also?: string[]; devOtp?: string; maskedPhone?: string }>(`/api/dealer/other-finance/files/${p.id}/otp`, { method: 'POST', json: { prefer: channel } }); setSent(r); toast.success('Code sent to the customer'); }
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
                    <Field label="Send by"><Pills options={['sms', 'whatsapp'] as const} value={channel} onChange={setChannel} render={(c) => (c === 'sms' ? 'SMS + voice call' : 'WhatsApp')} /></Field>
                    <Btn onClick={send} loading={busy === 'send'}>Send code</Btn>
                </div>
            ) : (
                <div className="mt-4 space-y-3">
                    <p className="text-xs text-emerald-700">Sent by {[sent.channel ?? channel, ...(sent.also ?? [])].map((c) => (c === 'sms' ? 'SMS' : c === 'call' ? 'voice call' : c === 'whatsapp' ? 'WhatsApp' : c)).join(' and ')}{sent.maskedPhone ? ` to ${sent.maskedPhone}` : ''}. {sent.devOtp && <span className="ml-1 rounded bg-gray-900 px-1.5 py-0.5 font-mono text-white">dev code {sent.devOtp}</span>}</p>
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

export function DispatchCard({ d, reload }: { d: Detail; reload: () => void }) {
    const p = d.plan;
    const [received, setReceived] = useState(true);
    const [amount, setAmount] = useState(String(Math.round(Number(p.down_payment ?? 0))));
    const [mode, setMode] = useState<string>('upi');
    const [reference, setReference] = useState('');
    const [busy, setBusy] = useState(false);
    const [done, setDone] = useState<{ access_until: string; warranty_id: string; charged: number } | null>(null);
    const full = p.charge_mode === 'full_file';
    const needed = full ? 0 : d.prices.disbursal_charge;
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
            <p className="mt-1 text-sm text-gray-500">Customer confirmed by OTP. Record the down payment, then dispatch {p.battery_model} ({p.battery_serial}). {full ? 'Nothing more is charged: the one-time payment covers dispatch.' : `iTarang charges ${money(needed)} from your wallet now.`}</p>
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

/** EMI schedule; each instalment opens (+) to the transactions that paid it — 10 Dec, Kartik review. */
export function ScheduleTable({ d, onRecord }: { d: Detail; onRecord: () => void }) {
    const rows = d.schedule; const pr = d.file.progress;
    const txns = useMemo(() => paymentsByInstallment(d.payments ?? []), [d.payments]);
    const [open, setOpen] = useState<Record<string, boolean>>({});
    return (
        <Card>
            <div className="flex flex-col gap-3 border-b border-gray-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div><h3 className="text-sm font-bold text-gray-900">EMI schedule</h3>{pr && <p className="text-xs text-gray-500">{pr.paid_count}/{pr.total_count} paid · {money(pr.outstanding)} outstanding{pr.overdue_count ? <span className="text-rose-600"> · {pr.overdue_count} overdue ({money(pr.overdue_amount)})</span> : ''}</p>}</div>
                {d.plan.status === 'active' && d.file.full_access && <Btn size="sm" onClick={onRecord}><Receipt className="h-3.5 w-3.5" /> Record payment</Btn>}
            </div>
            <div className="overflow-x-auto">
                <table className="w-full text-sm">
                    <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500"><tr><th className="w-8 py-3 pl-3" /><th className="px-3 py-3">#</th><th className="px-3 py-3">Due</th><th className="px-3 py-3 text-right">EMI</th><th className="hidden px-3 py-3 text-right sm:table-cell">Paid</th><th className="px-3 py-3 text-right">Remaining</th><th className="px-3 py-3">Status</th></tr></thead>
                    <tbody className="divide-y divide-gray-50">
                        {rows.map((r) => {
                            const list = txns.get(r.id) ?? [];
                            const isOpen = !!open[r.id];
                            return (
                            <Fragment key={r.id}>
                            <tr className={r.aged.overdue_days > 0 && r.aged.remaining > 0 ? 'bg-rose-50/40' : ''}>
                                <td className="py-2.5 pl-3">
                                    {list.length > 0 && (
                                        <button type="button" onClick={() => setOpen((o) => ({ ...o, [r.id]: !o[r.id] }))} aria-expanded={isOpen} title={isOpen ? 'Hide payments' : `Show ${list.length} payment${list.length > 1 ? 's' : ''}`} className="flex h-6 w-6 items-center justify-center rounded-md text-[#0047AB] hover:bg-blue-50">
                                            {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                                        </button>
                                    )}
                                </td>
                                <td className="px-3 py-2.5 text-gray-500">{r.seq}{list.length > 1 && <div className="text-[10px] font-semibold text-[#0047AB]">{list.length} parts</div>}</td>
                                <td className="whitespace-nowrap px-3 py-2.5">{fmtDate(r.due_date)}{r.aged.overdue_days > 0 && r.aged.remaining > 0 && <div className="text-[11px] font-semibold text-rose-600">{r.aged.overdue_days} d late</div>}</td>
                                <td className="px-3 py-2.5 text-right font-medium">{money(r.amount_num)}</td>
                                <td className="hidden px-3 py-2.5 text-right text-gray-600 sm:table-cell">{r.paid_num ? money(r.paid_num) : '—'}</td>
                                <td className="px-3 py-2.5 text-right font-semibold text-gray-900">{r.aged.remaining ? money(r.aged.remaining) : <span className="text-emerald-600">✓</span>}</td>
                                <td className="px-3 py-2.5"><AgedChip status={r.aged.status} label={r.aged.label} /></td>
                            </tr>
                            {isOpen && (
                                <tr className="bg-blue-50/30">
                                    <td />
                                    <td colSpan={6} className="px-3 pb-3 pt-1">
                                        <table className="w-full text-xs">
                                            <thead className="text-left text-[10px] font-semibold uppercase tracking-wide text-gray-500"><tr><th className="py-1 pr-2">Paid on</th><th className="py-1 pr-2 text-right">Towards this EMI</th><th className="py-1 pr-2">Mode</th><th className="hidden py-1 pr-2 sm:table-cell">Reference</th><th className="hidden py-1 pr-2 sm:table-cell">Recorded by</th><th className="py-1 text-right">EMI left after</th></tr></thead>
                                            <tbody>
                                                {list.map((t, i) => (
                                                    <tr key={`${t.payment_id}-${i}`} className="border-t border-blue-100/70">
                                                        <td className="py-1.5 pr-2 whitespace-nowrap">{fmtDate(t.paid_on)}</td>
                                                        <td className="py-1.5 pr-2 text-right font-semibold">{money(t.amount)}{t.payment_amount !== t.amount && <span className="block text-[10px] font-normal text-gray-500">of a {money(t.payment_amount)} payment</span>}</td>
                                                        <td className="py-1.5 pr-2">{MODE_LABELS[t.mode] ?? t.mode}</td>
                                                        <td className="hidden py-1.5 pr-2 sm:table-cell">{t.reference || '—'}</td>
                                                        <td className="hidden py-1.5 pr-2 sm:table-cell">{t.recorded_by_name || '—'}{t.channel === 'whatsapp' ? ' · WhatsApp' : ''}</td>
                                                        <td className="py-1.5 text-right">{t.remaining_after == null ? '—' : t.remaining_after > 0 ? money(t.remaining_after) : <span className="text-emerald-700">paid</span>}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </td>
                                </tr>
                            )}
                            </Fragment>
                            );
                        })}
                    </tbody>
                    {pr && <tfoot className="bg-gray-50 text-sm font-semibold"><tr><td className="px-5 py-3" colSpan={3}>Total</td><td className="px-3 py-3 text-right">{money(pr.total)}</td><td className="hidden px-3 py-3 text-right sm:table-cell">{money(pr.paid)}</td><td className="px-3 py-3 text-right">{money(pr.outstanding)}</td><td /></tr></tfoot>}
                </table>
            </div>
        </Card>
    );
}

// ── Payments ─────────────────────────────────────────────────────────────────
