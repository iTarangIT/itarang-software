import { describe, expect, it } from "vitest";

import { addTotals, inr, parseAmount, parseEventKey, referenceProblem, releaseProblem, totalsOf, ZERO } from "../incentiveRules";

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

  it("keeps voucher codes out of the reference", () => {
    expect(referenceProblem("Order 402-1234567")).toBeNull();
    expect(referenceProblem("…4821")).toBeNull();
    expect(referenceProblem("AQ7X-RT6Y2B-K9PL")).toMatch(/voucher code itself/);
    expect(referenceProblem("AQ7XRT6Y2BK9PL")).toMatch(/voucher code itself/);
    expect(referenceProblem("ab")).toMatch(/reference/);
  });

  it("formats rupees the Indian way", () => {
    expect(inr(150000)).toBe("₹1,50,000");
    expect(inr(99.5)).toBe("₹99.50");
  });
});
