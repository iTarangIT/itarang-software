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
    expect(csv).toContain("Ravi,Team total,0,0,0,0");
    expect(csv.trimEnd().split("\r\n").at(-1)).toBe("All,Total,0,0,0,0");
  });
});
