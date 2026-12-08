/**
 * Other Finance — battery off / on by request (doc §6.1, §7.6, §9.4, §11).
 *
 *   dealer raises  → raised (expires in N h)
 *   Sales Head     → rejected | approved → customer notice → notice_sent
 *                    → IoT adapter → command_sent ("Awaiting device confirmation") | failed
 *   device ACK     → acked  (plan.immobilised_at / mobilised_at set)
 *   cron           → expired when nobody acted in time
 */
import { and, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { dealers, leads, otherFinanceDeviceRequests, otherFinanceInstallments, otherFinancePayments, otherFinancePlans, users } from "@/lib/db/schema";
import { accessState } from "./access-rules";
import { batterySnapshot, deviceLinks, type BatterySnapshot } from "./battery";
import { sendCustomerNotice } from "./customer-messages";
import {
  OFF_REASONS,
  ON_REASONS,
  OPEN_REQUEST_STATUSES,
  dealerMayCancel,
  eligibility,
  expiresAt,
  isExpired,
  restoredNotice,
  switchOffNotice,
  switchOnNotice,
  type DeviceRequestReason,
  type DeviceRequestType,
  type Eligibility,
} from "./device-rules";
import { OfError, conflict, forbidden, notFound } from "./errors";
import { requirePlan, type PlanRow } from "./files";
import { getIotAdapter } from "./iot-adapter";
import { notifyDeviceRequestDecided, notifyDeviceRequestExpired, notifyDeviceRequestProgress, notifyDeviceRequestRaised } from "./notify";
import { ageRows, progressOf } from "./payments";
import { effectivePrices } from "./settings";

export type DeviceRequestRow = typeof otherFinanceDeviceRequests.$inferSelect;

export interface DeviceContext {
  plan: PlanRow;
  has_device: boolean;
  device_id: string | null;
  immobilised: boolean;
  overdue_days: number;
  overdue_threshold: number;
  outstanding: number;
  oldest_due: { seq: number; due_date: string; remaining: number } | null;
  last_payment: { amount: number; paid_on: string; mode: string } | null;
  last_note: string | null;
  open_request: DeviceRequestRow | null;
  access: ReturnType<typeof accessState>;
  customer: string;
  customer_phone: string | null;
  dealer_name: string;
  dealer_phone: string | null;
}

export async function openRequestFor(planId: string): Promise<DeviceRequestRow | null> {
  const [r] = await db
    .select()
    .from(otherFinanceDeviceRequests)
    .where(and(eq(otherFinanceDeviceRequests.plan_id, planId), inArray(otherFinanceDeviceRequests.status, [...OPEN_REQUEST_STATUSES])))
    .orderBy(desc(otherFinanceDeviceRequests.created_at))
    .limit(1);
  return r ?? null;
}

async function dealerBits(dealerCode: string) {
  const [d] = await db.select({ company: dealers.company_name, owner: dealers.owner_name, phone: dealers.owner_phone }).from(dealers).where(eq(dealers.dealer_id, dealerCode)).limit(1);
  return { name: (d?.company || d?.owner || dealerCode).trim(), phone: d?.phone ?? null };
}

/** Everything the eligibility check and the evidence block need. */
export async function deviceContext(planId: string, now: Date = new Date()): Promise<DeviceContext> {
  const plan = await requirePlan(planId);
  const prices = await effectivePrices(plan.dealer_code);
  const [insts, [lead], pays, open, links, dealer] = await Promise.all([
    db.select().from(otherFinanceInstallments).where(eq(otherFinanceInstallments.plan_id, plan.id)).orderBy(otherFinanceInstallments.seq),
    db.select({ full_name: leads.full_name, owner_name: leads.owner_name, phone: leads.phone, mobile: leads.mobile, remarks: leads.remarks }).from(leads).where(eq(leads.id, plan.lead_id)).limit(1),
    db.select().from(otherFinancePayments).where(and(eq(otherFinancePayments.plan_id, plan.id), sql`${otherFinancePayments.reversed_at} IS NULL`)).orderBy(desc(otherFinancePayments.paid_on), desc(otherFinancePayments.recorded_at)).limit(1),
    openRequestFor(plan.id),
    deviceLinks([plan]),
    dealerBits(plan.dealer_code),
  ]);
  const aged = ageRows(insts, prices.overdue_days, now);
  const progress = progressOf(aged);
  const oldest = aged.find((r) => r.aged.remaining > 0 && r.aged.overdue_days > 0) ?? aged.find((r) => r.aged.remaining > 0) ?? null;
  const link = links.get(plan.id)!;
  const immobilised = !!(plan.immobilised_at && (!plan.mobilised_at || plan.immobilised_at > plan.mobilised_at));
  return {
    plan,
    has_device: link.has_device,
    device_id: link.device_id,
    immobilised,
    overdue_days: aged.reduce((m, r) => Math.max(m, r.aged.overdue_days), 0),
    overdue_threshold: prices.overdue_days,
    outstanding: progress.outstanding,
    oldest_due: oldest ? { seq: oldest.seq, due_date: String(oldest.due_date), remaining: oldest.aged.remaining } : null,
    last_payment: pays[0] ? { amount: Number(pays[0].amount), paid_on: String(pays[0].paid_on), mode: pays[0].mode } : null,
    last_note: pays[0]?.note || lead?.remarks || null,
    open_request: open,
    access: accessState(plan, now),
    customer: (lead?.full_name || lead?.owner_name || "the customer").trim(),
    customer_phone: lead?.phone || lead?.mobile || null,
    dealer_name: dealer.name,
    dealer_phone: dealer.phone,
  };
}

export function eligibilityOf(type: DeviceRequestType, c: DeviceContext): Eligibility {
  return eligibility(type, {
    status: c.plan.status,
    has_device: c.has_device,
    overdue_days: c.overdue_days,
    overdue_threshold: c.overdue_threshold,
    access_read_only: c.access.read_only,
    open_request: !!c.open_request,
    immobilised: c.immobilised,
  });
}

export interface RaiseArgs {
  dealerCode: string;
  type: DeviceRequestType;
  reason: DeviceRequestReason;
  note?: string | null;
  toldCustomer: boolean;
  by: string | null;
  via: "web" | "whatsapp";
}

/** Dealer → Sales Head. Builds the CRM evidence and the customer notice text. */
export async function raiseRequest(planId: string, args: RaiseArgs): Promise<{ request: DeviceRequestRow; context: DeviceContext }> {
  const c = await deviceContext(planId);
  if (c.plan.dealer_code !== args.dealerCode) throw forbidden("Not your file");
  const allowed = args.type === "off" ? OFF_REASONS : ON_REASONS;
  if (!allowed.includes(args.reason)) throw new OfError("Pick a reason from the list.", 400, "bad_reason");
  if (args.type === "off" && !args.toldCustomer) throw new OfError("Please confirm you have asked the customer to pay and told them the battery may be switched off.", 400, "not_told");
  const e = eligibilityOf(args.type, c);
  if (!e.allowed) throw conflict(e.reasons.join(" "), { reasons: e.reasons });
  const prices = await effectivePrices(c.plan.dealer_code);
  const battery = await batterySnapshot(c.plan, { full: false }).catch(() => null);
  const evidence = evidenceOf(c, battery);
  const notice =
    args.type === "off"
      ? switchOffNotice({ dealer_name: c.dealer_name, dealer_phone: c.dealer_phone, battery_serial: c.plan.battery_serial ?? "", amount_due: c.oldest_due?.remaining ?? c.outstanding, due_date: c.oldest_due?.due_date ?? null, helpline: prices.notice_helpline })
      : switchOnNotice({ dealer_name: c.dealer_name, battery_serial: c.plan.battery_serial ?? "", helpline: prices.notice_helpline });
  const now = new Date();
  const [row] = await db
    .insert(otherFinanceDeviceRequests)
    .values({
      plan_id: c.plan.id,
      lead_id: c.plan.lead_id,
      dealer_code: c.plan.dealer_code,
      battery_serial: c.plan.battery_serial,
      device_id: c.device_id,
      type: args.type,
      reason: args.reason,
      note: args.note?.trim() || null,
      evidence,
      told_customer: args.type === "off" ? true : args.toldCustomer,
      notice_text: notice,
      status: "raised",
      raised_by: args.by,
      raised_via: args.via,
      expires_at: expiresAt(now, prices.device_request_expiry_hours),
    })
    .returning();
  void notifyDeviceRequestRaised(row, c.plan, { customer: c.customer, dealer: c.dealer_name, evidence });
  return { request: row, context: c };
}

export interface Evidence {
  overdue_days: number;
  outstanding: number;
  oldest_due: DeviceContext["oldest_due"];
  last_payment: DeviceContext["last_payment"];
  last_note: string | null;
  device: { last_seen: string | null; freshness: string; soc_pct: number | null; soh_pct: number | null; location: { lat: number; lng: number } | null; immobiliser: string } | null;
  access_until: string | null;
  snapshot_at: string;
}

function evidenceOf(c: DeviceContext, b: BatterySnapshot | null): Evidence {
  return {
    overdue_days: c.overdue_days,
    outstanding: c.outstanding,
    oldest_due: c.oldest_due,
    last_payment: c.last_payment,
    last_note: c.last_note,
    device: b
      ? { last_seen: b.last_seen ? b.last_seen.toISOString() : null, freshness: b.freshness_cell, soc_pct: b.soc_pct, soh_pct: b.soh_pct, location: b.location ? { lat: b.location.lat, lng: b.location.lng } : null, immobiliser: b.immobiliser.state }
      : null,
    access_until: c.plan.access_until ? new Date(c.plan.access_until).toISOString() : null,
    snapshot_at: new Date().toISOString(),
  };
}

export async function requireRequest(id: string): Promise<DeviceRequestRow> {
  const [r] = await db.select().from(otherFinanceDeviceRequests).where(eq(otherFinanceDeviceRequests.id, id)).limit(1);
  if (!r) throw notFound("Device request");
  return r;
}

export async function cancelRequest(id: string, dealerCode: string) {
  const r = await requireRequest(id);
  if (r.dealer_code !== dealerCode) throw forbidden("Not your request");
  if (!dealerMayCancel(r.status)) throw conflict("This request is already with the Sales Head's decision and cannot be cancelled.");
  const [u] = await db.update(otherFinanceDeviceRequests).set({ status: "cancelled", updated_at: new Date() }).where(and(eq(otherFinanceDeviceRequests.id, id), eq(otherFinanceDeviceRequests.status, "raised"))).returning();
  return u ?? r;
}

export interface DecideArgs {
  approve: boolean;
  reason?: string | null;
  by: string;
  byName?: string | null;
}

/** Sales Head / Admin decision. Approve = notice → command, in that order (doc §9.4). */
export async function decideRequest(id: string, args: DecideArgs): Promise<DeviceRequestRow> {
  const r = await requireRequest(id);
  if (r.status !== "raised") throw conflict(`This request is already ${r.status}.`);
  const now = new Date();
  if (isExpired(r, now)) {
    await db.update(otherFinanceDeviceRequests).set({ status: "expired", updated_at: now }).where(eq(otherFinanceDeviceRequests.id, id));
    throw conflict("This request expired before it was actioned. Ask the dealer to raise it again.");
  }
  const plan = await requirePlan(r.plan_id);
  if (!args.approve) {
    if (!args.reason?.trim()) throw new OfError("A reason is needed to reject.", 400, "reason_required");
    const [u] = await db
      .update(otherFinanceDeviceRequests)
      .set({ status: "rejected", decided_by: args.by, decided_at: now, decision_reason: args.reason.trim(), updated_at: now })
      .where(eq(otherFinanceDeviceRequests.id, id))
      .returning();
    void notifyDeviceRequestDecided(u, plan, { approved: false, byName: args.byName ?? null });
    return u;
  }
  // 1. approved
  let [row] = await db
    .update(otherFinanceDeviceRequests)
    .set({ status: "approved", decided_by: args.by, decided_at: now, decision_reason: args.reason?.trim() || null, updated_at: now })
    .where(eq(otherFinanceDeviceRequests.id, id))
    .returning();
  // 2. customer notice first
  const notice = await sendCustomerNotice(plan, { kind: r.type === "off" ? "device_notice" : "device_restoring", body: r.notice_text ?? "", dedupeKey: `devreq:${r.id}|notice` });
  [row] = await db
    .update(otherFinanceDeviceRequests)
    .set({ status: "notice_sent", notice_sent_at: new Date(), notice_channels: notice, updated_at: new Date() })
    .where(eq(otherFinanceDeviceRequests.id, id))
    .returning();
  // 3. the command
  const adapter = getIotAdapter();
  const result = await adapter.send({ requestId: r.id, serial: r.battery_serial ?? "", deviceId: r.device_id, action: r.type === "off" ? "immobilise" : "mobilise", dealerCode: r.dealer_code, reason: r.reason });
  const t = new Date();
  if (!result.accepted) {
    [row] = await db
      .update(otherFinanceDeviceRequests)
      .set({ status: "failed", failed_reason: result.message, command_adapter: result.adapter, updated_at: t })
      .where(eq(otherFinanceDeviceRequests.id, id))
      .returning();
  } else {
    [row] = await db
      .update(otherFinanceDeviceRequests)
      .set({ status: result.acked ? "acked" : "command_sent", command_sent_at: t, command_ref: result.ref, command_adapter: result.adapter, acked_at: result.acked ? t : null, updated_at: t })
      .where(eq(otherFinanceDeviceRequests.id, id))
      .returning();
    if (result.acked) await markPlanDeviceState(plan, r.type, t);
  }
  void notifyDeviceRequestDecided(row, plan, { approved: true, byName: args.byName ?? null, adapterMessage: result.message });
  return row;
}

async function markPlanDeviceState(plan: PlanRow, type: string, at: Date) {
  await db
    .update(otherFinancePlans)
    .set(type === "off" ? { immobilised_at: at, updated_at: at } : { mobilised_at: at, updated_at: at })
    .where(eq(otherFinancePlans.id, plan.id));
}

/** Device (or Admin) confirmation for a sent command. `ref` = command_ref or the request id. */
export async function ackRequest(ref: string, args: { ok: boolean; message?: string | null; by?: string | null }): Promise<DeviceRequestRow> {
  const [r] = await db
    .select()
    .from(otherFinanceDeviceRequests)
    .where(and(inArray(otherFinanceDeviceRequests.status, ["command_sent", "notice_sent", "approved"]), sql`(${otherFinanceDeviceRequests.command_ref} = ${ref} OR ${otherFinanceDeviceRequests.id}::text = ${ref})`))
    .limit(1);
  if (!r) throw notFound("Open device command");
  const now = new Date();
  const [u] = await db
    .update(otherFinanceDeviceRequests)
    .set(args.ok ? { status: "acked", acked_at: now, updated_at: now } : { status: "failed", failed_reason: args.message?.trim() || "Device reported a failure", updated_at: now })
    .where(eq(otherFinanceDeviceRequests.id, r.id))
    .returning();
  const plan = await requirePlan(r.plan_id);
  if (args.ok) {
    await markPlanDeviceState(plan, r.type, now);
    if (r.type === "on") {
      const prices = await effectivePrices(plan.dealer_code);
      void sendCustomerNotice(plan, { kind: "device_restored", body: restoredNotice({ battery_serial: plan.battery_serial ?? "", helpline: prices.notice_helpline }), dedupeKey: `devreq:${r.id}|restored` });
    }
  }
  void notifyDeviceRequestProgress(u, plan, args.ok ? "acked" : "failed");
  return u;
}

/** Cron: raised requests past their expiry. */
export async function expireRequests(now: Date = new Date()) {
  const rows = await db
    .update(otherFinanceDeviceRequests)
    .set({ status: "expired", updated_at: now })
    .where(and(eq(otherFinanceDeviceRequests.status, "raised"), lte(otherFinanceDeviceRequests.expires_at, now)))
    .returning();
  for (const r of rows) {
    const plan = await requirePlan(r.plan_id).catch(() => null);
    if (plan) void notifyDeviceRequestExpired(r, plan);
  }
  return rows.length;
}

export interface RequestView extends DeviceRequestRow {
  customer: string;
  dealer_name: string;
  file_no: string;
  decided_by_name: string | null;
}

async function decorate(rows: DeviceRequestRow[]): Promise<RequestView[]> {
  if (!rows.length) return [];
  const [leadRows, planRows, dealerRows, userRows] = await Promise.all([
    db.select({ id: leads.id, full_name: leads.full_name, owner_name: leads.owner_name }).from(leads).where(inArray(leads.id, [...new Set(rows.map((r) => r.lead_id))])),
    db.select({ id: otherFinancePlans.id, file_no: otherFinancePlans.file_no }).from(otherFinancePlans).where(inArray(otherFinancePlans.id, [...new Set(rows.map((r) => r.plan_id))])),
    db.select({ dealer_id: dealers.dealer_id, company: dealers.company_name, owner: dealers.owner_name }).from(dealers).where(inArray(dealers.dealer_id, [...new Set(rows.map((r) => r.dealer_code))])),
    (() => {
      const ids = [...new Set(rows.map((r) => r.decided_by).filter((x): x is string => !!x))];
      return ids.length ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids)) : Promise.resolve([] as Array<{ id: string; name: string | null }>);
    })(),
  ]);
  return rows.map((r) => {
    const l = leadRows.find((x) => x.id === r.lead_id);
    const d = dealerRows.find((x) => x.dealer_id === r.dealer_code);
    return {
      ...r,
      customer: (l?.full_name || l?.owner_name || "Customer").trim(),
      dealer_name: (d?.company || d?.owner || r.dealer_code).trim(),
      file_no: planRows.find((x) => x.id === r.plan_id)?.file_no ?? "",
      decided_by_name: userRows.find((u) => u.id === r.decided_by)?.name ?? null,
    };
  });
}

export async function listForDealer(dealerCode: string, opts: { open?: boolean; limit?: number } = {}) {
  const where = [eq(otherFinanceDeviceRequests.dealer_code, dealerCode)];
  if (opts.open === true) where.push(inArray(otherFinanceDeviceRequests.status, [...OPEN_REQUEST_STATUSES]));
  if (opts.open === false) where.push(sql`${otherFinanceDeviceRequests.status} NOT IN ('raised','approved','notice_sent','command_sent')`);
  const rows = await db.select().from(otherFinanceDeviceRequests).where(and(...where)).orderBy(desc(otherFinanceDeviceRequests.created_at)).limit(opts.limit ?? 200);
  return decorate(rows);
}

export async function requestHistory(planId: string) {
  return decorate(await db.select().from(otherFinanceDeviceRequests).where(eq(otherFinanceDeviceRequests.plan_id, planId)).orderBy(desc(otherFinanceDeviceRequests.created_at)).limit(50));
}

/** Sales Head queue (doc §9.4): pending | done | rejected. */
export async function queue(tab: "pending" | "done" | "rejected" | "all" = "pending", limit = 200) {
  const where =
    tab === "pending"
      ? inArray(otherFinanceDeviceRequests.status, ["raised", "approved", "notice_sent", "command_sent"])
      : tab === "done"
        ? inArray(otherFinanceDeviceRequests.status, ["acked", "failed"])
        : tab === "rejected"
          ? inArray(otherFinanceDeviceRequests.status, ["rejected", "expired", "cancelled"])
          : undefined;
  const rows = await db.select().from(otherFinanceDeviceRequests).where(where).orderBy(desc(otherFinanceDeviceRequests.created_at)).limit(limit);
  return decorate(rows);
}

export async function queueCounts() {
  const rows = await db
    .select({ status: otherFinanceDeviceRequests.status, n: sql<number>`count(*)::int` })
    .from(otherFinanceDeviceRequests)
    .groupBy(otherFinanceDeviceRequests.status);
  const c = (s: string[]) => rows.filter((r) => s.includes(r.status)).reduce((a, r) => a + Number(r.n), 0);
  return { pending: c(["raised", "approved", "notice_sent", "command_sent"]), awaiting_sh: c(["raised"]), done: c(["acked", "failed"]), rejected: c(["rejected", "expired", "cancelled"]) };
}
