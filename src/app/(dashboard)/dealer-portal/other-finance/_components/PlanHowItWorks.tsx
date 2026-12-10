'use client';

/**
 * 9 Dec 2026 — the "i" in the corner of "Make your plan": how the plan is
 * calculated, the formula for each interest method and a worked example, plus
 * the dealer's own numbers plugged in. Mirrors src/lib/other-finance/schedule.ts
 * (buildDealerSchedule) — change both together.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Info, X } from 'lucide-react';

const inr = (v: number) => '₹' + Math.round(v).toLocaleString('en-IN');
const PER_YEAR: Record<string, number> = { monthly: 12, fortnightly: 26, weekly: 52, daily: 365 };
const UNIT: Record<string, string> = { monthly: 'month', fortnightly: 'fortnight', weekly: 'week', daily: 'day' };

export type HowItWorksNow = {
    loan: number;
    ratePct: number;
    count: number;
    method: 'reducing' | 'flat' | 'none';
    frequency: 'monthly' | 'fortnightly' | 'weekly' | 'daily';
    custom: boolean;
    emi: number | null;
    totalPayable: number | null;
    totalInterest: number | null;
};

/** Yearly reducing-balance rate that gives this instalment (bisection) — the real cost of a flat rate. */
function reducingEquivalent(loan: number, emi: number, n: number, perYear: number): number | null {
    if (!(loan > 0 && emi > 0 && n > 0) || emi * n <= loan) return null;
    let lo = 0, hi = 300;
    for (let i = 0; i < 60; i++) {
        const mid = (lo + hi) / 2;
        const r = mid / perYear / 100;
        const pow = Math.pow(1 + r, n);
        if ((loan * r * pow) / (pow - 1) > emi) hi = mid; else lo = mid;
    }
    return Math.round(((lo + hi) / 2) * 10) / 10;
}

export default function PlanHowItWorks({ now }: { now: HowItWorksNow }) {
    const [open, setOpen] = useState(false);
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open]);

    return (
        <>
            <button
                type="button"
                onClick={() => setOpen(true)}
                title="How the plan is calculated"
                aria-label="How the plan is calculated"
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-gray-400 hover:bg-blue-50 hover:text-blue-700"
            >
                <Info className="h-4.5 w-4.5" />
            </button>
            {open && (
                <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8" onClick={() => setOpen(false)}>
                    <div className="w-full max-w-2xl rounded-2xl bg-white shadow-xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="How the plan is calculated">
                        <div className="flex items-start justify-between gap-3 border-b border-gray-100 px-5 py-4">
                            <div>
                                <h3 className="text-base font-bold text-gray-900">How the plan is calculated</h3>
                                <p className="text-xs text-gray-500">Formula for each interest type, a worked example, and your numbers.</p>
                            </div>
                            <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="rounded-full p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"><X className="h-5 w-5" /></button>
                        </div>
                        <div className="max-h-[75vh] space-y-5 overflow-y-auto px-5 py-4 text-sm text-gray-700">
                            <YourNumbers now={now} />
                            <Section title="1. Loan">
                                <Formula>Loan = Selling price − Down payment</Formula>
                                <Example>₹1,00,000 − ₹10,000 = <b>₹90,000</b></Example>
                            </Section>

                            <Section title="2. Reducing balance (recommended)">
                                <p>Interest is charged only on the amount the customer <b>still owes</b>. Every instalment is the same; the interest part falls and the principal part rises each time.</p>
                                <Formula>
                                    r = yearly rate ÷ 12 ÷ 100 &nbsp;(monthly)<br />
                                    Instalment = Loan × r × (1+r)ⁿ ÷ ((1+r)ⁿ − 1)<br />
                                    Interest in a row = balance still owed × r<br />
                                    Principal in a row = instalment − interest
                                </Formula>
                                <Example>
                                    Loan ₹90,000 · 10% a year · 9 monthly instalments<br />
                                    r = 10 ÷ 12 ÷ 100 = 0.008333 &nbsp;·&nbsp; (1+r)⁹ = 1.07755<br />
                                    Instalment = 90,000 × 0.008333 × 1.07755 ÷ 0.07755 = <b>₹10,421</b>
                                </Example>
                                <MiniTable
                                    head={['#', 'Pays', 'Interest', 'Principal', 'Balance']}
                                    rows={[
                                        ['1', '10,421', '90,000 × r = 750', '9,671', '80,329'],
                                        ['2', '10,421', '80,329 × r = 669', '9,752', '70,577'],
                                        ['3', '10,421', '70,577 × r = 588', '9,833', '60,745'],
                                        ['…', '…', 'keeps falling', 'keeps rising', '…'],
                                        ['9', '10,424', '87', '10,337', '0'],
                                    ]}
                                />
                                <p className="text-xs text-gray-500">The last instalment clears exactly what is left, so it can differ by a few rupees (rounding). Total payable ₹93,792 · interest ₹3,792.</p>
                            </Section>

                            <Section title="3. Flat">
                                <p>Interest is charged on the <b>full loan for the whole term</b>, even on money already paid back. Every instalment has the same interest part.</p>
                                <Formula>
                                    Total interest = Loan × rate% × years &nbsp;(years = instalments ÷ 12)<br />
                                    Instalment = (Loan + total interest) ÷ instalments
                                </Formula>
                                <Example>
                                    Interest = 90,000 × 10% × 9/12 = <b>₹6,750</b><br />
                                    Total = 90,000 + 6,750 = ₹96,750 &nbsp;·&nbsp; Instalment = 96,750 ÷ 9 = <b>₹10,750</b><br />
                                    Each row: ₹750 interest + ₹10,000 principal
                                </Example>
                                <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">10% flat costs the customer about the same as <b>17.7% reducing</b> — they keep paying interest on money already returned. Tell the customer the real cost.</p>
                            </Section>

                            <Section title="4. No interest">
                                <Formula>Instalment = Loan ÷ instalments</Formula>
                                <Example>90,000 ÷ 9 = <b>₹10,000</b> each · interest ₹0</Example>
                            </Section>

                            <Section title="5. Every 2 weeks / Weekly / Daily">
                                <p>Same formulas, but the year is split into <b>26</b> (every 2 weeks), <b>52</b> (weekly) or <b>365</b> (daily) periods instead of 12, and the dates step by 14, 7 or 1 day.</p>
                                <Formula>r = yearly rate ÷ 26 ÷ 100 &nbsp;or&nbsp; ÷ 52 ÷ 100 &nbsp;·&nbsp; Flat years = instalments ÷ 26 or ÷ 52</Formula>
                            </Section>

                            <Section title="6. Edit the schedule myself">
                                <p>You type each date and amount. The amounts must add up to at least the loan; dates must be in the future and in order.</p>
                                <Formula>Interest = total of your amounts − loan, shared across the rows in proportion to each amount</Formula>
                            </Section>

                            <Section title="Rounding & dates">
                                <ul className="list-disc space-y-1 pl-5">
                                    <li>Instalments are in whole rupees; the last one absorbs the rounding.</li>
                                    <li>Monthly dates keep the same day each month (31st → last day of a shorter month).</li>
                                    <li>If iTarang approved with a condition (minimum down payment, maximum loan, finish within N months), the plan must meet it before it can be saved.</li>
                                    <li>The customer confirms these exact rows by OTP; they become the collection schedule at dispatch.</li>
                                </ul>
                            </Section>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}

function YourNumbers({ now }: { now: HowItWorksNow }) {
    if (!(now.loan > 0) || now.emi == null || now.totalPayable == null) {
        return <p className="rounded-xl bg-gray-50 px-3 py-2 text-xs text-gray-500">Enter the selling price, down payment and instalments — your own numbers will be worked out here.</p>;
    }
    const perYear = PER_YEAR[now.frequency] ?? 12;
    const unit = UNIT[now.frequency] ?? 'month';
    const r = now.ratePct / perYear / 100;
    let line: ReactNode;
    if (now.custom) {
        line = <>Your typed rows add up to {inr(now.totalPayable)} → interest = {inr(now.totalPayable)} − {inr(now.loan)} = <b>{inr(now.totalInterest ?? 0)}</b></>;
    } else if (now.method === 'none' || now.ratePct === 0) {
        line = <>{inr(now.loan)} ÷ {now.count} = <b>{inr(now.emi)}</b> per {unit}</>;
    } else if (now.method === 'flat') {
        const years = now.count / perYear;
        const eq = reducingEquivalent(now.loan, now.emi, now.count, perYear);
        line = <>Interest = {inr(now.loan)} × {now.ratePct}% × {now.count}/{perYear} = <b>{inr((now.loan * now.ratePct * years) / 100)}</b> → ({inr(now.loan)} + interest) ÷ {now.count} = <b>{inr(now.emi)}</b> per {unit}{eq != null && <> · real cost ≈ <b>{eq}% reducing</b></>}</>;
    } else {
        const pow = Math.pow(1 + r, now.count);
        line = <>r = {now.ratePct} ÷ {perYear} ÷ 100 = {r.toFixed(6)} · (1+r)<sup>{now.count}</sup> = {pow.toFixed(5)} → {inr(now.loan)} × r × {pow.toFixed(5)} ÷ {(pow - 1).toFixed(5)} = <b>{inr(now.emi)}</b> per {unit}</>;
    }
    return (
        <div className="rounded-xl border border-blue-100 bg-blue-50 px-4 py-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-blue-800">Your plan right now</p>
            <p className="mt-1 text-sm text-blue-950">{line}</p>
            <p className="mt-1 text-xs text-blue-900">Loan {inr(now.loan)} · total payable {inr(now.totalPayable)} · interest {inr(now.totalInterest ?? 0)}</p>
        </div>
    );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
    return <section className="space-y-2"><h4 className="text-sm font-bold text-gray-900">{title}</h4>{children}</section>;
}
function Formula({ children }: { children: ReactNode }) {
    return <div className="rounded-lg bg-gray-50 px-3 py-2 font-mono text-xs leading-relaxed text-gray-800">{children}</div>;
}
function Example({ children }: { children: ReactNode }) {
    return <div className="rounded-lg border border-emerald-100 bg-emerald-50 px-3 py-2 text-xs leading-relaxed text-emerald-950"><span className="font-semibold">Example: </span>{children}</div>;
}
function MiniTable({ head, rows }: { head: string[]; rows: string[][] }) {
    return (
        <div className="overflow-x-auto rounded-lg border border-gray-100">
            <table className="w-full text-xs">
                <thead className="bg-gray-50 text-gray-500"><tr>{head.map((h) => <th key={h} className="px-2 py-1.5 text-left font-semibold">{h}</th>)}</tr></thead>
                <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-gray-100">{r.map((c, j) => <td key={j} className="px-2 py-1.5 tabular-nums">{c}</td>)}</tr>)}</tbody>
            </table>
        </div>
    );
}
