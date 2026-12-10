import { describe, expect, it } from "vitest";
import { buildDealerSchedule, customSchedule, spanMonths } from "../schedule";
import { previewPlan } from "../plan-rules";

const sum = (rows: Array<{ amount: number }>) => rows.reduce((a, r) => a + r.amount, 0);
const principal = (rows: Array<{ principal_part: number }>) => Math.round(rows.reduce((a, r) => a + r.principal_part, 0) * 100) / 100;

describe("buildDealerSchedule", () => {
  it("monthly reducing matches the classic EMI schedule", () => {
    const s = buildDealerSchedule({ loan: 90000, ratePct: 18, method: "reducing", frequency: "monthly", count: 12, firstDue: "2027-01-05" });
    expect(s.rows).toHaveLength(12);
    expect(principal(s.rows)).toBe(90000);
    expect(s.rows[1].due_date).toBe("2027-02-05");
  });

  it("weekly reducing: 7-day steps, principal adds up", () => {
    const s = buildDealerSchedule({ loan: 26000, ratePct: 24, method: "reducing", frequency: "weekly", count: 26, firstDue: "2027-01-01" });
    expect(s.rows[1].due_date).toBe("2027-01-08");
    expect(principal(s.rows)).toBe(26000);
    expect(s.total_interest).toBeGreaterThan(0);
  });

  it("flat: interest on the full loan for the term, equal instalments", () => {
    const s = buildDealerSchedule({ loan: 60000, ratePct: 12, method: "flat", frequency: "monthly", count: 12, firstDue: "2027-01-05" });
    expect(s.total_payable).toBe(67200);
    expect(s.total_interest).toBe(7200);
    expect(s.rows[0].amount).toBe(5600);
    expect(principal(s.rows)).toBe(60000);
  });

  it("no interest: the loan split evenly, last row absorbs rounding", () => {
    const s = buildDealerSchedule({ loan: 10000, ratePct: 18, method: "none", frequency: "fortnightly", count: 3, firstDue: "2027-01-01" });
    expect(sum(s.rows)).toBe(10000);
    expect(s.total_interest).toBe(0);
    expect(s.rows[2].due_date).toBe("2027-01-29");
  });

  it("allows 1 and 365 instalments, refuses 366 (daily plans, 10 Dec)", () => {
    expect(buildDealerSchedule({ loan: 5000, ratePct: 0, method: "none", frequency: "monthly", count: 1, firstDue: "2027-01-01" }).rows).toHaveLength(1);
    expect(buildDealerSchedule({ loan: 5000, ratePct: 10, method: "reducing", frequency: "daily", count: 365, firstDue: "2027-01-01" }).rows).toHaveLength(365);
    expect(() => buildDealerSchedule({ loan: 5000, ratePct: 10, method: "reducing", frequency: "daily", count: 366, firstDue: "2027-01-01" })).toThrow();
  });
});

describe("customSchedule", () => {
  it("keeps the dealer's dates and amounts; extra over the loan is interest", () => {
    const { schedule, problems } = customSchedule(10000, [
      { due_date: "2027-01-10", amount: 2000 },
      { due_date: "2027-03-01", amount: 5000 },
      { due_date: "2027-06-15", amount: 4000 },
    ], "2026-12-09");
    expect(problems).toEqual([]);
    expect(schedule!.rows.map((r) => r.amount)).toEqual([2000, 5000, 4000]);
    expect(schedule!.total_interest).toBe(1000);
    expect(principal(schedule!.rows)).toBe(10000);
    expect(schedule!.rows[2].balance_after).toBe(0);
  });

  it("rejects a total below the loan, past or out-of-order dates", () => {
    const { schedule, problems } = customSchedule(10000, [
      { due_date: "2026-12-01", amount: 3000 },
      { due_date: "2027-02-01", amount: 3000 },
      { due_date: "2027-01-01", amount: 3000 },
    ], "2026-12-09");
    expect(schedule).toBeNull();
    expect(problems.join(" | ")).toMatch(/in the past/);
    expect(problems.join(" | ")).toMatch(/must be after/);
    expect(problems.join(" | ")).toMatch(/at least the loan/);
  });
});

describe("previewPlan with the dealer's own plan", () => {
  it("measures iTarang's max-tenure condition on the real dates", () => {
    const weekly = previewPlan(
      { selling_price: 30000, down_payment: 4000, tenure_months: 52, interest_pct: 20, interest_method: "reducing", frequency: "weekly", first_due_date: "2027-01-01" },
      { max_tenure: 6 } as never,
      "2026-12-09",
    );
    expect(weekly.violations.join(" ")).toMatch(/within 6 months/);
    expect(spanMonths([{ due_date: "2027-01-01" }, { due_date: "2027-06-01" }])).toBe(6);
  });

  it("a custom schedule replaces the generated one", () => {
    const p = previewPlan(
      { selling_price: 12000, down_payment: 2000, tenure_months: 0, interest_pct: 0, custom_rows: [{ due_date: "2027-01-01", amount: 6000 }, { due_date: "2027-02-01", amount: 5000 }] },
      null,
      "2026-12-09",
    );
    expect(p.violations).toEqual([]);
    expect(p.schedule.rows).toHaveLength(2);
    expect(p.schedule.total_interest).toBe(1000);
  });
});
