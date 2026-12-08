/**
 * KYC auto-approval — which finance the automation applies to (8 Dec 2026).
 *
 * Pure: no DB, no I/O, so it can be unit-tested and imported from the form.
 *
 * The Sales Head ticks iTarang Finance, Other/Self Finance, or both under the
 * master switch. A file is admitted to the sweep only when its lead's
 * payment_method falls under a ticked kind. Cash files never reach KYC, so the
 * split is simply: `other_finance` / `dealer_finance` → Other/Self Finance,
 * everything else (NBFC `finance`, legacy null) → iTarang Finance.
 */

export type FinanceKind = "itarang_finance" | "other_finance";

export type AutoApprovalScope = {
    /** Files financed through iTarang's NBFC partners (payment_method 'finance'). */
    itarangFinance: boolean;
    /** Files the dealer finances themself (payment_method 'other_finance' / 'dealer_finance'). */
    otherFinance: boolean;
};

export const FINANCE_KIND_LABELS: Record<FinanceKind, string> = {
    itarang_finance: "iTarang Finance",
    other_finance: "Other/Self Finance",
};

/** Both ticked = how the feature behaved before the scope existed. */
export const DEFAULT_AUTO_APPROVAL_SCOPE: AutoApprovalScope = {
    itarangFinance: true,
    otherFinance: true,
};

export function financeKindOf(paymentMethod: string | null | undefined): FinanceKind {
    return paymentMethod === "other_finance" || paymentMethod === "dealer_finance"
        ? "other_finance"
        : "itarang_finance";
}

/** Merge a loose patch over `base`; anything not a boolean keeps the base value. */
export function normalizeAutoApprovalScope(
    raw: unknown,
    base: AutoApprovalScope = DEFAULT_AUTO_APPROVAL_SCOPE,
): AutoApprovalScope {
    const patch = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof AutoApprovalScope, unknown>>;
    return {
        itarangFinance: typeof patch.itarangFinance === "boolean" ? patch.itarangFinance : base.itarangFinance,
        otherFinance: typeof patch.otherFinance === "boolean" ? patch.otherFinance : base.otherFinance,
    };
}

export function scopeCoversPaymentMethod(
    scope: AutoApprovalScope,
    paymentMethod: string | null | undefined,
): boolean {
    return financeKindOf(paymentMethod) === "other_finance" ? scope.otherFinance : scope.itarangFinance;
}

/** True when the switch is on but no finance kind is ticked — nothing would ever be admitted. */
export function scopeIsEmpty(scope: AutoApprovalScope): boolean {
    return !scope.itarangFinance && !scope.otherFinance;
}
