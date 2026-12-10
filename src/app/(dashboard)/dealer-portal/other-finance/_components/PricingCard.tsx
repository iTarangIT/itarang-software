'use client';

/**
 * Other/Self Finance — the dealer's pricing card on the wallet page
 * (E-408, Kartik review 10 Dec 2026). Shows what ONE complete file costs, both
 * ways, and lets the dealer choose:
 *   - Step by step: each check is charged once when it succeeds, the credit
 *     report when it comes back, the disbursal charge at dispatch;
 *   - One-time fee: one charge at KYC Submit for the whole file, nothing else.
 * A change applies to files not yet submitted.
 */
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle2, Layers, Receipt } from 'lucide-react';
import { api, Card, money, OfApiError } from './shared';

type View = { mode: 'step' | 'full_file'; full_file_charge: number; step_total: number; per_file: number; lines: Array<{ key: string; label: string; amount: number; when: string }> };

export function PricingCard({ onChanged }: { onChanged?: () => void }) {
    const [v, setV] = useState<View | null>(null);
    const [saving, setSaving] = useState<string | null>(null);

    useEffect(() => {
        api<View>('/api/dealer/other-finance/charge-mode').then(setV).catch(() => setV(null));
    }, []);

    const choose = async (mode: View['mode']) => {
        if (!v || v.mode === mode) return;
        setSaving(mode);
        try {
            setV(await api<View>('/api/dealer/other-finance/charge-mode', { method: 'PUT', json: { mode } }));
            toast.success(mode === 'full_file' ? 'One-time fee per file chosen' : 'Step-by-step charges chosen');
            onChanged?.();
        } catch (e) {
            toast.error(e instanceof OfApiError ? e.message : 'Could not save');
        } finally {
            setSaving(null);
        }
    };

    if (!v) return null;

    const option = (mode: View['mode'], title: string, price: number, icon: React.ReactNode, body: React.ReactNode) => {
        const on = v.mode === mode;
        return (
            <button
                type="button"
                onClick={() => void choose(mode)}
                disabled={!!saving}
                className={`flex-1 rounded-2xl border-2 p-4 text-left transition ${on ? 'border-[#0047AB] bg-[#0047AB]/5' : 'border-gray-100 hover:border-gray-200'} disabled:opacity-70`}
            >
                <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 text-sm font-bold text-gray-900">{icon}{title}</span>
                    {on ? <span className="inline-flex items-center gap-1 rounded-full bg-[#0047AB] px-2 py-0.5 text-[11px] font-bold text-white"><CheckCircle2 className="h-3 w-3" />Your choice</span> : <span className="text-[11px] font-semibold text-gray-400">{saving === mode ? 'Saving…' : 'Choose'}</span>}
                </div>
                <p className="mt-2 text-2xl font-extrabold text-gray-900">{money(price)} <span className="text-xs font-medium text-gray-500">per complete file</span></p>
                <div className="mt-2 text-xs text-gray-600">{body}</div>
            </button>
        );
    };

    return (
        <Card className="p-5">
            <h2 className="text-base font-bold text-gray-900">Pricing — what one file costs</h2>
            <p className="mt-1 text-sm text-gray-500">
                Processing one complete file, from verification to disbursal, costs <b className="text-gray-900">{money(v.per_file)}</b> with your current choice. Choose how you want to be charged — it applies to files you have not submitted yet.
            </p>
            <div className="mt-4 flex flex-col gap-3 md:flex-row">
                {option('full_file', 'One-time fee', v.full_file_charge, <Receipt className="h-4 w-4 text-[#0047AB]" />, (
                    <p>Charged once when you submit the KYC. Covers every check, the credit report and dispatch — no other deduction on that file, and no refund if the file stops.</p>
                ))}
                {option('step', 'Step by step', v.step_total, <Layers className="h-4 w-4 text-[#0047AB]" />, (
                    <ul className="space-y-0.5">
                        {v.lines.map((l) => (
                            <li key={l.key} className="flex justify-between gap-2"><span>{l.label} <span className="text-gray-400">· {l.when}</span></span><b>{money(l.amount)}</b></li>
                        ))}
                        <li className="pt-1 text-[11px] text-gray-500">Each check is charged once per file, only when it succeeds. A failed check is not charged.</li>
                    </ul>
                ))}
            </div>
        </Card>
    );
}
