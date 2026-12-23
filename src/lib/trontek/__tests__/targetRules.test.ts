import { describe, expect, it } from "vitest";

import { trontekMayCallApi, trontekMayOpenPage } from "../accessRules";
import { allCovered, mayRunTargetAction, targetSeat, trontekTargetCan } from "../targetRules";

describe("who does what on Trontek targets", () => {
  it("management sets and sends; it never sends straight to the executive", () => {
    const seat = targetSeat("trontek_management")!;
    for (const a of ["add_person", "add_metric", "update", "post", "remove"]) expect(mayRunTargetAction(seat, a)).toBe(true);
    for (const a of ["revise", "send_to_member", "approve_push"]) expect(mayRunTargetAction(seat, a)).toBe(false);
  });
  it("the manager changes and sends; never creates or removes", () => {
    const seat = targetSeat("trontek_manager")!;
    for (const a of ["revise", "send_to_member"]) expect(mayRunTargetAction(seat, a)).toBe(true);
    for (const a of ["add_person", "add_metric", "update", "post", "submit", "send_for_review", "remove"]) {
      expect(mayRunTargetAction(seat, a)).toBe(false);
    }
  });
  it("iTarang only views", () => {
    for (const r of ["ceo", "SALES_HEAD", "admin"]) {
      const seat = targetSeat(r)!;
      expect(seat).toBe("viewer");
      expect(Object.values(trontekTargetCan(seat)).some(Boolean)).toBe(false);
      for (const a of ["add_person", "update", "revise", "post", "send_to_member", "remove", "set_actual"]) {
        expect(mayRunTargetAction(seat, a)).toBe(false);
      }
    }
  });
  it("gives nobody else a seat, the executive included", () => {
    for (const r of ["asm", "trontek_executive", "business_head", "dealer", "", null, undefined]) expect(targetSeat(r)).toBeNull();
  });
});

describe("allCovered", () => {
  const owners = new Map([["t1", "e1"], ["t2", "e2"]]);
  it("needs every target to belong to someone allowed", () => {
    expect(allCovered(owners, ["t1"], new Set(["e1"]))).toBe(true);
    expect(allCovered(owners, ["t1", "t2"], new Set(["e1"]))).toBe(false);
  });
  it("refuses a target that does not exist", () => {
    expect(allCovered(owners, ["t9"], new Set(["e1", "e2"]))).toBe(false);
  });
});

it("Trontek logins reach their targets and report, never iTarang's", () => {
  for (const p of ["/trontek/targets", "/trontek/targets/report"]) expect(trontekMayOpenPage(p)).toBe(true);
  for (const p of ["/api/trontek/targets", "/api/trontek/target-report"]) expect(trontekMayCallApi(p)).toBe(true);
  expect(trontekMayOpenPage("/admin/targets")).toBe(false);
  expect(trontekMayCallApi("/api/admin/targets")).toBe(false);
});
