import { describe, expect, it } from "vitest";

import {
    DEFAULT_AUTO_APPROVAL_SCOPE,
    financeKindOf,
    normalizeAutoApprovalScope,
    scopeCoversPaymentMethod,
    scopeIsEmpty,
} from "../auto-approval-scope";

describe("KYC auto-approval scope (iTarang Finance / Other-Self Finance)", () => {
    it("classifies payment methods", () => {
        expect(financeKindOf("finance")).toBe("itarang_finance");
        expect(financeKindOf(null)).toBe("itarang_finance");
        expect(financeKindOf(undefined)).toBe("itarang_finance");
        expect(financeKindOf("other_finance")).toBe("other_finance");
        expect(financeKindOf("dealer_finance")).toBe("other_finance");
    });

    it("defaults to both so rows saved before the scope existed keep working", () => {
        expect(normalizeAutoApprovalScope(undefined)).toEqual({ itarangFinance: true, otherFinance: true });
        expect(normalizeAutoApprovalScope({ otherFinance: false })).toEqual({ itarangFinance: true, otherFinance: false });
        expect(normalizeAutoApprovalScope({ itarangFinance: "no" }, { itarangFinance: false, otherFinance: true }))
            .toEqual({ itarangFinance: false, otherFinance: true });
    });

    it("only covers a file whose finance kind is ticked", () => {
        const onlyOther = { itarangFinance: false, otherFinance: true };
        expect(scopeCoversPaymentMethod(onlyOther, "other_finance")).toBe(true);
        expect(scopeCoversPaymentMethod(onlyOther, "finance")).toBe(false);
        const onlyItarang = { itarangFinance: true, otherFinance: false };
        expect(scopeCoversPaymentMethod(onlyItarang, "finance")).toBe(true);
        expect(scopeCoversPaymentMethod(onlyItarang, "dealer_finance")).toBe(false);
        expect(scopeCoversPaymentMethod(DEFAULT_AUTO_APPROVAL_SCOPE, "other_finance")).toBe(true);
    });

    it("flags an empty scope", () => {
        expect(scopeIsEmpty({ itarangFinance: false, otherFinance: false })).toBe(true);
        expect(scopeIsEmpty(DEFAULT_AUTO_APPROVAL_SCOPE)).toBe(false);
    });
});
