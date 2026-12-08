/**
 * Other Finance — battery read-model rules (doc §6.2). PURE — no I/O.
 *
 * Freshness follows the NBFC Battery Monitoring rule set (src/lib/iot/freshness.ts,
 * re-exported). The dealer sees: health band, alerts derived from the latest
 * snapshot, and one risk word per battery (Critical · Warning · Info · OK) that
 * combines the EMI position with the device state.
 */
import { classifyFreshness, type FreshnessLabel } from "@/lib/iot/freshness";

export { classifyFreshness, type FreshnessLabel };

export type HealthBand = "good" | "watch" | "poor" | "unknown";
export type RiskLevel = "critical" | "warning" | "info" | "ok";
export type BatteryAlertKind =
  | "offline_48h"
  | "out_of_city"
  | "deep_discharge"
  | "over_temp"
  | "health_85"
  | "health_70"
  | "bms_fault";

export interface BatteryAlert {
  kind: BatteryAlertKind;
  severity: "critical" | "warning" | "info";
  label: string;
}

export interface SnapshotLike {
  last_seen: Date | string | null;
  soc_pct: number | null;
  soh_pct: number | null;
  temp_c: number | null;
  bms_status?: string | null;
  /** Set when the position is outside the lead's city (geo-shift / out-of-city rule). */
  out_of_city?: boolean | null;
}

export const ALERT_LABEL: Record<BatteryAlertKind, string> = {
  offline_48h: "Offline > 48 h",
  out_of_city: "Outside the customer's city",
  deep_discharge: "Deep discharge",
  over_temp: "Over-temperature",
  health_85: "Health below 85 %",
  health_70: "Health below 70 %",
  bms_fault: "BMS fault",
};

export const HEALTH_BAND_LABEL: Record<HealthBand, string> = { good: "Good", watch: "Watch", poor: "Poor", unknown: "No data" };

export function healthBand(soh: number | null | undefined): HealthBand {
  if (soh == null || !Number.isFinite(soh)) return "unknown";
  if (soh >= 85) return "good";
  if (soh >= 70) return "watch";
  return "poor";
}

/** Thresholds (doc §6.2 "Alerts"): offline > 48 h, deep discharge < 15 %, over-temp > 55 °C, health < 85 / 70. */
export function deriveAlerts(s: SnapshotLike, now: Date = new Date(), opts: { deepDischargePct?: number; overTempC?: number } = {}): BatteryAlert[] {
  const out: BatteryAlert[] = [];
  const deep = opts.deepDischargePct ?? 15;
  const hot = opts.overTempC ?? 55;
  if (s.last_seen) {
    const age = now.getTime() - new Date(s.last_seen).getTime();
    if (Number.isFinite(age) && age > 48 * 3_600_000) out.push({ kind: "offline_48h", severity: "critical", label: ALERT_LABEL.offline_48h });
  }
  if (s.out_of_city) out.push({ kind: "out_of_city", severity: "critical", label: ALERT_LABEL.out_of_city });
  if (s.bms_status && /fault|error|fail/i.test(s.bms_status)) out.push({ kind: "bms_fault", severity: "critical", label: ALERT_LABEL.bms_fault });
  if (s.temp_c != null && s.temp_c > hot) out.push({ kind: "over_temp", severity: "critical", label: ALERT_LABEL.over_temp });
  if (s.soc_pct != null && s.soc_pct < deep) out.push({ kind: "deep_discharge", severity: "warning", label: ALERT_LABEL.deep_discharge });
  const band = healthBand(s.soh_pct);
  if (band === "poor") out.push({ kind: "health_70", severity: "warning", label: ALERT_LABEL.health_70 });
  else if (band === "watch") out.push({ kind: "health_85", severity: "info", label: ALERT_LABEL.health_85 });
  return out;
}

/**
 * One risk word per row (doc §6.2 tiles: Critical "offline + overdue", Warning
 * "idle · health watch", Info "charging habits", Geo "outside city").
 */
export function riskOf(input: { alerts: BatteryAlert[]; freshness: FreshnessLabel; overdue_days: number; immobilised?: boolean }): RiskLevel {
  const critical = input.alerts.some((a) => a.severity === "critical");
  if ((critical && input.overdue_days > 0) || input.alerts.some((a) => a.kind === "out_of_city" || a.kind === "bms_fault")) return "critical";
  if (critical || input.overdue_days > 0 || input.immobilised) return "warning";
  if (input.alerts.length || input.freshness === "idle" || input.freshness === "stale") return "info";
  return "ok";
}

export const RISK_LABEL: Record<RiskLevel, string> = { critical: "Critical", warning: "Warning", info: "Info", ok: "OK" };
export const FRESHNESS_LABEL: Record<FreshnessLabel, string> = { fresh: "Fresh", idle: "Idle", stale: "Stale", offline: "Offline", never: "Never reported" };

/** "Offline 3 d" / "Fresh" — the short cell text. */
export function freshnessCell(lastSeen: Date | string | null, now: Date = new Date()): string {
  const f = classifyFreshness(lastSeen, now);
  if (f.freshness === "offline" && lastSeen) {
    const days = Math.floor((now.getTime() - new Date(lastSeen).getTime()) / 86_400_000);
    return `Offline ${days} d`;
  }
  if (f.freshness === "fresh") return "Fresh";
  if (f.freshness === "never") return "Never reported";
  return `${FRESHNESS_LABEL[f.freshness]} · ${f.badge}`;
}
