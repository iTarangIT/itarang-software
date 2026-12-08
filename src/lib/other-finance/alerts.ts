/**
 * Other Finance — battery alerts to the dealer (doc §11 "Battery alert …
 * Bell · WhatsApp line (offline and out-of-city on by default)"). Runs from the
 * maintenance cron; one notice per (file, alert kind, day), tracked in
 * other_finance_alert_notices. Immediate to Admin when the file is also overdue.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { otherFinanceAlertNotices, otherFinanceDealerConfigs, otherFinancePlans } from "@/lib/db/schema";
import { batteryMonitoring } from "./battery";
import type { BatteryAlertKind } from "./battery-rules";
import { notifyBatteryAlert } from "./notify";
import { alertPrefsOf, type AlertPrefs } from "./settings";

const PREF_FOR: Record<BatteryAlertKind, keyof AlertPrefs> = {
  offline_48h: "offline",
  out_of_city: "out_of_city",
  deep_discharge: "deep_discharge",
  over_temp: "over_temp",
  health_85: "health",
  health_70: "health",
  bms_fault: "over_temp",
};

export async function runBatteryAlerts(now: Date = new Date(), dry = false) {
  const day = now.toISOString().slice(0, 10);
  const dealers = await db.selectDistinct({ dealer_code: otherFinancePlans.dealer_code }).from(otherFinancePlans).where(eq(otherFinancePlans.status, "active"));
  const out: Array<{ dealer: string; files: number; notices: number }> = [];
  for (const d of dealers) {
    const [cfg] = await db.select().from(otherFinanceDealerConfigs).where(eq(otherFinanceDealerConfigs.dealer_code, d.dealer_code)).limit(1);
    const prefs = alertPrefsOf(cfg);
    const view = await batteryMonitoring(d.dealer_code, now);
    const row = { dealer: d.dealer_code, files: view.rows.length, notices: 0 };
    for (const r of view.rows) {
      if (r.status !== "active" || r.access.read_only) continue;
      const wanted = r.battery.alerts.filter((a) => prefs[PREF_FOR[a.kind]]);
      if (!wanted.length) continue;
      const keys = wanted.map((a) => `alert:${r.plan_id}|${a.kind}|${day}`);
      const existing = await db.select({ dedupe_key: otherFinanceAlertNotices.dedupe_key }).from(otherFinanceAlertNotices).where(and(eq(otherFinanceAlertNotices.plan_id, r.plan_id), inArray(otherFinanceAlertNotices.dedupe_key, keys)));
      const have = new Set(existing.map((e) => e.dedupe_key));
      const fresh = wanted.filter((a, i) => !have.has(keys[i]));
      if (!fresh.length) continue;
      if (!dry) {
        await db
          .insert(otherFinanceAlertNotices)
          .values(fresh.map((a) => ({ plan_id: r.plan_id, dealer_code: d.dealer_code, kind: `battery_${a.kind}`, dedupe_key: `alert:${r.plan_id}|${a.kind}|${day}`, payload: { label: a.label, severity: a.severity, overdue_days: r.overdue_days } })))
          .onConflictDoNothing({ target: otherFinanceAlertNotices.dedupe_key });
        await notifyBatteryAlert({ id: r.plan_id, lead_id: r.lead_id, dealer_code: d.dealer_code, file_no: r.file_no }, { customer: r.customer, serial: r.battery.serial ?? r.file_no, alerts: fresh.map((a) => a.label), overdue_days: r.overdue_days });
      }
      row.notices += fresh.length;
    }
    out.push(row);
  }
  return { day, dry, dealers: out };
}
