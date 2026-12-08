/**
 * Other Finance — what the dealer sees of the battery (doc §6.2), read-only.
 *
 * Sources, in order: the VPS telemetry (src/lib/db/iot-queries.ts — only when
 * IOT_DATABASE_URL is set and reachable), then the CRM copies (iot_devices,
 * telemetry_events, telemetry_daily_summary, telemetry_alerts). Freshness and
 * alert thresholds are the NBFC Battery Monitoring rules (battery-rules.ts).
 *
 * Visibility (ID 181): a battery whose device registry names ANOTHER dealer is
 * shown without its position; every location open is written to
 * telemetry_location_access_log (feed "of_battery").
 */
import { and, desc, eq, gte, inArray, isNull, or } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  deviceBatteryMap,
  iotDevices,
  leads,
  otherFinanceDeviceRequests,
  otherFinanceInstallments,
  otherFinancePlans,
  telemetryAlerts,
  telemetryDailySummary,
  telemetryEvents,
  telemetryLocationAccessLog,
} from "@/lib/db/schema";
import { classifyFreshness, deriveAlerts, freshnessCell, healthBand, riskOf, type BatteryAlert, type HealthBand, type RiskLevel } from "./battery-rules";
import { accessState, type AccessState } from "./access-rules";
import { OPEN_REQUEST_STATUSES } from "./device-rules";
import { ageRows, progressOf, type FileProgress } from "./payments";
import { effectivePrices } from "./settings";
import type { PlanRow } from "./files";
import { n } from "./wallet";

export interface DeviceLink {
  serial: string | null;
  device_id: string | null;
  imei: string | null;
  model: string | null;
  vehicle_number: string | null;
  has_device: boolean;
  /** The registry names this dealer (or no dealer) → position may be shown. */
  position_visible: boolean;
  registry_dealer: string | null;
}

export interface BatterySnapshot extends DeviceLink {
  source: "vps" | "crm" | "none";
  last_seen: Date | null;
  freshness: ReturnType<typeof classifyFreshness>;
  freshness_cell: string;
  soc_pct: number | null;
  soh_pct: number | null;
  soh_delta_30d: number | null;
  health_band: HealthBand;
  cycles: number | null;
  voltage_v: number | null;
  temp_c: number | null;
  bms_status: string | null;
  location: { lat: number; lng: number; at: Date | null } | null;
  today_km: number | null;
  /** Last 7 days, oldest first, ≤ 60 points. Empty when the position is hidden. */
  trail: Array<{ lat: number; lng: number; at: Date }>;
  alerts: BatteryAlert[];
  stored_alerts: Array<{ rule: string; severity: string; triggered_at: Date }>;
  immobiliser: { state: "on" | "off" | "unknown"; since: Date | null; source: string };
}

const safe = async <T>(fn: () => Promise<T>): Promise<T | null> => {
  if (!process.env.IOT_DATABASE_URL) return null;
  try {
    return await fn();
  } catch (err) {
    console.warn("[other-finance/battery] VPS query failed:", err instanceof Error ? err.message : err);
    return null;
  }
};

const num = (v: unknown): number | null => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

/** Device registry rows for a set of serials (CRM only, one round-trip each). */
export async function deviceLinks(plans: Array<Pick<PlanRow, "id" | "battery_serial" | "device_id" | "dealer_code">>): Promise<Map<string, DeviceLink>> {
  const serials = [...new Set(plans.map((p) => p.battery_serial).filter((s): s is string => !!s))];
  const deviceIds = [...new Set(plans.map((p) => p.device_id).filter((s): s is string => !!s))];
  const [iot, dbm] = await Promise.all([
    serials.length || deviceIds.length
      ? db
          .select({ device_id: iotDevices.device_id, serial_number: iotDevices.serial_number, imei_id: iotDevices.imei_id, dealer_id: iotDevices.dealer_id, model: iotDevices.model })
          .from(iotDevices)
          .where(
            serials.length && deviceIds.length
              ? or(inArray(iotDevices.serial_number, serials), inArray(iotDevices.device_id, deviceIds))
              : serials.length
                ? inArray(iotDevices.serial_number, serials)
                : inArray(iotDevices.device_id, deviceIds),
          )
      : Promise.resolve([]),
    serials.length
      ? db
          .select({ device_id: deviceBatteryMap.device_id, battery_serial: deviceBatteryMap.battery_serial, vehicle_number: deviceBatteryMap.vehicle_number, dealer_id: deviceBatteryMap.dealer_id, battery_model: deviceBatteryMap.battery_model, status: deviceBatteryMap.status })
          .from(deviceBatteryMap)
          .where(inArray(deviceBatteryMap.battery_serial, serials))
      : Promise.resolve([]),
  ]);
  const out = new Map<string, DeviceLink>();
  for (const p of plans) {
    const i = iot.find((r) => (p.battery_serial && r.serial_number === p.battery_serial) || (p.device_id && r.device_id === p.device_id)) ?? null;
    const m = dbm.find((r) => p.battery_serial && r.battery_serial === p.battery_serial && (r.status ?? "active") !== "inactive") ?? null;
    const registryDealer = m?.dealer_id ?? i?.dealer_id ?? null;
    out.set(p.id, {
      serial: p.battery_serial ?? null,
      device_id: p.device_id ?? i?.device_id ?? m?.device_id ?? null,
      imei: i?.imei_id ?? null,
      model: i?.model ?? m?.battery_model ?? null,
      vehicle_number: m?.vehicle_number ?? null,
      has_device: !!(p.device_id || i || m),
      position_visible: !registryDealer || registryDealer === p.dealer_code,
      registry_dealer: registryDealer,
    });
  }
  return out;
}

interface VpsBits {
  state: import("@/lib/db/iot-queries").VehicleStateRow | null;
  soh_delta: number | null;
  health: import("@/lib/db/iot-queries").BatteryHealthRow | null;
  immobiliser: import("@/lib/db/iot-queries").ImmobilizerStateRow | null;
  today_km: number | null;
  open_alerts: import("@/lib/db/iot-queries").OpenAlert[];
}

async function vpsBits(keys: string[], full: boolean): Promise<VpsBits | null> {
  if (!keys.length) return null;
  const q = await import("@/lib/db/iot-queries");
  const states = await safe(() => q.getVehicleStates(keys));
  if (states === null) return null;
  const state = states[0] ?? null;
  const key = state?.vehicleno ?? keys[0];
  const [delta, health, immob, km, alerts] = await Promise.all([
    safe(() => q.getSohDelta30d([key])),
    full ? safe(() => q.getBatteryHealth(key)) : Promise.resolve(null),
    safe(() => q.getImmobilizerState(key)),
    full ? safe(() => q.getDailyKm([key], 1)) : Promise.resolve(null),
    safe(() => q.getOpenAlerts([key])),
  ]);
  return {
    state,
    soh_delta: delta?.[0]?.delta ?? null,
    health: health ?? null,
    immobiliser: immob ?? null,
    today_km: km?.[0]?.km ?? null,
    open_alerts: alerts ?? [],
  };
}

/** Everything the Battery tab shows for one file. `logOpen` writes the ID 181 access-log row. */
export async function batterySnapshot(
  plan: PlanRow,
  opts: { full?: boolean; logOpen?: { userId: string | null; role: string } | null; now?: Date } = {},
): Promise<BatterySnapshot> {
  const now = opts.now ?? new Date();
  const full = opts.full ?? true;
  const link = (await deviceLinks([plan])).get(plan.id)!;
  const keys = [link.serial, link.vehicle_number, link.device_id].filter((k): k is string => !!k);
  const vps = link.has_device || link.serial ? await vpsBits(keys, full) : null;

  // CRM copies.
  const [crm] = link.serial
    ? await db.select().from(iotDevices).where(eq(iotDevices.serial_number, link.serial)).limit(1)
    : [];
  const [events, stored, summaries] = await Promise.all([
    full && link.serial && link.position_visible
      ? db
          .select({ lat: telemetryEvents.gps_lat, lng: telemetryEvents.gps_lng, at: telemetryEvents.device_time })
          .from(telemetryEvents)
          .where(and(eq(telemetryEvents.serial_number, link.serial), gte(telemetryEvents.device_time, new Date(now.getTime() - 7 * 86_400_000))))
          .orderBy(desc(telemetryEvents.device_time))
          .limit(400)
      : Promise.resolve([]),
    link.serial
      ? db
          .select({ rule: telemetryAlerts.rule, severity: telemetryAlerts.severity, triggered_at: telemetryAlerts.triggered_at })
          .from(telemetryAlerts)
          .where(and(eq(telemetryAlerts.serial_number, link.serial), isNull(telemetryAlerts.resolved_at)))
          .orderBy(desc(telemetryAlerts.triggered_at))
          .limit(20)
      : Promise.resolve([]),
    full && link.serial
      ? db
          .select({ summary_date: telemetryDailySummary.summary_date, total_km: telemetryDailySummary.total_km, max_soh: telemetryDailySummary.max_soh })
          .from(telemetryDailySummary)
          .where(eq(telemetryDailySummary.serial_number, link.serial))
          .orderBy(desc(telemetryDailySummary.summary_date))
          .limit(31)
      : Promise.resolve([]),
  ]);

  const st = vps?.state ?? null;
  const last_seen = st?.last_gps_at ?? crm?.last_seen ?? null;
  const soc_pct = st?.soc_pct ?? crm?.soc_percent ?? null;
  const soh_pct = st?.soh_pct ?? crm?.soh_percent ?? null;
  const temp_c = st?.pack_temp_c ?? num(crm?.temperature_c);
  const voltage_v = st?.pack_voltage ?? num(crm?.voltage_v);
  const cycles = vps?.health?.cycles_since_install ?? crm?.charge_cycles ?? null;
  let soh_delta_30d = vps?.soh_delta ?? null;
  if (soh_delta_30d == null && summaries.length > 1 && soh_pct != null) {
    const old = num(summaries[summaries.length - 1].max_soh);
    if (old != null) soh_delta_30d = Math.round((soh_pct - old) * 10) / 10;
  }
  const today = now.toISOString().slice(0, 10);
  const today_km = vps?.today_km ?? num(summaries.find((s) => String(s.summary_date) === today)?.total_km) ?? null;

  const outOfCity = stored.some((a) => /geo/i.test(a.rule)) || (vps?.open_alerts ?? []).some((a) => /geo|fence|city/i.test(a.alert_type));
  const alerts = deriveAlerts({ last_seen, soc_pct, soh_pct, temp_c, bms_status: crm?.bms_status ?? null, out_of_city: outOfCity }, now);

  let location: BatterySnapshot["location"] = null;
  const trail: BatterySnapshot["trail"] = [];
  if (link.position_visible) {
    if (st?.lat != null && st?.lon != null) location = { lat: st.lat, lng: st.lon, at: st.last_gps_at };
    else if (crm?.gps_lat != null && crm?.gps_lng != null) location = { lat: Number(crm.gps_lat), lng: Number(crm.gps_lng), at: crm.gps_updated_at };
    const pts = events.filter((e) => e.lat != null && e.lng != null).reverse();
    const step = Math.max(1, Math.ceil(pts.length / 60));
    for (let i = 0; i < pts.length; i += step) trail.push({ lat: Number(pts[i].lat), lng: Number(pts[i].lng), at: pts[i].at });
    if (!location && trail.length) location = { lat: trail[trail.length - 1].lat, lng: trail[trail.length - 1].lng, at: trail[trail.length - 1].at };
    if (opts.logOpen && location) {
      try {
        await db.insert(telemetryLocationAccessLog).values({
          user_id: opts.logOpen.userId ?? null,
          role: opts.logOpen.role,
          device_id: link.device_id ?? link.serial ?? "unknown",
          vehicle_number: link.vehicle_number ?? link.serial ?? null,
          feed: "of_battery",
          hours: 168,
          allowed: true,
        });
      } catch (err) {
        console.warn("[other-finance/battery] location access log failed:", err instanceof Error ? err.message : err);
      }
    }
  }

  let immobiliser: BatterySnapshot["immobiliser"] = { state: "unknown", since: null, source: "none" };
  if (vps?.immobiliser) immobiliser = { state: vps.immobiliser.enabled ? "off" : "on", since: vps.immobiliser.last_toggled_at, source: "device" };
  else if (plan.immobilised_at || plan.mobilised_at) {
    const off = plan.immobilised_at && (!plan.mobilised_at || plan.immobilised_at > plan.mobilised_at);
    immobiliser = { state: off ? "off" : "on", since: off ? plan.immobilised_at : plan.mobilised_at, source: "request" };
  } else if (link.has_device) immobiliser = { state: "on", since: null, source: "assumed" };

  return {
    ...link,
    source: st ? "vps" : crm ? "crm" : "none",
    last_seen,
    freshness: classifyFreshness(last_seen, now),
    freshness_cell: freshnessCell(last_seen, now),
    soc_pct,
    soh_pct,
    soh_delta_30d,
    health_band: healthBand(soh_pct),
    cycles,
    voltage_v,
    temp_c,
    bms_status: crm?.bms_status ?? null,
    location,
    today_km,
    trail,
    alerts,
    stored_alerts: stored.map((a) => ({ rule: a.rule, severity: a.severity, triggered_at: a.triggered_at })),
    immobiliser,
  };
}

export interface MonitoringRow {
  plan_id: string;
  file_no: string;
  lead_id: string;
  customer: string;
  phone: string | null;
  city: string | null;
  battery: BatterySnapshot;
  progress: FileProgress;
  emi_label: string;
  overdue_days: number;
  risk: RiskLevel;
  access: AccessState;
  open_request: { id: string; type: string; status: string; expires_at: Date } | null;
  status: string;
}

export interface MonitoringView {
  rows: MonitoringRow[];
  tiles: { total: number; critical: number; warning: number; info: number; geo: number; offline_overdue: number; switched_off: number };
}

/** Battery Monitoring for one dealer (doc §6.2 table): every file inside its access period. */
export async function batteryMonitoring(dealerCode: string, now: Date = new Date()): Promise<MonitoringView> {
  const prices = await effectivePrices(dealerCode);
  const plans = await db
    .select()
    .from(otherFinancePlans)
    .where(and(eq(otherFinancePlans.dealer_code, dealerCode), inArray(otherFinancePlans.status, ["active", "closed"])))
    .orderBy(desc(otherFinancePlans.disbursed_at));
  const visible = plans.filter((p) => p.status === "active" || (p.access_until && new Date(p.access_until) > now));
  if (!visible.length) return { rows: [], tiles: { total: 0, critical: 0, warning: 0, info: 0, geo: 0, offline_overdue: 0, switched_off: 0 } };
  const ids = visible.map((p) => p.id);
  const [insts, leadRows, openReqs] = await Promise.all([
    db.select().from(otherFinanceInstallments).where(inArray(otherFinanceInstallments.plan_id, ids)),
    db.select({ id: leads.id, full_name: leads.full_name, owner_name: leads.owner_name, phone: leads.phone, mobile: leads.mobile, city: leads.city }).from(leads).where(inArray(leads.id, visible.map((p) => p.lead_id))),
    db
      .select({ id: otherFinanceDeviceRequests.id, plan_id: otherFinanceDeviceRequests.plan_id, type: otherFinanceDeviceRequests.type, status: otherFinanceDeviceRequests.status, expires_at: otherFinanceDeviceRequests.expires_at })
      .from(otherFinanceDeviceRequests)
      .where(and(inArray(otherFinanceDeviceRequests.plan_id, ids), inArray(otherFinanceDeviceRequests.status, [...OPEN_REQUEST_STATUSES]))),
  ]);
  const leadById = new Map(leadRows.map((l) => [l.id, l]));
  const rows: MonitoringRow[] = [];
  for (const p of visible) {
    const aged = ageRows(insts.filter((i) => i.plan_id === p.id).sort((a, b) => a.seq - b.seq), prices.overdue_days, now);
    const progress = progressOf(aged);
    const overdue_days = aged.reduce((m, r) => Math.max(m, r.aged.overdue_days), 0);
    const battery = await batterySnapshot(p, { full: false, now });
    const lead = leadById.get(p.lead_id);
    const risk = riskOf({ alerts: battery.alerts, freshness: battery.freshness.freshness, overdue_days, immobilised: battery.immobiliser.state === "off" });
    const req = openReqs.find((r) => r.plan_id === p.id) ?? null;
    rows.push({
      plan_id: p.id,
      file_no: p.file_no,
      lead_id: p.lead_id,
      customer: (lead?.full_name || lead?.owner_name || "Customer").trim(),
      phone: lead?.phone || lead?.mobile || null,
      city: lead?.city ?? null,
      battery,
      progress,
      emi_label: p.status === "closed" ? "Closed" : overdue_days > 0 ? `Overdue ${overdue_days} d` : progress.next_due ? `Next ${progress.next_due.due_date}` : "On time",
      overdue_days,
      risk,
      access: accessState(p, now),
      open_request: req ? { id: req.id, type: req.type, status: req.status, expires_at: req.expires_at } : null,
      status: p.status,
    });
  }
  const order: Record<RiskLevel, number> = { critical: 0, warning: 1, info: 2, ok: 3 };
  rows.sort((a, b) => order[a.risk] - order[b.risk] || b.overdue_days - a.overdue_days);
  return {
    rows,
    tiles: {
      total: rows.length,
      critical: rows.filter((r) => r.risk === "critical").length,
      warning: rows.filter((r) => r.risk === "warning").length,
      info: rows.filter((r) => r.risk === "info").length,
      geo: rows.filter((r) => r.battery.alerts.some((a) => a.kind === "out_of_city")).length,
      offline_overdue: rows.filter((r) => r.overdue_days > 0 && r.battery.freshness.freshness === "offline").length,
      switched_off: rows.filter((r) => r.battery.immobiliser.state === "off").length,
    },
  };
}

export { n };
