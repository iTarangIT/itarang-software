"use client";

// The co-borrower's half of KYC automation: same idea as the customer's, on a
// clock that starts when the dealer submits the co-borrower.

import { useState } from "react";

import { Input } from "@/components/ui/input";
import {
    CARD_LABELS,
    CARD_TYPES,
    PRESETS,
    UNITS,
    formatWindow,
    splitMinutes,
    type CardType,
    type UnitKey,
} from "./kycWindow";

export type CoBorrowerSettings = {
    enabled: boolean;
    /** Whole minutes; null follows the customer's windows. */
    slaMinutes: number | null;
    cardSlaMinutes: Partial<Record<CardType, number>>;
    autoVerifyConsent: boolean;
    autoApproveCards: boolean;
    autoVerifyDocs: boolean;
};

const TOGGLES: {
    key: "autoVerifyConsent" | "autoApproveCards" | "autoVerifyDocs";
    label: string;
    hint: string;
}[] = [
    {
        key: "autoVerifyConsent",
        label: "Auto-verify co-borrower consent",
        hint: "A signed co-borrower consent is verified when the co-borrower window ends.",
    },
    {
        key: "autoApproveCards",
        label: "Auto-accept pending co-borrower cards",
        hint: "Aadhaar, PAN, bank, credit score and RC. A card you rejected, or asked for documents on, is left as it is.",
    },
    {
        key: "autoVerifyDocs",
        label: "Auto-verify co-borrower documents",
        hint: "The documents the dealer uploaded for the co-borrower. Rejected ones are left alone.",
    },
];

const SELECT =
    "h-9 rounded-md border border-border bg-surface px-2 text-sm text-ink disabled:opacity-50";

/** One window: follow the default, a preset, or a custom length. */
function WindowPicker({
    label,
    value,
    fallback,
    fallbackLabel,
    disabled,
    onChange,
}: {
    label: string;
    value: number | null;
    /** The window that applies while nothing is chosen here. */
    fallback: number;
    fallbackLabel: string;
    disabled: boolean;
    onChange: (minutes: number | null) => void;
}) {
    // Text being typed is kept apart, so clearing the box does not change the window.
    const [typing, setTyping] = useState<{ text: string; unit: UnitKey } | null>(null);
    const custom = value !== null && (typing !== null || !PRESETS.includes(value));
    const split = splitMinutes(value ?? fallback);
    const shown = typing ?? { text: String(split.value), unit: split.unit };

    function type(text: string, unit: UnitKey) {
        setTyping({ text, unit });
        const n = Number(text);
        if (!Number.isFinite(n) || n <= 0) return;
        onChange(Math.round(n * UNITS.find((u) => u.key === unit)!.mult));
    }

    return (
        <div className="flex flex-wrap items-center gap-2">
            <select
                aria-label={label}
                className={SELECT}
                disabled={disabled}
                value={value === null ? "default" : custom ? "custom" : String(value)}
                onChange={(e) => {
                    const v = e.target.value;
                    if (v === "custom") {
                        const s = splitMinutes(value ?? fallback);
                        setTyping({ text: String(s.value), unit: s.unit });
                        onChange(value ?? fallback);
                        return;
                    }
                    setTyping(null);
                    onChange(v === "default" ? null : Number(v));
                }}
            >
                <option value="default">
                    {fallbackLabel} ({formatWindow(fallback)})
                </option>
                {PRESETS.map((m) => (
                    <option key={m} value={String(m)}>
                        {formatWindow(m)}
                    </option>
                ))}
                <option value="custom">Custom…</option>
            </select>
            {custom && (
                <>
                    <div className="w-20">
                        <Input
                            type="number"
                            min="1"
                            step="1"
                            aria-label={`${label}: length`}
                            value={shown.text}
                            disabled={disabled}
                            onChange={(e) => type(e.target.value, shown.unit)}
                        />
                    </div>
                    <select
                        aria-label={`${label}: unit`}
                        className={SELECT}
                        value={shown.unit}
                        disabled={disabled}
                        onChange={(e) => type(shown.text, e.target.value as UnitKey)}
                    >
                        {UNITS.map((u) => (
                            <option key={u.key} value={u.key}>
                                {u.label}
                            </option>
                        ))}
                    </select>
                </>
            )}
        </div>
    );
}

export function CoBorrowerAutomationSection({
    value,
    onChange,
    automationOn,
    customerMinutes,
    customerCardMinutes,
    otherFinanceTicked,
}: {
    value: CoBorrowerSettings;
    onChange: (next: Partial<CoBorrowerSettings>) => void;
    automationOn: boolean;
    customerMinutes: number;
    customerCardMinutes: Partial<Record<CardType, number>>;
    otherFinanceTicked: boolean;
}) {
    const on = automationOn && value.enabled;

    function setCard(type: CardType, minutes: number | null) {
        const next = { ...value.cardSlaMinutes };
        if (minutes === null) delete next[type];
        else next[type] = minutes;
        onChange({ cardSlaMinutes: next });
    }

    return (
        <div className="space-y-4 rounded-lg border border-border bg-surface-subtle p-4">
            <label
                className={`flex items-start gap-3 ${
                    automationOn ? "cursor-pointer" : "cursor-not-allowed opacity-50"
                }`}
            >
                <input
                    type="checkbox"
                    className="mt-1 h-4 w-4"
                    checked={value.enabled}
                    disabled={!automationOn}
                    onChange={(e) => onChange({ enabled: e.target.checked })}
                />
                <span>
                    <span className="block text-sm font-medium text-ink">
                        Co-borrower KYC auto-approval
                    </span>
                    <span className="mt-0.5 block text-xs text-ink-muted">
                        Starts when the dealer submits the co-borrower&apos;s details and documents.
                        While this is off, the co-borrower waits for a person and the file is not
                        approved until someone accepts it.
                    </span>
                    {otherFinanceTicked && (
                        <span className="mt-1 block text-xs text-ink-muted">
                            On Other/Self Finance files the co-borrower is optional, so only its
                            consent is automatic. Its cards and documents wait for a person.
                        </span>
                    )}
                </span>
            </label>

            {on && (
                <>
                    <div className="space-y-2">
                        <span className="block text-sm font-medium text-ink">
                            Co-borrower review window
                        </span>
                        <WindowPicker
                            label="Co-borrower review window"
                            value={value.slaMinutes}
                            fallback={customerMinutes}
                            fallbackLabel="Same as customer"
                            disabled={false}
                            onChange={(slaMinutes) => onChange({ slaMinutes })}
                        />
                    </div>

                    <div className="divide-y divide-border rounded-lg border border-border bg-surface">
                        {CARD_TYPES.map((type) => (
                            <div key={type} className="flex flex-wrap items-center gap-2 px-3 py-2">
                                <span className="min-w-[190px] flex-1 text-sm text-ink">
                                    {CARD_LABELS[type]}
                                </span>
                                <WindowPicker
                                    label={`Co-borrower ${CARD_LABELS[type]}`}
                                    value={value.cardSlaMinutes[type] ?? null}
                                    fallback={
                                        value.slaMinutes ?? customerCardMinutes[type] ?? customerMinutes
                                    }
                                    fallbackLabel="Default"
                                    disabled={!value.autoApproveCards}
                                    onChange={(minutes) => setCard(type, minutes)}
                                />
                            </div>
                        ))}
                    </div>

                    <div className="space-y-3">
                        {TOGGLES.map((t) => (
                            <label key={t.key} className="flex cursor-pointer items-start gap-3">
                                <input
                                    type="checkbox"
                                    className="mt-1 h-4 w-4"
                                    checked={value[t.key]}
                                    onChange={(e) => onChange({ [t.key]: e.target.checked })}
                                />
                                <span>
                                    <span className="block text-sm text-ink">{t.label}</span>
                                    <span className="mt-0.5 block text-xs text-ink-muted">{t.hint}</span>
                                </span>
                            </label>
                        ))}
                    </div>
                </>
            )}
        </div>
    );
}
