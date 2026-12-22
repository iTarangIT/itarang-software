import { describe, expect, it } from "vitest";

import {
  addTotals, INCENTIVE_RELEASE_ROLES, inr, isVoucherLink, parseAmount, parseEventKey, releaseProblem, totalsOf,
  voucherForViewer, voucherProblem, ZERO,
} from "../incentiveRules";

describe("Trontek incentive rules", () => {
  it("pending = earned + adjustments − released, without float drift", () => {
    const t = totalsOf([
      { kind: "earned", amount: "300.10" },
      { kind: "earned", amount: 0.2 },
      { kind: "adjustment", amount: "-100" },
      { kind: "released", amount: "150.15" },
      { kind: "something else", amount: 999 },
    ]);
    expect(t).toEqual({ earned: 300.3, adjustments: -100, released: 150.15, pending: 50.15 });
    expect(addTotals(t, ZERO)).toEqual(t);
    expect(addTotals(t, t).pending).toBe(100.3);
  });

  it("reads event keys and refuses unknown ones", () => {
    expect(parseEventKey("file_disbursed:L-1")).toEqual({ event: "file_disbursed", id: "L-1" });
    expect(parseEventKey("bonus:1")).toBeNull();
    expect(parseEventKey("dealer_onboarded:")).toBeNull();
    expect(parseEventKey(null)).toBeNull();
  });

  it("parses rupee amounts", () => {
    expect(parseAmount("₹1,500")).toBe(1500);
    expect(parseAmount("499.50")).toBe(499.5);
    expect(parseAmount("-200")).toBeNull();
    expect(parseAmount("-200", { signed: true })).toBe(-200);
    for (const bad of ["0", "", "abc", "1.234", "1000000", null]) expect(parseAmount(bad, { signed: true })).toBeNull();
  });

  it("never releases more than is pending", () => {
    expect(releaseProblem(500, 500)).toBeNull();
    expect(releaseProblem(500.01, 500)).toMatch(/Only ₹500 is pending/);
    expect(releaseProblem(100, 0)).toMatch(/pending/);
  });

  it("takes an optional coupon code or an http(s) link", () => {
    expect(voucherProblem("")).toBeNull();
    expect(voucherProblem(undefined)).toBeNull();
    expect(voucherProblem("AQ7X-RT6Y2B-K9PL")).toBeNull();
    expect(voucherProblem("https://www.amazon.in/gc/redeem?code=X")).toBeNull();
    expect(voucherProblem("javascript:alert(1)")).toMatch(/https:\/\//);
    expect(voucherProblem("x".repeat(501))).toMatch(/500/);
    expect(isVoucherLink("https://amazon.in/x")).toBe(true);
    expect(isVoucherLink("AQ7X-RT6Y2B-K9PL")).toBe(false);
    expect(isVoucherLink("javascript:alert(1)")).toBe(false);
  });

  it("hides the code from a Trontek sales manager only", () => {
    expect(voucherForViewer("AQ7X", "trontek_manager")).toEqual({ voucher: null, voucherHidden: true });
    expect(voucherForViewer("AQ7X", "trontek_management")).toEqual({ voucher: "AQ7X", voucherHidden: false });
    expect(voucherForViewer("AQ7X", "sales_head")).toEqual({ voucher: "AQ7X", voucherHidden: false });
    expect(voucherForViewer(null, "trontek_manager")).toEqual({ voucher: null, voucherHidden: false });
    expect(INCENTIVE_RELEASE_ROLES).toContain("trontek_management");
    expect(INCENTIVE_RELEASE_ROLES).not.toContain("trontek_manager");
  });

  it("formats rupees the Indian way", () => {
    expect(inr(150000)).toBe("₹1,50,000");
    expect(inr(99.5)).toBe("₹99.50");
  });
});

import { endProblem, slabProblem, countLabel } from "../incentiveRules";

describe("Trontek incentive slabs", () => {
  const base = { event: "dealer_onboarded" as const, minCount: 1, maxCount: 2, amount: 300, from: "2026-12-01", to: null };
  const existing = [{ event: "dealer_onboarded", minCount: 1, maxCount: 2, from: "2026-12-01", to: "2026-12-31" }];

  it("checks the fields", () => {
    expect(slabProblem(base, [])).toBeNull();
    expect(slabProblem({ ...base, minCount: 0 }, [])).toMatch(/1 or more/);
    expect(slabProblem({ ...base, maxCount: 0 }, [])).toMatch(/at least/);
    expect(slabProblem({ ...base, amount: 0 }, [])).toMatch(/amount/);
    expect(slabProblem({ ...base, from: "2026-13-01" }, [])).toMatch(/starts/);
    expect(slabProblem({ ...base, to: "2026-11-30" }, [])).toMatch(/on or after/);
  });

  it("refuses overlapping counts on overlapping days for the same event", () => {
    expect(slabProblem(base, existing)).toMatch(/overlaps/);
    expect(slabProblem({ ...base, minCount: 2, maxCount: null }, existing)).toMatch(/overlaps/);
    expect(slabProblem({ ...base, minCount: 3, maxCount: null }, existing)).toBeNull(); // next tier
    expect(slabProblem({ ...base, from: "2027-01-01" }, existing)).toBeNull(); // after it ends
    expect(slabProblem({ ...base, event: "file_disbursed" }, existing)).toBeNull(); // another event
  });

  it("ends a slab only inside its days", () => {
    expect(endProblem({ from: "2026-12-01", to: null }, "2026-12-31")).toBeNull();
    expect(endProblem({ from: "2026-12-01", to: null }, "2026-11-30")).toMatch(/before/);
    expect(endProblem({ from: "2026-12-01", to: "2026-12-10" }, "2026-12-20")).toMatch(/already ends/);
  });

  it("labels counts", () => {
    expect([countLabel(1, null), countLabel(3, null), countLabel(1, 2), countLabel(4, 4)]).toEqual(["every one", "no. 3 onward", "no. 1–2", "no. 4"]);
  });
});
