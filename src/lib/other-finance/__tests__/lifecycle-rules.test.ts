import { describe, expect, it } from "vitest";
import { hasFullAccess, previewPlan, refundDue } from "../plan-rules";

describe("refundDue — disbursal charge back inside the window", () => {
  const base = { status: "active", disbursal_charge_amount: "60", refund_ledger_id: null } as const;
  it("refunds inside 7 days", () => {
    expect(refundDue({ ...base, disbursed_at: new Date("2026-12-01T00:00:00Z") }, 7, new Date("2026-12-05T00:00:00Z"))).toBe(60);
  });
  it("nothing after the window, before dispatch, or twice", () => {
    expect(refundDue({ ...base, disbursed_at: new Date("2026-11-01T00:00:00Z") }, 7, new Date("2026-12-05T00:00:00Z"))).toBe(0);
    expect(refundDue({ ...base, status: "approved", disbursed_at: null }, 7)).toBe(0);
    expect(refundDue({ ...base, disbursed_at: new Date(), refund_ledger_id: "x" }, 7)).toBe(0);
  });
});

describe("hasFullAccess — 12 months per disbursed file", () => {
  it("open before access_until, read-only after", () => {
    expect(hasFullAccess({ status: "active", access_until: new Date("2027-12-05T00:00:00Z") }, new Date("2027-06-01T00:00:00Z"))).toBe(true);
    expect(hasFullAccess({ status: "active", access_until: new Date("2027-12-05T00:00:00Z") }, new Date("2028-01-01T00:00:00Z"))).toBe(false);
    expect(hasFullAccess({ status: "approved", access_until: null })).toBe(true);
  });
});

describe("previewPlan — the approval condition is a floor", () => {
  const input = { selling_price: 120_000, down_payment: 30_000, tenure_months: 12, interest_pct: 18, first_due_date: "2027-01-05" };
  it("doc §5 example: ₹1,20,000 − ₹30,000, 18 %, 12 → EMI 8,251", () => {
    const p = previewPlan(input, null);
    expect(p.violations).toEqual([]);
    expect(p.loan).toBe(90_000);
    expect(p.schedule.emi).toBe(8251);
  });
  it("min down 30 % passes at 25 % fails; max tenure; max loan", () => {
    expect(previewPlan(input, { text: "", min_down_pct: 25 }).violations).toEqual([]);
    expect(previewPlan(input, { text: "", min_down_pct: 30 }).violations).toHaveLength(1);
    expect(previewPlan(input, { text: "", max_tenure: 9 }).violations[0]).toMatch(/9 months or less/);
    expect(previewPlan(input, { text: "", max_loan: 80_000 }).violations[0]).toMatch(/80,000 or less/);
  });
  it("refuses a down payment at or above the price", () => {
    expect(previewPlan({ ...input, down_payment: 120_000 }, null).violations[0]).toMatch(/Down payment/);
  });
});
