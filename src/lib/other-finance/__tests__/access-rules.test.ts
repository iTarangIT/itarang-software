import { describe, expect, it } from "vitest";
import { ACCESS_WARN_DAYS, accessState, renewedUntil } from "../access-rules";

const d = (s: string) => new Date(s + "T00:00:00Z");

describe("accessState — doc §11 access period", () => {
  it("not started before dispatch", () => {
    const a = accessState({ status: "approved", access_until: null }, d("2026-12-08"));
    expect(a.state).toBe("not_started");
    expect(a.read_only).toBe(false);
    expect(a.renewable).toBe(false);
  });
  it("active with months to go", () => {
    const a = accessState({ status: "active", access_until: d("2027-12-07") }, d("2026-12-08"));
    expect(a.state).toBe("active");
    expect(a.read_only).toBe(false);
    expect(a.renewable).toBe(false);
    expect(a.days_left).toBe(364);
  });
  it("ending soon inside the 30-day window → renewable, not read-only", () => {
    const a = accessState({ status: "active", access_until: d("2027-01-01") }, d("2026-12-08"));
    expect(a.state).toBe("ending_soon");
    expect(a.days_left).toBe(24);
    expect(a.read_only).toBe(false);
    expect(a.renewable).toBe(true);
    expect(a.label).toMatch(/24 days/);
  });
  it("ended → read-only and renewable", () => {
    const a = accessState({ status: "active", access_until: d("2026-12-01") }, d("2026-12-08"));
    expect(a.state).toBe("ended");
    expect(a.read_only).toBe(true);
    expect(a.renewable).toBe(true);
  });
  it("warn window constant is 30 days", () => expect(ACCESS_WARN_DAYS).toBe(30));
});

describe("renewedUntil", () => {
  it("extends from the old end when still inside the period", () => {
    expect(renewedUntil(d("2027-01-01"), 12, d("2026-12-08")).toISOString().slice(0, 10)).toBe("2028-01-01");
  });
  it("extends from today when the period already ended", () => {
    expect(renewedUntil(d("2026-06-01"), 12, d("2026-12-08")).toISOString().slice(0, 10)).toBe("2027-12-08");
  });
});
