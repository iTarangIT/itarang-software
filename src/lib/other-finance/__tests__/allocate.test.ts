import { describe, expect, it } from "vitest";
import { allocatePayment } from "../allocate";

const open = [
  { id: "e5", seq: 5, due_date: "2027-05-05", amount: 8251, amount_paid: 0 },
  { id: "e4", seq: 4, due_date: "2027-04-05", amount: 8251, amount_paid: 5000 },
];

describe("allocatePayment — oldest first", () => {
  it("doc §7.3: ₹8,251 settles EMI 4's ₹3,251 then ₹5,000 of EMI 5", () => {
    const p = allocatePayment(open, 8251);
    expect(p.allocations).toEqual([
      { installment_id: "e4", seq: 4, amount: 3251, after: "paid", remaining_after: 0 },
      { installment_id: "e5", seq: 5, amount: 5000, after: "partial", remaining_after: 3251 },
    ]);
    expect(p.leftover).toBe(0);
    expect(p.outstanding_after).toBe(3251);
    expect(p.summary).toContain("EMI 4 → Paid");
    expect(p.summary).toContain("EMI 5 → Partial ₹5,000");
  });
  it("reports money beyond everything due as leftover", () => {
    const p = allocatePayment(open, 20_000);
    expect(p.leftover).toBe(20_000 - 3251 - 8251);
    expect(p.outstanding_after).toBe(0);
  });
  it("nothing open → nothing allocated", () => {
    const p = allocatePayment([], 100);
    expect(p.allocations).toEqual([]);
    expect(p.leftover).toBe(100);
  });
});
