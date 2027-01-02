/**
 * KYC auto-approval settings (E-246).
 *
 * Stored as one jsonb blob under the `kyc_auto_approval` key in `app_settings`
 * — the same generic key/value store used by `ai_caller_enabled`,
 * `intellicar_battery_thresholds` and `fx_rates_fallback`. A dedicated table
 * would buy nothing: this is a singleton read by one ticker and written by one
 * admin form.
 *
 * The read path merges the stored patch over DEFAULTS rather than trusting the
 * row to be complete, so adding a field here is not a data migration — rows
 * written before the field existed simply pick up its default.
 *
 * THE WINDOW IS STORED IN WHOLE MINUTES, not hours. Hours were the first cut,
 * but the moment the window can be set to 2 minutes the unit stops working: 2
 * minutes is 0.0333… hours recurring, so every read/write round-trip drifts and
 * "2 minutes" eventually stops being 2 minutes. Minutes are exact for every
 * value the form can express, and the one place that needs a duration
 * (`slaDueAtFrom`) multiplies up rather than down.
 *
 * `slaHours` is still READ for backward compatibility — any row saved before
 * this change carries it and must keep meaning what it meant.
 *
 * DEFAULTS ARE OFF. Deploying E-246 plus this code changes no behaviour until
 * an admin explicitly turns it on at /admin/settings/kyc-automation. That is
 * deliberate: the sweep accepts identity cards without calling the verification
 * providers, so it must never switch itself on as a side effect of a deploy.
 */

import { eq } from "drizzle-orm";

import { db } from "@/lib/db";
import { appSettings, coBorrowers, leads } from "@/lib/db/schema";
import { isOtherFinance } from "@/lib/leads/payment-method";
import {
    DEFAULT_AUTO_APPROVAL_SCOPE,
    normalizeAutoApprovalScope,
    scopeCoversPaymentMethod,
    type AutoApprovalScope,
} from "@/lib/kyc/auto-approval-scope";

export {
    financeKindOf,
    scopeCoversPaymentMethod,
    scopeIsEmpty,
    type AutoApprovalScope,
    type FinanceKind,
} from "@/lib/kyc/auto-approval-scope";

const SETTINGS_KEY = "kyc_auto_approval";

/** Hard bounds on the SLA window: 1 minute to 7 days. */
export const MIN_SLA_MINUTES = 1;
export const MAX_SLA_MINUTES = 7 * 24 * 60; // 10080

/**
 * The choices the form offers as one-click presets, in minutes. Any value in
 * range is still accepted — the form's "Custom…" option can express minutes,
 * hours or days, and short windows are genuinely useful for testing the sweep
 * without waiting hours for it to fire.
 */
export const SLA_PRESETS_MINUTES = [
    5, 15, 30, 60, 120, 240, 480, 720, 1440, 2880,
] as const;

/**
 * The verification cards an admin can give their own window (E-248). Mirrors
 * `ADMIN_CARD_VERIFICATION_TYPES` in `final-decision.ts` — the sweep accepts
 * exactly these, so offering a window for anything else would be a setting that
 * does nothing.
 */
export const CARD_SLA_TYPES = ["aadhaar", "pan", "bank", "cibil", "rc"] as const;
export type CardSlaType = (typeof CARD_SLA_TYPES)[number];

/** What each card is called on the review screen, so the form matches it. */
export const CARD_SLA_LABELS: Record<CardSlaType, string> = {
    aadhaar: "Aadhaar Verification",
    pan: "PAN Verification",
    bank: "Bank Account Verification",
    cibil: "Equifax Credit Score",
    rc: "RC to Chassis (Vehicle)",
};

/**
 * 2 Jan 2027 — the co-borrower's own automation. Runs under the same master
 * switch and "Applies to", on a clock that starts when the dealer submits the
 * co-borrower's details and documents.
 */
export type CoBorrowerAutomationSettings = {
    enabled: boolean;
    /** Whole minutes, or null to follow the customer's windows. */
    slaMinutes: number | null;
    /** Per-card overrides; an absent card follows the window above. */
    cardSlaMinutes: Partial<Record<CardSlaType, number>>;
    autoVerifyConsent: boolean;
    autoApproveCards: boolean;
    /** Mark the co-borrower's uploaded documents verified. */
    autoVerifyDocs: boolean;
};

export type KycAutoApprovalSettings = {
    /** Master kill switch. Everything below is inert while this is false. */
    enabled: boolean;
    /**
     * 8 Dec 2026 — which finance the automation applies to. A file is only
     * admitted (deadline stamped) when its lead's payment_method falls under a
     * ticked kind; see `scopedToLead`. Both ticked = the pre-scope behaviour.
     */
    appliesTo: AutoApprovalScope;
    /** Whole minutes from dealer submission before the sweep may act. */
    slaMinutes: number;
    /**
     * Per-card overrides of `slaMinutes`, in whole minutes (E-248). A card
     * absent from this map inherits `slaMinutes`, which is why the map is
     * partial rather than a complete record defaulted to the global value —
     * "inherit" has to survive a later change to the global window, and a
     * materialised copy of it would silently stop tracking.
     *
     * Each card is accepted on its OWN deadline, and the case is only finally
     * approved once the last of them has passed. So a 1-hour Equifax window on
     * a 20-minute case does not just delay that card, it delays the approval —
     * which is the point: approving the case while a card is still inside its
     * review window would make the window meaningless.
     */
    cardSlaMinutes: Partial<Record<CardSlaType, number>>;
    /** Verify consent the moment it is signed, with no admin click. */
    autoVerifyConsent: boolean;
    /** Accept still-pending verification cards when the SLA expires. */
    autoApproveCards: boolean;
    /** Mark required supporting-doc requests verified when the SLA expires. */
    autoVerifyRequiredDocs: boolean;
    /** Run the final approve (this is what unlocks the dealer's Step 4). */
    autoFinalApprove: boolean;
    coBorrower: CoBorrowerAutomationSettings;
};

export const DEFAULT_KYC_AUTO_APPROVAL_SETTINGS: KycAutoApprovalSettings = {
    enabled: false,
    appliesTo: { ...DEFAULT_AUTO_APPROVAL_SCOPE },
    slaMinutes: 240, // 4 hours
    // Empty = every card inherits the global window, which is exactly how the
    // feature behaved before E-248.
    cardSlaMinutes: {},
    autoVerifyConsent: true,
    autoApproveCards: true,
    autoVerifyRequiredDocs: true,
    autoFinalApprove: true,
    // On: the sweep already accepted co-borrower cards before this block
    // existed, so a row saved without it must keep doing so.
    coBorrower: {
        enabled: true,
        slaMinutes: null,
        cardSlaMinutes: {},
        autoVerifyConsent: true,
        autoApproveCards: true,
        autoVerifyDocs: true,
    },
};

function toBool(raw: unknown, fallback: boolean): boolean {
    return typeof raw === "boolean" ? raw : fallback;
}

/** Clamp to [MIN, MAX] and round to a whole minute. Unparseable → default. */
export function clampSlaMinutes(raw: unknown): number {
    const n = Number(raw);
    if (!Number.isFinite(n)) return DEFAULT_KYC_AUTO_APPROVAL_SETTINGS.slaMinutes;
    return Math.min(MAX_SLA_MINUTES, Math.max(MIN_SLA_MINUTES, Math.round(n)));
}

/**
 * Render a minute count the way a human would say it. Used by the form, the
 * admin notification and the auto-action note written onto each card, so all
 * three describe the same window in the same words.
 */
export function formatSlaWindow(minutes: number): string {
    if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;

    if (minutes % 1440 === 0) {
        const d = minutes / 1440;
        return `${d} day${d === 1 ? "" : "s"}`;
    }
    if (minutes % 60 === 0) {
        const h = minutes / 60;
        return `${h} hour${h === 1 ? "" : "s"}`;
    }
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return `${h}h ${m}m`;
}

/**
 * Normalise whatever is in the jsonb column into a complete settings object.
 * Exported so the API route can validate a PUT body through the same funnel
 * the reader uses — one place decides what a valid setting is.
 *
 * `slaMinutes` wins when present; `slaHours` is the legacy shape and is only
 * consulted when it is not, so a row written before the unit change keeps
 * meaning exactly what it meant.
 */
/**
 * Normalise the per-card window map (E-248).
 *
 * Absent, null, empty string and unparseable all mean the SAME thing — "inherit
 * the global window" — and are dropped rather than stored, so the map only ever
 * contains real overrides. That is what lets the form send `{cibil: null}` to
 * clear one card back to the default without a separate delete call.
 *
 * Unknown keys are discarded: a card that the sweep does not accept cannot be
 * given a window, or the form would show a setting with no effect.
 */
function normalizeCardSlaMinutes(
    raw: unknown,
    base: Partial<Record<CardSlaType, number>>,
): Partial<Record<CardSlaType, number>> {
    if (raw === undefined) return { ...base };
    const patch = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;

    const out: Partial<Record<CardSlaType, number>> = {};
    for (const type of CARD_SLA_TYPES) {
        // A key present in the patch wins — including a null/empty one, which
        // is how a card is cleared back to the global window.
        const value = Object.hasOwn(patch, type) ? patch[type] : base[type];
        if (value === null || value === undefined || value === "") continue;
        const n = Number(value);
        if (!Number.isFinite(n)) continue;
        out[type] = clampSlaMinutes(n);
    }
    return out;
}

function normalizeCoBorrower(
    raw: unknown,
    base: CoBorrowerAutomationSettings,
): CoBorrowerAutomationSettings {
    const patch = (raw && typeof raw === "object" ? raw : {}) as Partial<
        Record<keyof CoBorrowerAutomationSettings, unknown>
    >;
    let slaMinutes = base.slaMinutes;
    if (patch.slaMinutes === null) slaMinutes = null;
    else if (patch.slaMinutes !== undefined && Number.isFinite(Number(patch.slaMinutes))) {
        slaMinutes = clampSlaMinutes(patch.slaMinutes);
    }
    return {
        enabled: toBool(patch.enabled, base.enabled),
        slaMinutes,
        cardSlaMinutes: normalizeCardSlaMinutes(patch.cardSlaMinutes, base.cardSlaMinutes),
        autoVerifyConsent: toBool(patch.autoVerifyConsent, base.autoVerifyConsent),
        autoApproveCards: toBool(patch.autoApproveCards, base.autoApproveCards),
        autoVerifyDocs: toBool(patch.autoVerifyDocs, base.autoVerifyDocs),
    };
}

export function normalizeKycAutoApprovalSettings(
    raw: unknown,
    base: KycAutoApprovalSettings = DEFAULT_KYC_AUTO_APPROVAL_SETTINGS,
): KycAutoApprovalSettings {
    const patch = (raw && typeof raw === "object" ? raw : {}) as Partial<
        Record<keyof KycAutoApprovalSettings | "slaHours", unknown>
    >;

    let slaMinutes = base.slaMinutes;
    if (patch.slaMinutes !== undefined) {
        slaMinutes = clampSlaMinutes(patch.slaMinutes);
    } else if (patch.slaHours !== undefined) {
        const hours = Number(patch.slaHours);
        if (Number.isFinite(hours)) slaMinutes = clampSlaMinutes(hours * 60);
    }

    return {
        enabled: toBool(patch.enabled, base.enabled),
        appliesTo: normalizeAutoApprovalScope(patch.appliesTo, base.appliesTo),
        slaMinutes,
        cardSlaMinutes: normalizeCardSlaMinutes(patch.cardSlaMinutes, base.cardSlaMinutes),
        autoVerifyConsent: toBool(patch.autoVerifyConsent, base.autoVerifyConsent),
        autoApproveCards: toBool(patch.autoApproveCards, base.autoApproveCards),
        autoVerifyRequiredDocs: toBool(
            patch.autoVerifyRequiredDocs,
            base.autoVerifyRequiredDocs,
        ),
        autoFinalApprove: toBool(patch.autoFinalApprove, base.autoFinalApprove),
        coBorrower: normalizeCoBorrower(patch.coBorrower, base.coBorrower),
    };
}

/**
 * Read the current settings. Never throws — a DB hiccup on this path must not
 * take down the dealer's submit route (which reads it to stamp the deadline) or
 * a consent save. Failing closed to `enabled: false` is the safe direction: the
 * worst case is that a case waits for a human, which is today's behaviour.
 */
export async function getKycAutoApprovalSettings(): Promise<KycAutoApprovalSettings> {
    try {
        const [row] = await db
            .select({ value: appSettings.value })
            .from(appSettings)
            .where(eq(appSettings.key, SETTINGS_KEY))
            .limit(1);
        return normalizeKycAutoApprovalSettings(row?.value);
    } catch (err) {
        console.error("[kyc-auto-approval] failed to read settings:", err);
        return { ...DEFAULT_KYC_AUTO_APPROVAL_SETTINGS };
    }
}

/**
 * Merge a partial patch over the current settings and persist the whole object.
 * Stores the complete blob (not the patch) so a reader never has to know which
 * generation of the shape it is looking at — which also means the legacy
 * `slaHours` key is dropped the first time a row is re-saved.
 */
export async function setKycAutoApprovalSettings(
    // Loose on purpose: normalize() validates, and a per-card `null` means
    // "clear the override" (see normalizeCardSlaMinutes).
    patch: Partial<KycAutoApprovalSettings> | Record<string, unknown>,
): Promise<KycAutoApprovalSettings> {
    const current = await getKycAutoApprovalSettings();
    const next = normalizeKycAutoApprovalSettings(patch, current);
    const now = new Date();

    await db
        .insert(appSettings)
        .values({ key: SETTINGS_KEY, value: next, updated_at: now })
        .onConflictDoUpdate({
            target: appSettings.key,
            set: { value: next, updated_at: now },
        });

    return next;
}

/**
 * The settings as they apply to ONE lead (8 Dec 2026). When the lead's finance
 * kind is not ticked under "Applies to", this returns the same settings with
 * `enabled: false`, so every admission path (`slaStampFor`, the consent clock,
 * the dealer-check restart) stays null for it without each one re-deriving the
 * rule. The sweep itself is untouched: it only ever sees rows that were
 * admitted, and a case keeps the admission it was given.
 */
export function scopedToLead(
    settings: KycAutoApprovalSettings,
    paymentMethod: string | null | undefined,
): KycAutoApprovalSettings {
    if (!settings.enabled) return settings;
    return scopeCoversPaymentMethod(settings.appliesTo, paymentMethod)
        ? settings
        : { ...settings, enabled: false };
}

/**
 * `scopedToLead` for callers that only have the lead id. Never throws: a
 * failed lookup is treated as "not covered" (enabled: false), the safe
 * direction — the case waits for a human.
 */
export async function getKycAutoApprovalSettingsForLead(
    leadId: string,
): Promise<KycAutoApprovalSettings> {
    const settings = await getKycAutoApprovalSettings();
    if (!settings.enabled) return settings;
    try {
        const [lead] = await db
            .select({ payment_method: leads.payment_method })
            .from(leads)
            .where(eq(leads.id, leadId))
            .limit(1);
        if (!lead) return { ...settings, enabled: false };
        return scopedToLead(settings, lead.payment_method);
    } catch (err) {
        console.error(`[kyc-auto-approval] failed to read lead ${leadId} for scope:`, err);
        return { ...settings, enabled: false };
    }
}

/**
 * The deadline to stamp on a queue row at dealer submit, or null when the
 * feature is off — the sweep skips NULL, so a case submitted while disabled can
 * never be auto-approved later by simply flipping the switch on.
 */
export function slaDueAtFrom(
    submittedAt: Date,
    settings: KycAutoApprovalSettings,
): Date | null {
    if (!settings.enabled) return null;
    return new Date(submittedAt.getTime() + settings.slaMinutes * 60_000);
}

/** The window that applies to one card: its own override, else the global one. */
export function cardSlaMinutesFor(
    type: CardSlaType,
    settings: KycAutoApprovalSettings,
): number {
    return settings.cardSlaMinutes[type] ?? settings.slaMinutes;
}

/** The co-borrower's overall window: its own, else the customer's. */
export function coBorrowerSlaMinutes(settings: KycAutoApprovalSettings): number {
    return settings.coBorrower.slaMinutes ?? settings.slaMinutes;
}

/** One co-borrower card: its override, else the co-borrower window, else the customer's card. */
export function coBorrowerCardSlaMinutesFor(
    type: CardSlaType,
    settings: KycAutoApprovalSettings,
): number {
    return (
        settings.coBorrower.cardSlaMinutes[type] ??
        settings.coBorrower.slaMinutes ??
        cardSlaMinutesFor(type, settings)
    );
}

/**
 * Whether signed consent verifies itself, and after how long, for one applicant.
 */
export function consentAutomationFor(
    applicant: "primary" | "co_borrower",
    settings: KycAutoApprovalSettings,
): { on: boolean; slaMinutes: number } {
    return applicant === "co_borrower"
        ? {
              on: settings.enabled && settings.coBorrower.enabled && settings.coBorrower.autoVerifyConsent,
              slaMinutes: coBorrowerSlaMinutes(settings),
          }
        : { on: settings.enabled && settings.autoVerifyConsent, slaMinutes: settings.slaMinutes };
}

/** Key of a co-borrower card inside the `sla_card_due_at` snapshot. */
export type CoBorrowerCardKey = `co_${CardSlaType}`;
export const coBorrowerCardKey = (type: CardSlaType): CoBorrowerCardKey => `co_${type}`;

/** The per-card deadline map to snapshot on the queue row. Null while off. */
export function cardSlaDueAtFrom(
    submittedAt: Date,
    settings: KycAutoApprovalSettings,
): Record<CardSlaType, string> | null {
    if (!settings.enabled) return null;
    const out = {} as Record<CardSlaType, string>;
    for (const type of CARD_SLA_TYPES) {
        out[type] = new Date(
            submittedAt.getTime() + cardSlaMinutesFor(type, settings) * 60_000,
        ).toISOString();
    }
    return out;
}

/**
 * Everything the queue row needs stamping at dealer submit (E-248).
 *
 * ONE FUNCTION BECAUSE THE THREE VALUES MUST AGREE. `sla_due_at` is the case
 * deadline, `sla_card_due_at` is the per-card snapshot, and `sla_next_due_at`
 * is the scheduler's pointer at the earliest of them all — the sweep selects on
 * that pointer, so a row whose pointer disagreed with its deadlines would
 * either be visited too early every tick or never visited at all.
 *
 * THE SNAPSHOT IS THE POINT. Resolving the per-card windows here, at submit,
 * rather than reading the settings when the sweep runs, is what keeps the
 * promise the settings screen makes: changing a window only affects cases
 * submitted from now on, and a case already in the queue keeps the deadlines it
 * was admitted under.
 *
 * All three are null while the feature is off, and every sweep predicate skips
 * null, so enabling it can never reach back over existing cases.
 *
 * WHO IS ON THE CLOCK. The snapshot is also the co-borrower's admission: the
 * sweep only touches co-borrower cards whose `co_*` key is in it.
 *   - "customer"     the customer's cards only
 *   - "both"         plus the co-borrower's (when its automation is on)
 *   - "co_borrower"  the customer is already settled, so only the
 *                    co-borrower's window decides when the case may be approved
 */
export type SlaStamp = {
    sla_due_at: Date | null;
    sla_card_due_at: Partial<Record<CardSlaType | CoBorrowerCardKey, string>> | null;
    sla_next_due_at: Date | null;
};

export function slaStampFor(
    submittedAt: Date,
    settings: KycAutoApprovalSettings,
    who: "customer" | "both" | "co_borrower" = "customer",
): SlaStamp {
    const withCoBorrower = who !== "customer" && settings.enabled && settings.coBorrower.enabled;
    if (who === "co_borrower" && !withCoBorrower) {
        return { sla_due_at: null, sla_card_due_at: null, sla_next_due_at: null };
    }
    const at = (minutes: number) => new Date(submittedAt.getTime() + minutes * 60_000);

    const caseDue =
        who === "co_borrower" ? at(coBorrowerSlaMinutes(settings)) : slaDueAtFrom(submittedAt, settings);
    let cardDue: SlaStamp["sla_card_due_at"] =
        who === "co_borrower" ? {} : cardSlaDueAtFrom(submittedAt, settings);
    if (withCoBorrower) {
        cardDue = { ...cardDue };
        for (const type of CARD_SLA_TYPES) {
            cardDue[coBorrowerCardKey(type)] = at(coBorrowerCardSlaMinutesFor(type, settings)).toISOString();
        }
    }

    let next: Date | null = caseDue;
    if (cardDue) {
        for (const iso of Object.values(cardDue)) {
            const t = new Date(iso);
            if (!next || t.getTime() < next.getTime()) next = t;
        }
    }

    return { sla_due_at: caseDue, sla_card_due_at: cardDue, sla_next_due_at: next };
}

/**
 * The stamp for a CUSTOMER submission on a real lead. Includes the co-borrower
 * when one has already been submitted, so re-stamping the row cannot drop it
 * off the clock. Other/Self Finance co-borrowers are optional extra information
 * (9 Dec 2026) and never go on it.
 */
export async function slaStampForLead(
    leadId: string,
    submittedAt: Date,
    settings: KycAutoApprovalSettings,
): Promise<SlaStamp> {
    if (!settings.enabled || !settings.coBorrower.enabled) return slaStampFor(submittedAt, settings);
    try {
        const [row] = await db
            .select({
                payment_method: leads.payment_method,
                submitted: coBorrowers.verification_submitted_at,
            })
            .from(leads)
            .leftJoin(coBorrowers, eq(coBorrowers.lead_id, leads.id))
            .where(eq(leads.id, leadId))
            .limit(1);
        const include = Boolean(row?.submitted) && !isOtherFinance(row?.payment_method);
        return slaStampFor(submittedAt, settings, include ? "both" : "customer");
    } catch (err) {
        console.error(`[kyc-auto-approval] co-borrower lookup for lead ${leadId} failed:`, err);
        return slaStampFor(submittedAt, settings);
    }
}
