import { describe, expect, it } from "vitest";
import { checkPassed, identityMissing, identityOf, planWaitsFor } from "../identity-rules";
import { whereNow } from "../tracking-rules";

const row = (type: string, status: string | null, admin_action: string | null = null) => ({ type, status, admin_action });
const both = { aadhaar: true, pan: true };
const onlyAadhaar = { aadhaar: true, pan: false };

describe("Aadhaar and PAN before the plan", () => {
  it("a check counts when it passed or a reviewer accepted it, never when rejected", () => {
    expect(checkPassed({ status: "success" })).toBe(true);
    expect(checkPassed({ status: "failed", admin_action: "accepted" })).toBe(true);
    expect(checkPassed({ status: "success", admin_action: "rejected" })).toBe(false);
    for (const status of ["failed", "initiating", "in_progress", "awaiting_action", null]) expect(checkPassed({ status })).toBe(false);
  });
  it("a missing check is not verified, and the newest row decides", () => {
    expect(identityOf([row("aadhaar", "success")])).toEqual(onlyAadhaar);
    expect(identityOf([row("pan", "failed"), row("pan", "success"), row("aadhaar", "success")])).toEqual(onlyAadhaar);
    expect(identityOf([])).toEqual({ aadhaar: false, pan: false });
  });
  it("names what is missing", () => {
    expect(identityMissing({ aadhaar: false, pan: false })).toBe("Aadhaar and PAN");
    expect(identityMissing(onlyAadhaar)).toBe("PAN");
    expect(identityMissing(both)).toBeNull();
  });
  it("holds a file with results, and one approved before its PAN", () => {
    expect(planWaitsFor({ status: "needs_decision" }, onlyAadhaar)).toBe("PAN");
    expect(planWaitsFor({ status: "approved" }, onlyAadhaar)).toBe("PAN");
    expect(planWaitsFor({ status: "approved" }, both)).toBeNull();
  });
  it("never holds a plan already entered, a dispatched battery or a running file", () => {
    expect(planWaitsFor({ status: "approved", plan_entered_at: new Date() }, onlyAadhaar)).toBeNull();
    expect(planWaitsFor({ status: "approved", battery_snapshot: { source: "lead_step5_dispatch" } }, onlyAadhaar)).toBeNull();
    for (const status of ["active", "closed", "rejected", "cancelled", "checks_pending"]) expect(planWaitsFor({ status }, onlyAadhaar)).toBeNull();
  });
  it("tracking says the customer is next", () => {
    const now = whereNow({ status: "approved", submitted: true, consentDone: true, aadhaarLinkLive: false, planEntered: false, otpVerified: false, requestedDoc: null, planWaitsFor: "PAN" });
    expect(now).toMatchObject({ waitingOn: "customer", text: expect.stringContaining("PAN") });
  });
});
