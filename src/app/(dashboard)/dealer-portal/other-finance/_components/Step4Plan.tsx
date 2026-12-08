'use client';

/**
 * Step 4 for an Other/Self Finance lead (9 Dec): no iTarang loan products —
 * the dealer lends, so Step 4 is the dealer's own plan on the lead's
 * Other/Self Finance file: plan → customer OTP (SMS + call) → down payment &
 * dispatch. Same steps as the file page's "Plan & schedule" tab (PlanSteps).
 */
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, Clock, ExternalLink, ShieldCheck } from 'lucide-react';
import { api, Btn, Card, OfApiError } from './shared';
import { PlanTab, PRE_DECISION, type Detail } from './PlanSteps';

const WAIT_COPY: Record<string, string> = {
    checks_pending: 'iTarang is checking the customer’s documents and consent.',
    waiting_wallet: 'The credit report waits for a wallet recharge.',
    report_pending: 'The credit report is being run.',
    needs_decision: 'Results are in — iTarang is deciding (clean files approve automatically).',
    document_requested: 'iTarang asked for a document — upload it on the KYC page.',
};

export default function OtherFinanceStep4({ leadId, readOnly = false }: { leadId: string; readOnly?: boolean }) {
    const router = useRouter();
    const [planId, setPlanId] = useState<string | null | undefined>(undefined);
    const [d, setD] = useState<Detail | null>(null);
    const [err, setErr] = useState<string | null>(null);

    const [tick, setTick] = useState(0);
    const load = useCallback(() => setTick((t) => t + 1), []);

    useEffect(() => {
        let alive = true;
        api<{ plan: { id: string } | null }>(`/api/dealer/other-finance/by-lead/${leadId}`)
            .then(async (r) => {
                const detail = r.plan ? await api<Detail>(`/api/dealer/other-finance/files/${r.plan.id}`) : null;
                if (!alive) return;
                setPlanId(r.plan?.id ?? null);
                setD(detail);
            })
            .catch((e) => { if (alive) setErr(e instanceof OfApiError ? e.message : 'Could not load the Other/Self Finance file'); });
        return () => { alive = false; };
    }, [leadId, tick]);

    if (err) return <Card className="p-5 text-sm text-rose-700">{err}</Card>;
    if (planId === undefined || (planId && !d)) return <div className="h-40 animate-pulse rounded-2xl bg-gray-100" />;
    if (!planId || !d) {
        return (
            <Card className="p-5">
                <h3 className="text-sm font-bold text-gray-900">No Other/Self Finance file yet</h3>
                <p className="mt-1 text-sm text-gray-500">The file opens when Other/Self Finance is enabled for your dealership. Ask iTarang to switch it on.</p>
            </Card>
        );
    }

    const p = d.plan;
    const fileHref = `/dealer-portal/other-finance/${p.id}`;
    const waiting = PRE_DECISION.includes(p.status);

    return (
        <div className="space-y-4">
            <Card className="flex flex-col gap-3 p-5 md:flex-row md:items-center md:justify-between">
                <div className="flex items-start gap-3">
                    <div className={`rounded-xl p-2.5 ${waiting ? 'bg-indigo-50 text-indigo-700' : 'bg-emerald-50 text-emerald-700'}`}>{waiting ? <Clock className="h-5 w-5" /> : p.status === 'active' ? <CheckCircle2 className="h-5 w-5" /> : <ShieldCheck className="h-5 w-5" />}</div>
                    <div>
                        <p className="font-bold text-gray-900">Other/Self Finance · {p.file_no} · {d.file.status_label}</p>
                        <p className="mt-0.5 text-sm text-gray-600">
                            {waiting
                                ? WAIT_COPY[p.status] ?? 'iTarang is verifying the customer.'
                                : p.status === 'active'
                                    ? 'Battery dispatched — record EMIs and see battery health on the file.'
                                    : 'You lend and collect. Choose the plan below — no iTarang loan product is needed.'}
                        </p>
                    </div>
                </div>
                <Btn href={fileHref} variant="secondary" size="sm"><ExternalLink className="h-4 w-4" /> Open the file</Btn>
            </Card>

            {waiting ? (
                <Card className="p-5 text-sm text-gray-600">The plan form opens here as soon as iTarang approves the customer. Verification details and the credit report are on the file’s Verification tab.</Card>
            ) : readOnly && p.status === 'approved' ? (
                <Card className="p-5 text-sm text-gray-600">View only — the dealer enters the plan.</Card>
            ) : (
                <PlanTab d={d} reload={load} onRecord={() => router.push(fileHref)} />
            )}
        </div>
    );
}
