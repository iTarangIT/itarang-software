import { describe, expect, it } from "vitest";
import { isMonth, monthLabel, monthOf, previousMonth, splitGst, statementLines, statementTotals } from "../statement-rules";

const rows = [
  { id: "1", kind: "topup", charge_type: null, amount: "1000", description: "Recharge", plan_id: null, created_at: new Date("2026-11-02T05:00:00Z") },
  { id: "2", kind: "charge", charge_type: "processing", amount: "-40", description: "Processing · OF-1", plan_id: "p1", created_at: new Date("2026-11-03T05:00:00Z") },
  { id: "3", kind: "charge", charge_type: "disbursal", amount: "-60", description: "Disbursal · OF-1", plan_id: "p1", created_at: new Date("2026-11-04T05:00:00Z") },
  { id: "4", kind: "charge", charge_type: "processing", amount: "-40", description: "Processing · OF-2", plan_id: "p2", created_at: new Date("2026-11-05T05:00:00Z") },
  { id: "5", kind: "refund", charge_type: "disbursal", amount: "60", description: "Refund · OF-1", plan_id: "p1", created_at: new Date("2026-11-06T05:00:00Z") },
  { id: "6", kind: "manual_credit", charge_type: null, amount: "500", description: "Credit by iTarang", plan_id: null, created_at: new Date("2026-11-07T05:00:00Z") },
];

describe("statementLines + statementTotals — Phase 3 GST statement", () => {
  const lines = statementLines(rows);
  it("keeps every ledger line with a date and signed amount", () => {
    expect(lines).toHaveLength(6);
    expect(lines[0].date).toBe("2026-11-02");
    expect(lines[1].amount).toBe(-40);
  });
  it("totals: charges 140, refunds 60, total 80 with GST 18% inside = 67.80 + 12.20, recharges 1000 (manual credit not a recharge)", () => {
    const t = statementTotals(lines, 18);
    expect(t.charges).toBe(140);
    expect(t.refunds).toBe(60);
    expect(t.taxable).toBe(67.8);
    expect(t.gst_pct).toBe(18);
    expect(t.gst_amount).toBe(12.2);
    expect(t.total).toBe(80);
    expect(t.recharges).toBe(1000);
    expect(t.credits).toBe(500);
    expect(t.files_charged).toBe(2);
    expect(t.by_type.processing).toEqual({ count: 2, amount: 80 });
    expect(t.by_type.disbursal).toEqual({ count: 1, amount: 60 });
  });
  it("the GST split always adds up to the amount paid", () => {
    expect(splitGst(180, 18)).toEqual({ taxable: 152.54, gst: 27.46 });
    expect(splitGst(180, 0)).toEqual({ taxable: 180, gst: 0 });
    for (const a of [1, 20, 40, 60, 99.99, 1000, 2000.5]) {
      const s = splitGst(a, 18);
      expect(Math.round((s.taxable + s.gst) * 100)).toBe(Math.round(a * 100));
    }
  });
  it("empty month", () => {
    const t = statementTotals([], 18);
    expect(t.total).toBe(0);
    expect(t.files_charged).toBe(0);
  });
});

describe("month helpers", () => {
  it("monthOf / previousMonth / label / isMonth", () => {
    expect(monthOf(new Date("2026-12-08T00:00:00Z"))).toBe("2026-12");
    expect(previousMonth("2026-01")).toBe("2025-12");
    expect(previousMonth("2026-12")).toBe("2026-11");
    expect(monthLabel("2026-11")).toMatch(/Nov(ember)? 2026/);
    expect(isMonth("2026-11")).toBe(true);
    expect(isMonth("2026-13")).toBe(false);
    expect(isMonth("abc")).toBe(false);
  });
});
