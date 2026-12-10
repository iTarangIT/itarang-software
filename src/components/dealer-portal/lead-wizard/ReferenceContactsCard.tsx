'use client';

// E-407 (10 Dec 2026) — two optional reference contact numbers on Step 2
// (customer) and Step 3 (co-borrower). Never gates Submit.

import { useEffect, useState } from 'react';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { SectionCard, InputField } from './shared';

const toLocal = (p: string | null | undefined) => (p ? p.replace(/^\+91/, '') : '');
const valid = (v: string) => v.trim() === '' || /^[6-9]\d{9}$/.test(v.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, ''));

export default function ReferenceContactsCard({ leadId, docFor, disabled }: {
    leadId: string;
    docFor: 'customer' | 'borrower';
    disabled?: boolean;
}) {
    const [p1, setP1] = useState('');
    const [p2, setP2] = useState('');
    const [saved, setSaved] = useState<{ p1: string; p2: string }>({ p1: '', p2: '' });
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let alive = true;
        fetch(`/api/kyc/${leadId}/references?for=${docFor}`, { cache: 'no-store' })
            .then(r => r.json())
            .then(j => {
                if (!alive || !j?.success) return;
                const a = toLocal(j.data.reference_phone_1);
                const b = toLocal(j.data.reference_phone_2);
                setP1(a); setP2(b); setSaved({ p1: a, p2: b });
            })
            .catch(() => { /* optional — leave blank */ });
        return () => { alive = false; };
    }, [leadId, docFor]);

    const dirty = p1 !== saved.p1 || p2 !== saved.p2;
    const err1 = valid(p1) ? undefined : 'Enter a 10-digit mobile number';
    const err2 = valid(p2) ? undefined : 'Enter a 10-digit mobile number';

    const save = async () => {
        if (err1 || err2) return;
        setSaving(true); setError(null);
        try {
            const r = await fetch(`/api/kyc/${leadId}/references`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ for: docFor, reference_phone_1: p1, reference_phone_2: p2 }),
            });
            const j = await r.json().catch(() => null);
            if (!j?.success) { setError(j?.error?.message || 'Could not save the reference numbers'); return; }
            const a = toLocal(j.data.reference_phone_1);
            const b = toLocal(j.data.reference_phone_2);
            setP1(a); setP2(b); setSaved({ p1: a, p2: b });
        } catch {
            setError('Could not save the reference numbers');
        } finally {
            setSaving(false);
        }
    };

    return (
        <SectionCard
            title={docFor === 'borrower' ? 'Co-borrower Reference Contacts (optional)' : 'Reference Contacts (optional)'}
            action={!dirty && (saved.p1 || saved.p2)
                ? <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-600"><CheckCircle2 className="w-4 h-4" />Saved</span>
                : undefined}
        >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <InputField label="Reference contact number 1" value={p1} onChange={setP1} error={err1}
                    placeholder="10-digit mobile" inputMode="tel" maxLength={13} disabled={disabled} />
                <InputField label="Reference contact number 2" value={p2} onChange={setP2} error={err2}
                    placeholder="10-digit mobile" inputMode="tel" maxLength={13} disabled={disabled} />
            </div>
            {error && <p className="text-xs text-red-600 font-bold mt-3">{error}</p>}
            {!disabled && dirty && (
                <button type="button" onClick={save} disabled={saving || !!err1 || !!err2}
                    className="mt-4 px-4 py-2 bg-[#0047AB] text-white rounded-xl text-xs font-bold hover:bg-[#003580] transition-all disabled:opacity-50 inline-flex items-center gap-1.5">
                    {saving && <Loader2 className="w-3 h-3 animate-spin" />} Save reference numbers
                </button>
            )}
        </SectionCard>
    );
}
