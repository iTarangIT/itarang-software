import { describe, expect, it } from "vitest";

import { trontekDealerViewOnly } from "../accessRules";
import { decideTrontekScope, scopeCoversExecutive } from "../scopeRules";

const manager = { id: "m1", kind: "manager", isActive: true };
const management = { id: "x1", kind: "management", isActive: true };

describe("decideTrontekScope", () => {
  it("gives a manager only their own executives", () => {
    const scope = decideTrontekScope({ role: "trontek_manager", member: manager, executiveIds: ["e1", "e2"] });
    expect(scope).toEqual({ kind: "team", managerId: "m1", executiveIds: ["e1", "e2"] });
    expect(scopeCoversExecutive(scope!, "e1")).toBe(true);
    expect(scopeCoversExecutive(scope!, "e9")).toBe(false);
    expect(scopeCoversExecutive(scope!, null)).toBe(false);
  });

  it("gives management and iTarang staff everything, including dealers with no executive", () => {
    const seen = [
      decideTrontekScope({ role: "trontek_management", member: management, executiveIds: [] }),
      ...["admin", "sales_head", "ceo"].map((role) => decideTrontekScope({ role, member: null, executiveIds: [] })),
    ];
    for (const scope of seen) {
      expect(scope).toEqual({ kind: "all" });
      expect(scopeCoversExecutive(scope!, null)).toBe(true);
    }
  });

  it("refuses a Trontek login with no member, an inactive one, or one of another kind", () => {
    for (const member of [null, { ...manager, isActive: false }, management, { ...manager, kind: "executive" }]) {
      expect(decideTrontekScope({ role: "trontek_manager", member, executiveIds: ["e1"] })).toBeNull();
    }
    expect(decideTrontekScope({ role: "trontek_management", member: manager, executiveIds: ["e1"] })).toBeNull();
  });

  it("refuses every other role", () => {
    for (const role of ["dealer", "partner", "sales_manager", "asm", "user", "", null]) {
      expect(decideTrontekScope({ role, member: management, executiveIds: [] })).toBeNull();
    }
  });
});

describe("trontekDealerViewOnly", () => {
  it("lets iTarang's Sales Head look at a Trontek dealer but not act on it", () => {
    for (const role of ["sales_head", "SALES_HEAD", "admin", "business_head", "", null]) {
      expect(trontekDealerViewOnly(role)).toBe(true);
    }
    for (const role of ["trontek_manager", "trontek_management", "ceo"]) {
      expect(trontekDealerViewOnly(role)).toBe(false);
    }
  });
});
