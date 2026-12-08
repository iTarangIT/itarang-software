import { describe, expect, it } from "vitest";
import { afterApproval, dealerMayCancel, eligibility, expiresAt, expiryLabel, isExpired, restoredNotice, switchOffNotice, switchOnNotice } from "../device-rules";

const base = { status: "active", has_device: true, overdue_days: 20, overdue_threshold: 15, access_read_only: false, open_request: false, immobilised: false };

describe("eligibility — doc §6.1 / §7.6", () => {
  it("off allowed when active, device linked, overdue ≥ N, no open request, not already off", () => {
    expect(eligibility("off", base)).toEqual({ allowed: true, reasons: [] });
  });
  it("off blocked below the overdue threshold", () => {
    const e = eligibility("off", { ...base, overdue_days: 3 });
    expect(e.allowed).toBe(false);
    expect(e.reasons.join(" ")).toMatch(/15 days/);
  });
  it("off blocked without a device, after access ended, with an open request, or when already off", () => {
    expect(eligibility("off", { ...base, has_device: false }).allowed).toBe(false);
    expect(eligibility("off", { ...base, access_read_only: true }).allowed).toBe(false);
    expect(eligibility("off", { ...base, open_request: true }).allowed).toBe(false);
    expect(eligibility("off", { ...base, immobilised: true }).allowed).toBe(false);
  });
  it("on allowed only when switched off and nothing open; no overdue rule", () => {
    expect(eligibility("on", { ...base, immobilised: true, overdue_days: 0 }).allowed).toBe(true);
    expect(eligibility("on", { ...base, immobilised: false }).allowed).toBe(false);
    expect(eligibility("on", { ...base, immobilised: true, open_request: true }).allowed).toBe(false);
  });
  it("closed file can still switch on (after full payment) but not off", () => {
    expect(eligibility("on", { ...base, status: "closed", immobilised: true, overdue_days: 0 }).allowed).toBe(true);
    expect(eligibility("off", { ...base, status: "closed" }).allowed).toBe(false);
  });
});

describe("expiry", () => {
  const raised = new Date("2026-12-08T10:00:00Z");
  it("24 h by default, configurable", () => {
    expect(expiresAt(raised).toISOString()).toBe("2026-12-09T10:00:00.000Z");
    expect(expiresAt(raised, 48).toISOString()).toBe("2026-12-10T10:00:00.000Z");
  });
  it("isExpired only for raised requests past the time", () => {
    const exp = expiresAt(raised);
    expect(isExpired({ status: "raised", expires_at: exp }, new Date("2026-12-09T11:00:00Z"))).toBe(true);
    expect(isExpired({ status: "raised", expires_at: exp }, new Date("2026-12-09T09:00:00Z"))).toBe(false);
    expect(isExpired({ status: "approved", expires_at: exp }, new Date("2026-12-10T00:00:00Z"))).toBe(false);
  });
  it("label counts down", () => {
    expect(expiryLabel(expiresAt(raised), new Date("2026-12-08T20:00:00Z"))).toMatch(/14 h/);
    expect(expiryLabel(expiresAt(raised), new Date("2026-12-10T00:00:00Z"))).toMatch(/expired/i);
  });
});

describe("notices — doc §7.6 wording", () => {
  it("switch-off notice names the dealer, amount, due date and helpline", () => {
    const t = switchOffNotice({ dealer_name: "Ayansh Motors", dealer_phone: "9999999999", battery_serial: "BAT-1", amount_due: 8251, due_date: "2026-12-05", helpline: "8796278200" });
    expect(t).toMatch(/Ayansh Motors/);
    expect(t).toMatch(/8,251/);
    expect(t).toMatch(/8796278200/);
    expect(t).toMatch(/switch off/i);
    expect(t).toMatch(/05 Dec/);
  });
  it("switch-on + restored notices", () => {
    expect(switchOnNotice({ dealer_name: "Ayansh Motors", battery_serial: "BAT-1", helpline: "1" })).toMatch(/back on/i);
    expect(restoredNotice({ battery_serial: "BAT-1", helpline: "1" })).toMatch(/back on/i);
  });
});

describe("state helpers", () => {
  it("dealer may cancel only while raised", () => {
    expect(dealerMayCancel("raised")).toBe(true);
    expect(dealerMayCancel("approved")).toBe(false);
    expect(dealerMayCancel("acked")).toBe(false);
  });
  it("afterApproval picks the right status", () => {
    expect(afterApproval({ noticeSent: true, commandAccepted: true, acked: true })).toBe("acked");
    expect(afterApproval({ noticeSent: true, commandAccepted: true, acked: false })).toBe("command_sent");
    expect(afterApproval({ noticeSent: true, commandAccepted: false, acked: false })).toBe("failed");
    expect(afterApproval({ noticeSent: false, commandAccepted: false, acked: false })).toBe("approved");
  });
});
