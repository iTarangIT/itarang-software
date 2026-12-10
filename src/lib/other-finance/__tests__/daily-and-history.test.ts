/** Kartik review (10 Dec): daily plans, per-transaction history, duplicates, weekly collections. */
import { describe, expect, it } from "vitest";
import { buildDealerSchedule, dueDateFor, INSTALMENTS_MAX } from "../schedule";
import { previewPlan } from "../plan-rules";
import { kindForOffset } from "../reminder-rules";
import { balancesAfter, duplicateIds, findDuplicate, paymentsByInstallment, type HistoryPayment } from "../payment-history";
import { daysIn, istDate, monthEnd, resolveRange, summarizeWindow, weekWindow } from "../collections-rules";

const principal = (rows: Array<{ principal_part: number }>) => Math.round(rows.reduce((a, r) => a + r.principal_part, 0) * 100) / 100;

describe("daily frequency", () => {
  it("steps one day at a time, across a month end", () => {
    expect(dueDateFor("2027-01-30", "daily", 0)).toBe("2027-01-30");
    expect(dueDateFor("2027-01-30", "daily", 2)).toBe("2027-02-01");
  });

  it("90 daily instalments, reducing balance, principal adds up", () => {
    const s = buildDealerSchedule({ loan: 45000, ratePct: 18, method: "reducing", frequency: "daily", count: 90, firstDue: "2027-01-01" });
    expect(s.rows).toHaveLength(90);
    expect(s.rows[89].due_date).toBe("2027-03-31");
    expect(principal(s.rows)).toBe(45000);
    expect(s.total_interest).toBeGreaterThan(0);
  });

  it("allows up to a year of daily instalments, not more", () => {
    expect(INSTALMENTS_MAX).toBe(365);
    const base = { selling_price: 60000, down_payment: 10000, interest_pct: 0, interest_method: "none" as const, frequency: "daily" as const, first_due_date: "2027-01-01" };
    expect(previewPlan({ ...base, tenure_months: 365 }, null, "2026-12-10").violations).toEqual([]);
    expect(previewPlan({ ...base, tenure_months: 366 }, null, "2026-12-10").violations.length).toBeGreaterThan(0);
  });

  it("daily plans get only the due-today and 7-day overdue reminders", () => {
    expect(kindForOffset(-3, "daily")).toBeNull();
    expect(kindForOffset(0, "daily")).toBe("due_today");
    expect(kindForOffset(1, "daily")).toBeNull();
    expect(kindForOffset(7, "daily")).toBe("overdue_7");
    // monthly unchanged
    expect(kindForOffset(-3, "monthly")).toBe("due_3d");
    expect(kindForOffset(1)).toBe("overdue_1");
  });
});

const pay = (p: Partial<HistoryPayment> & { id: string; amount: number; paid_on: string }): HistoryPayment => ({
  kind: "emi", mode: "upi", reference: null, recorded_at: `${p.paid_on}T10:00:00Z`, reversed_at: null, allocations: [], ...p,
});

describe("payment history", () => {
  // EMI #1 of ₹5,000 paid as ₹2,000 + ₹3,000; the second payment also puts ₹1,000 into EMI #2.
  const payments = [
    pay({ id: "b", amount: 4000, paid_on: "2027-01-10", reference: "UTR2", allocations: [{ installment_id: "i1", seq: 1, amount: 3000, remaining_after: 0 }, { installment_id: "i2", seq: 2, amount: 1000, remaining_after: 4000 }] }),
    pay({ id: "a", amount: 2000, paid_on: "2027-01-05", mode: "cash", allocations: [{ installment_id: "i1", seq: 1, amount: 2000, remaining_after: 3000 }] }),
    pay({ id: "x", amount: 999, paid_on: "2027-01-06", reversed_at: "2027-01-07T00:00:00Z", allocations: [{ installment_id: "i1", seq: 1, amount: 999 }] }),
  ];

  it("lists each part of a split instalment, oldest first, without reversed ones", () => {
    const m = paymentsByInstallment(payments);
    expect(m.get("i1")!.map((t) => [t.payment_id, t.amount, t.remaining_after])).toEqual([["a", 2000, 3000], ["b", 3000, 0]]);
    expect(m.get("i2")!.map((t) => t.amount)).toEqual([1000]);
  });

  it("works out the balance after every payment", () => {
    const b = balancesAfter(payments, 10000);
    expect(b.get("a")).toBe(8000);
    expect(b.get("b")).toBe(4000);
    expect(b.has("x")).toBe(false);
  });

  it("the down payment does not reduce the EMI balance", () => {
    const b = balancesAfter([pay({ id: "d", kind: "down_payment", amount: 30000, paid_on: "2027-01-01" }), pay({ id: "e", amount: 500, paid_on: "2027-01-02" })], 1000);
    expect(b.has("d")).toBe(false);
    expect(b.get("e")).toBe(500);
  });

  it("flags the same reference, or the same amount on the same day", () => {
    expect(findDuplicate(payments, { amount: 1, paid_on: "2027-02-01", reference: " utr2 " })?.id).toBe("b");
    expect(findDuplicate(payments, { amount: 2000, paid_on: "2027-01-05" })?.id).toBe("a");
    expect(findDuplicate(payments, { amount: 2000, paid_on: "2027-01-06" })).toBeNull();
    // a reversed payment is not a duplicate
    expect(findDuplicate(payments, { amount: 999, paid_on: "2027-01-06" })).toBeNull();
  });

  it("marks only the later of two look-alike payments", () => {
    const ids = duplicateIds([pay({ id: "p1", amount: 500, paid_on: "2027-01-05" }), pay({ id: "p2", amount: 500, paid_on: "2027-01-05", recorded_at: "2027-01-05T12:00:00Z" })]);
    expect([...ids]).toEqual(["p2"]);
  });
});

describe("collections windows", () => {
  it("IST date rolls over at 18:30 UTC", () => {
    expect(istDate(new Date("2026-12-10T18:29:00Z"))).toBe("2026-12-10");
    expect(istDate(new Date("2026-12-10T18:31:00Z"))).toBe("2026-12-11");
  });

  it("weeks run Monday to Sunday", () => {
    expect(weekWindow("2026-12-10")).toEqual({ from: "2026-12-07", to: "2026-12-13" }); // Thursday
    expect(weekWindow("2026-12-13")).toEqual({ from: "2026-12-07", to: "2026-12-13" }); // Sunday
    expect(weekWindow("2026-12-14")).toEqual({ from: "2026-12-14", to: "2026-12-20" }); // Monday
  });

  it("month end is the real last day", () => {
    expect(monthEnd("2027-02-10")).toBe("2027-02-28");
    expect(monthEnd("2028-02-10")).toBe("2028-02-29");
    expect(monthEnd("2026-11-03")).toBe("2026-11-30");
  });

  it("range from the query string, falling back to this week", () => {
    expect(resolveRange("2027-01-01", "2027-01-31", "2026-12-10")).toEqual({ from: "2027-01-01", to: "2027-01-31" });
    expect(resolveRange("bad", null, "2026-12-10")).toEqual({ from: "2026-12-07", to: "2026-12-13" });
    // to before from → the week of from
    expect(resolveRange("2027-01-31", "2027-01-01", "2026-12-10")).toEqual({ from: "2027-01-25", to: "2027-01-31" });
    expect(daysIn("2027-01-01", "2028-01-01")).toHaveLength(92);
  });

  it("due, collected and pending for the week", () => {
    const s = summarizeWindow(
      [
        { due_date: "2026-12-01", amount: 1000, remaining: 400 }, // before the week
        { due_date: "2026-12-08", amount: 1000, remaining: 0 },
        { due_date: "2026-12-10", amount: 1000, remaining: 700 },
        { due_date: "2026-12-20", amount: 1000, remaining: 1000 }, // after
      ],
      [
        { paid_on: "2026-12-08", amount: 1000 },
        { paid_on: "2026-12-10", amount: 300 },
        { paid_on: "2026-12-10", amount: 5000, reversed: true },
        { paid_on: "2026-12-09", amount: 20000, kind: "down_payment" },
      ],
      "2026-12-07",
      "2026-12-13",
    );
    expect([s.due, s.due_count, s.collected, s.pending, s.overdue_before]).toEqual([2000, 2, 1300, 700, 400]);
    expect(s.days).toHaveLength(7);
    expect(s.days.find((d) => d.date === "2026-12-10")).toEqual({ date: "2026-12-10", due: 1000, collected: 300, pending: 700 });
  });
});
