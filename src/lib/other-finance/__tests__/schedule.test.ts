import { describe, expect, it } from "vitest";
import { accessUntil, addMonths, ageInstallment, buildSchedule, solveRatePct } from "../schedule";

describe("buildSchedule — doc §5 worked example", () => {
  it("₹90,000 / 18 % / 12 → EMI 8,251, last 8,254 (rounding), principal adds up", () => {
    const s = buildSchedule({ loan: 90_000, ratePct: 18, months: 12, firstDue: "2027-01-05" });
    expect(s.emi).toBe(8251);
    expect(s.rows).toHaveLength(12);
    expect(s.rows[0].amount).toBe(8251);
    expect(s.rows[0].interest_part).toBe(1350);
    expect(s.rows[0].principal_part).toBe(6901);
    expect(s.rows[0].balance_after).toBe(83099);
    expect(s.rows[11].amount).toBe(8254);
    expect(s.rows[11].balance_after).toBe(0);
    const principal = s.rows.reduce((a, r) => a + r.principal_part, 0);
    expect(Math.round(principal)).toBe(90_000);
    expect(s.total_payable).toBe(99_015);
    expect(s.total_interest).toBe(9_015);
    expect(s.rows[1].due_date).toBe("2027-02-05");
    expect(s.rows[11].due_date).toBe("2027-12-05");
  });

  it("0 % interest splits the principal evenly, rounding on the last row", () => {
    const s = buildSchedule({ loan: 100_000, ratePct: 0, months: 3, firstDue: "2027-01-31" });
    expect(s.emi).toBe(33_333);
    expect(s.rows.map((r) => r.amount)).toEqual([33_333, 33_333, 33_334]);
    expect(s.total_interest).toBe(0);
    // 31 Jan + 1 month clamps to 28 Feb, then 31 Mar
    expect(s.rows.map((r) => r.due_date)).toEqual(["2027-01-31", "2027-02-28", "2027-03-31"]);
  });

  it("refuses tenures outside 3–24 and a zero loan", () => {
    expect(() => buildSchedule({ loan: 1000, ratePct: 10, months: 2, firstDue: "2027-01-01" })).toThrow();
    expect(() => buildSchedule({ loan: 1000, ratePct: 10, months: 25, firstDue: "2027-01-01" })).toThrow();
    expect(() => buildSchedule({ loan: 0, ratePct: 10, months: 12, firstDue: "2027-01-01" })).toThrow();
  });
});

describe("addMonths / accessUntil", () => {
  it("keeps the day when it exists", () => expect(addMonths("2026-12-05", 1)).toBe("2027-01-05"));
  it("access = dispatch + 12 months", () => {
    expect(accessUntil(new Date("2026-12-05T10:00:00Z"), 12).toISOString().slice(0, 10)).toBe("2027-12-05");
  });
});

describe("ageInstallment", () => {
  const today = "2027-01-10";
  const base = { amount: 8251, amount_paid: 0, status: "scheduled" as const };
  it("scheduled → due soon → due today → overdue", () => {
    expect(ageInstallment({ ...base, due_date: "2027-02-05" }, today).status).toBe("scheduled");
    expect(ageInstallment({ ...base, due_date: "2027-01-12" }, today).status).toBe("due_soon");
    expect(ageInstallment({ ...base, due_date: "2027-01-10" }, today).status).toBe("due_today");
    const od = ageInstallment({ ...base, due_date: "2026-12-24" }, today);
    expect(od.status).toBe("overdue");
    expect(od.overdue_days).toBe(17);
    expect(od.switch_off_eligible).toBe(true); // ≥ N = 15
    expect(ageInstallment({ ...base, due_date: "2027-01-05" }, today).switch_off_eligible).toBe(false);
  });
  it("partial, paid, paid late, missed", () => {
    expect(ageInstallment({ ...base, amount_paid: 5000, status: "partial", due_date: "2027-01-05" }, today).status).toBe("partial");
    expect(ageInstallment({ ...base, amount_paid: 8251, status: "paid", paid_at: "2027-01-05", due_date: "2027-01-05" }, today).status).toBe("paid");
    expect(ageInstallment({ ...base, amount_paid: 8251, status: "paid", paid_at: "2027-01-09", due_date: "2027-01-05" }, today).status).toBe("paid_late");
    expect(ageInstallment({ ...base, due_date: "2026-12-05" }, today, 15, true).status).toBe("missed");
  });
});

describe("solveRatePct", () => {
  it("recovers the rate that produced an EMI", () => {
    const emi = buildSchedule({ loan: 51920, ratePct: 18, months: 12, firstDue: "2027-01-08" }).emi;
    const r = solveRatePct(51920, emi, 12)!;
    expect(Math.abs(r - 18)).toBeLessThan(0.2);
  });
  it("is 0 when the EMI only covers principal, null on bad input", () => {
    expect(solveRatePct(12000, 1000, 12)).toBe(0);
    expect(solveRatePct(0, 1000, 12)).toBeNull();
  });
});
