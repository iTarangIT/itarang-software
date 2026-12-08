import { describe, expect, it } from "vitest";
import { deriveAlerts, freshnessCell, healthBand, riskOf } from "../battery-rules";

const now = new Date("2026-12-08T10:00:00Z");
const h = (hours: number) => new Date(now.getTime() - hours * 3_600_000);

describe("healthBand", () => {
  it("bands SoH good ≥ 85, watch ≥ 70, poor below", () => {
    expect(healthBand(92)).toBe("good");
    expect(healthBand(85)).toBe("good");
    expect(healthBand(80)).toBe("watch");
    expect(healthBand(60)).toBe("poor");
    expect(healthBand(null)).toBe("unknown");
  });
});

describe("deriveAlerts", () => {
  it("offline > 48 h", () => {
    const a = deriveAlerts({ last_seen: h(50), soc_pct: 60, soh_pct: 90, temp_c: 30, bms_status: null, out_of_city: false }, now);
    expect(a.map((x) => x.kind)).toEqual(["offline_48h"]);
    expect(a[0].severity).toBe("critical");
  });
  it("deep discharge, over-temp and health thresholds", () => {
    const a = deriveAlerts({ last_seen: h(1), soc_pct: 10, soh_pct: 65, temp_c: 60, bms_status: null, out_of_city: false }, now);
    const kinds = a.map((x) => x.kind);
    expect(kinds).toContain("deep_discharge");
    expect(kinds).toContain("over_temp");
    expect(kinds).toContain("health_70");
    expect(kinds).not.toContain("health_85");
  });
  it("out of city + bms fault", () => {
    const a = deriveAlerts({ last_seen: h(1), soc_pct: 60, soh_pct: 95, temp_c: 30, bms_status: "fault", out_of_city: true }, now);
    expect(a.map((x) => x.kind).sort()).toEqual(["bms_fault", "out_of_city"]);
  });
  it("nothing when healthy", () => {
    expect(deriveAlerts({ last_seen: h(1), soc_pct: 80, soh_pct: 95, temp_c: 30, bms_status: "ok", out_of_city: false }, now)).toEqual([]);
  });
});

describe("riskOf", () => {
  it("offline AND overdue → critical", () => {
    expect(riskOf({ alerts: [{ kind: "offline_48h", label: "", severity: "critical" }], freshness: "offline", overdue_days: 5 })).toBe("critical");
  });
  it("overdue alone past a week → warning; fresh and paid → ok", () => {
    expect(riskOf({ alerts: [], freshness: "fresh", overdue_days: 8 })).toBe("warning");
    expect(riskOf({ alerts: [], freshness: "fresh", overdue_days: 0 })).toBe("ok");
  });
  it("info alert only → info", () => {
    expect(riskOf({ alerts: [{ kind: "health_85", label: "", severity: "info" }], freshness: "fresh", overdue_days: 0 })).toBe("info");
  });
});

describe("freshnessCell", () => {
  it("humanises last seen", () => {
    expect(freshnessCell(h(0.1), now)).toMatch(/fresh/i);
    expect(freshnessCell(h(5), now)).toMatch(/idle/i);
    expect(freshnessCell(h(72), now)).toMatch(/offline 3 d/i);
    expect(freshnessCell(null, now)).toMatch(/never/i);
  });
});
