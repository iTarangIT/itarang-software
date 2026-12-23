import { describe, expect, it } from "vitest";

import { performanceCsv, rollUp } from "../performanceRollup";

const execs = [
  { id: "e1", name: "Asha", managerId: "m1", managerName: "Ravi" },
  { id: "e2", name: "Bala", managerId: "m1", managerName: "Ravi" },
  { id: "e3", name: "Chitra", managerId: "m2", managerName: "Anil" },
  { id: "e4", name: "Dev", managerId: null, managerName: null },
];

describe("rollUp", () => {
  const r = rollUp(execs, {
    dealersSentIn: new Map([["e1", 2], ["e3", 1], ["other-team", 9]]),
    kycFilesSent: new Map([["e2", 4], ["e4", 1]]),
  });

  it("gives every executive a row, zeros included", () => {
    expect(r.groups.flatMap((g) => g.executives.map((e) => e.id)).sort()).toEqual(["e1", "e2", "e3", "e4"]);
    expect(r.groups.find((g) => g.managerId === "m2")!.executives[0].kycFilesSent).toBe(0);
  });

  it("ignores counts for executives outside the scope", () => {
    expect(r.total.dealersSentIn).toBe(3);
  });

  it("manager totals are the sum of their executives; the total is the sum of managers", () => {
    for (const g of r.groups) {
      expect(g.total.kycFilesSent).toBe(g.executives.reduce((s, e) => s + e.kycFilesSent, 0));
    }
    expect(r.total.kycFilesSent).toBe(r.groups.reduce((s, g) => s + g.total.kycFilesSent, 0));
    expect(r.total.kycFilesSent).toBe(5);
  });

  it("puts executives without a manager last", () => {
    expect(r.groups.map((g) => g.managerName)).toEqual(["Anil", "Ravi", "No manager"]);
  });
});

describe("performanceCsv", () => {
  it("has a BOM, CRLF lines, team totals and a formula-safe name", () => {
    const csv = performanceCsv(rollUp([{ id: "e1", name: "=cmd", managerId: "m1", managerName: "Ravi" }], {}));
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("\r\n");
    expect(csv).toContain("'=cmd");
    expect(csv).toContain("Ravi,Team total,0,0,0,0,0.00,0.00,0.00");
    expect(csv.trimEnd().split("\r\n").at(-1)).toBe("All,Total,0,0,0,0,0.00,0.00,0.00");
  });

  it("adds incentive columns in rupees, or says slabs are pending", () => {
    const r = rollUp(execs, {
      incentiveEarned: new Map([["e1", 30050], ["e2", 10000]]),
      incentivePending: new Map([["e1", 30050], ["e2", -500]]),
    });
    expect(r.groups.find((g) => g.managerId === "m1")!.total.incentiveEarned).toBe(40050);
    const csv = performanceCsv({ ...r, slabsReady: true });
    expect(performanceCsv(r, [])).not.toContain("Incentive");
    expect(csv.split("\r\n")[0]).toContain("Incentive earned (Rs),Incentive released (Rs),Incentive pending (today) (Rs)");
    expect(csv).toContain("Ravi,Asha,0,0,0,0,300.50,0.00,300.50");
    expect(csv).toContain("Ravi,Team total,0,0,0,0,400.50,0.00,295.50");
    expect(performanceCsv({ ...r, slabsReady: false })).toContain("Ravi,Asha,0,0,0,0,Slabs pending,Slabs pending,Slabs pending");
  });

  it("formats paise as rupees", async () => {
    const { rupees } = await import("../performanceRollup");
    expect([rupees(15000000), rupees(9950), rupees(0)]).toEqual(["₹1,50,000", "₹99.50", "₹0"]);
  });
});
