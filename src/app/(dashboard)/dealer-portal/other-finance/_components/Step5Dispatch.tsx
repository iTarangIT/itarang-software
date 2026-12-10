'use client';

/**
 * Step 5 for an Other/Self Finance lead (Kartik review, 10 Dec 2026): the
 * plan was made and confirmed by the customer's OTP at Step 4; here the dealer
 * records the down payment and dispatches the battery. After dispatch the
 * EMI schedule shows, with links to Collections and the file.
 */
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, ExternalLink } from 'lucide-react';
import { api, Btn, Card, OfApiError } from './shared';
import { DispatchCard, PlanSummary, ScheduleTable, type Detail } from './PlanSteps';

export default function OtherFinanceStep5({ leadId }: { leadId: string }) {
    const router = useRouter();
    const [d, setD] = useState<Detail | null>(null);
    const [err, setErr] = useState<string | null>(null);
    const [tick, setTick] = useState(0);
    const reload = useCallback(() => setTick((t) => t + 1), []);

    useEffect(() => {
        let alive = true;
        api<{ plan: { id: string } | null }>(`/api/dealer/other-finance/by-lead/${leadId}`)
            .then(async (r) => {
                if (!r.plan) throw new Error('No Other/Self Finance file on this lead.');
                const detail = await api<Detail>(`/api/dealer/other-finance/files/${r.plan.id}`);
                if (alive) setD(detail);
            })
            .catch((e) => { if (alive) setErr(e instanceof OfApiError || e instanceof Error ? e.message : 'Could not load the file'); });
        return () => { alive = false; };
    }, [leadId, tick]);

    if (err) return <Card className="p-5 text-sm text-rose-700">{err}</Card>;
    if (!d) return <div className="h-40 animate-pulse rounded-2xl bg-gray-100" />;
    const p = d.plan;
    const fileHref = `/dealer-portal/other-finance/${p.id}`;

    if (p.status === 'active' || p.status === 'closed') {
        return (
            <div className="space-y-4">
                <Card className="flex flex-col gap-3 p-5 md:flex-row md:items-center md:justify-between">
                    <div className="flex items-start gap-3">
                        <div className="rounded-xl bg-emerald-50 p-2.5 text-emerald-700"><CheckCircle2 className="h-5 w-5" /></div>
                        <div>
                            <p className="font-bold text-gray-900">Dispatched · {p.file_no}</p>
                            <p className="mt-0.5 text-sm text-gray-600">The sale is complete. Record instalments as the customer pays — from Collections or the file.</p>
                        </div>
                    </div>
                    <div className="flex gap-2">
                        <Btn href="/dealer-portal/other-finance/collections" variant="secondary" size="sm">Collections</Btn>
                        <Btn href={fileHref} variant="secondary" size="sm"><ExternalLink className="h-4 w-4" /> EMIs &amp; battery</Btn>
                    </div>
                </Card>
                <ScheduleTable d={d} onRecord={() => router.push(fileHref)} />
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <PlanSummary d={d} />
            <DispatchCard d={d} reload={reload} />
        </div>
    );
}
