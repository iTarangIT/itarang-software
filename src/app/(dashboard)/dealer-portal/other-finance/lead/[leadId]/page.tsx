'use client';

/** /dealer-portal/other-finance/lead/[leadId] — jump from a lead to its Other Finance file. */
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { api, Btn, Card } from '../../_components/shared';

export default function OtherFinanceByLeadPage() {
    const { leadId } = useParams<{ leadId: string }>();
    const router = useRouter();
    const [state, setState] = useState<'loading' | 'none' | 'error'>('loading');
    useEffect(() => {
        api<{ plan: { id: string } | null }>(`/api/dealer/other-finance/by-lead/${leadId}`)
            .then((d) => { if (d.plan) router.replace(`/dealer-portal/other-finance/${d.plan.id}`); else setState('none'); })
            .catch(() => setState('error'));
    }, [leadId, router]);
    if (state === 'loading') return <div className="flex items-center gap-2 py-20 justify-center text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Opening the file…</div>;
    return (
        <div className="mx-auto max-w-md pt-10">
            <Card className="p-6 text-center">
                <p className="text-base font-semibold text-gray-900">{state === 'none' ? 'No Other/Self Finance file for this lead' : 'Could not open the file'}</p>
                <p className="mt-1 text-sm text-gray-500">{state === 'none' ? 'A file is opened when a lead is saved with “Other/Self Finance” as the payment method and your dealership has it switched on.' : 'Please try again in a moment.'}</p>
                <div className="mt-5 flex justify-center gap-2"><Btn href="/dealer-portal/other-finance" variant="secondary">Other/Self Finance home</Btn><Btn href={`/dealer-portal/leads/${leadId}/kyc`}>Open the lead</Btn></div>
            </Card>
        </div>
    );
}
