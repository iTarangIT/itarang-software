/**
 * Other Finance Phase 2 + 3 end-to-end against the DB in .env.local (database-1
 * only — it writes). Drives the real modules, not the HTTP routes.
 *
 *   node --import tsx --env-file=.env.local scripts/_e2e-other-finance-phase2.ts [--keep]
 *
 * Uses the Phase 1 test file (OF_FILE_NO, default OF-2026-00001). To exercise
 * the switch-off path it backdates the oldest unpaid instalment by 20 days and
 * maps a fake IoT device to the battery; both are undone at the end unless
 * --keep is passed (handy for screenshots).
 */
import { randomUUID } from "node:crypto";
export {};

const FILE_NO = process.env.OF_FILE_NO || "OF-2026-00001";
const KEEP = process.argv.includes("--keep");
const step = (n: string) => console.log(`\n── ${n}`);
const j = (v: unknown) => JSON.stringify(v, (_k, x) => (x instanceof Date ? x.toISOString() : x), 0);
const expect = (cond: unknown, what: string) => {
  if (!cond) throw new Error("EXPECT FAILED: " + what);
  console.log("  ✔", what);
};

async function main() {
  const { db } = await import("@/lib/db");
  const { and, eq, sql } = await import("drizzle-orm");
  const { deviceBatteryMap, otherFinanceInstallments, otherFinancePlans, users } = await import("@/lib/db/schema");
  const files = await import("@/lib/other-finance/files");
  const settings = await import("@/lib/other-finance/settings");
  const access = await import("@/lib/other-finance/access");
  const battery = await import("@/lib/other-finance/battery");
  const dev = await import("@/lib/other-finance/device-requests");
  const reminders = await import("@/lib/other-finance/reminders");
  const statement = await import("@/lib/other-finance/statement");
  const auto = await import("@/lib/other-finance/auto-recharge");
  const alerts = await import("@/lib/other-finance/alerts");
  const views = await import("@/lib/other-finance/views");

  console.log("DB HOST:", new URL(process.env.DATABASE_URL!).hostname);
  const [plan0] = await db.select().from(otherFinancePlans).where(eq(otherFinancePlans.file_no, FILE_NO)).limit(1);
  if (!plan0) throw new Error("file not found " + FILE_NO);
  const DEALER = plan0.dealer_code;
  const [admin] = await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.role, "admin")).limit(1);
  const [dealerUser] = await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.email, "dealer@itarang.com")).limit(1);
  console.log("plan", plan0.file_no, plan0.status, "dealer", DEALER, "battery", plan0.battery_serial, "access_until", j(plan0.access_until));
  const prices = await settings.effectivePrices(DEALER);
  console.log("prices", j({ overdue_days: prices.overdue_days, gst_pct: prices.gst_pct, renewal_charge: prices.renewal_charge, expiry_h: prices.device_request_expiry_hours, helpline: prices.notice_helpline }));

  step("1. access state + fileDetail carries access / open request / immobilised");
  const a = access.accessState(plan0);
  console.log("access", j(a));
  expect(a.state === "active" && !a.read_only, "active file is not read-only");
  let detail = await views.fileDetail(plan0.id);
  expect(detail.access.state === a.state && detail.open_device_request === null && detail.immobilised === false, "fileDetail has access + no open request + not immobilised");
  let threw = false;
  try { await access.renewAccess(plan0.id, { dealerCode: DEALER, by: dealerUser?.id ?? null }); } catch (e) { threw = true; console.log("  renew refused:", (e as Error).message); }
  expect(threw, "renewal refused outside the 30-day window");
  console.log("runAccessNotices", j(await access.runAccessNotices()));

  step("2. battery snapshot + monitoring (no device yet)");
  let snap = await battery.batterySnapshot(plan0, { full: true, logOpen: { userId: dealerUser?.id ?? "e2e", role: "dealer" } });
  console.log("snapshot", j({ has_device: snap.has_device, source: snap.source, freshness: snap.freshness, alerts: snap.alerts.map((x) => x.kind), immobiliser: snap.immobiliser, position_visible: snap.position_visible }));
  let mon = await battery.batteryMonitoring(DEALER);
  console.log("monitoring tiles", j(mon.tiles), "rows", mon.rows.map((r) => `${r.file_no} ${r.risk} ${r.emi_label}`));
  expect(mon.rows.some((r) => r.plan_id === plan0.id), "monitoring lists the active file");
  let ctx = await dev.deviceContext(plan0.id);
  let el = dev.eligibilityOf("off", ctx);
  console.log("eligibility off (before)", j(el));
  if (ctx.has_device || ctx.overdue_days > 0) console.log("  (fixture from an earlier --keep run is still in place; skipping the blocked check)");
  else expect(!el.allowed, "switch-off blocked: no device / not overdue");

  step("3. test fixture: backdate oldest unpaid instalment 20 days, map a fake device");
  const insts = await db.select().from(otherFinanceInstallments).where(eq(otherFinanceInstallments.plan_id, plan0.id)).orderBy(otherFinanceInstallments.seq);
  const unpaid = insts.find((i) => Number(i.amount_paid) < Number(i.amount));
  if (!unpaid) throw new Error("no unpaid instalment to backdate");
  const origDue = String(unpaid.due_date);
  const backDue = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10);
  const serial = plan0.battery_serial!;
  let mapInserted = false;
  const cleanup = async () => {
    if (KEEP) { console.log("\n(--keep) fixture left in place: instalment", unpaid.seq, "due", backDue, mapInserted ? "+ device map E2E-DEV-0001" : ""); return; }
    await db.update(otherFinanceInstallments).set({ due_date: origDue }).where(eq(otherFinanceInstallments.id, unpaid.id));
    if (mapInserted) await db.delete(deviceBatteryMap).where(and(eq(deviceBatteryMap.battery_serial, serial), eq(deviceBatteryMap.device_id, "E2E-DEV-0001")));
    await db.update(otherFinancePlans).set({ immobilised_at: null, mobilised_at: null }).where(eq(otherFinancePlans.id, plan0.id));
    console.log("\nfixture restored (instalment due date, device map, immobiliser marks)");
  };

  try {
    await db.update(otherFinanceInstallments).set({ due_date: backDue }).where(eq(otherFinanceInstallments.id, unpaid.id));
    const [existingMap] = await db.select({ id: deviceBatteryMap.id }).from(deviceBatteryMap).where(eq(deviceBatteryMap.battery_serial, serial)).limit(1);
    if (!existingMap) {
      await db.insert(deviceBatteryMap).values({ id: randomUUID(), device_id: "E2E-DEV-0001", battery_serial: serial, vehicle_number: "MH12E2E0001", dealer_id: DEALER, battery_model: plan0.battery_model ?? "3W", status: "active" } as typeof deviceBatteryMap.$inferInsert);
      mapInserted = true;
    }
    console.log("  instalment", unpaid.seq, origDue, "→", backDue, "· device map", existingMap ? "already present" : "inserted E2E-DEV-0001");
    ctx = await dev.deviceContext(plan0.id);
    el = dev.eligibilityOf("off", ctx);
    console.log("eligibility off (after)", j(el), "overdue_days", ctx.overdue_days, "has_device", ctx.has_device);
    expect(el.allowed, "switch-off allowed once overdue ≥ N with a device");
    mon = await battery.batteryMonitoring(DEALER);
    const row = mon.rows.find((r) => r.plan_id === plan0.id)!;
    console.log("monitoring row", j({ risk: row.risk, overdue_days: row.overdue_days, emi: row.emi_label, alerts: row.battery.alerts.map((x) => x.kind) }));
    expect(row.risk !== "ok", "risk raised on the overdue file");

    step("4. raise OFF without telling the customer → refused; with → raised (24 h expiry, evidence, notice text)");
    threw = false;
    try { await dev.raiseRequest(plan0.id, { dealerCode: DEALER, type: "off", reason: "emis_overdue", toldCustomer: false, by: dealerUser?.id ?? null, via: "web" }); } catch (e) { threw = true; console.log("  refused:", (e as Error).message); }
    expect(threw, "not_told refused");
    const r1 = await dev.raiseRequest(plan0.id, { dealerCode: DEALER, type: "off", reason: "emis_overdue", note: "e2e: promised Monday, no answer", toldCustomer: true, by: dealerUser?.id ?? null, via: "web" });
    console.log("  raised", r1.request.id, r1.request.status, "expires", j(r1.request.expires_at));
    console.log("  evidence", j(r1.request.evidence));
    console.log("  notice:", r1.request.notice_text);
    expect(r1.request.status === "raised" && /unpaid/.test(r1.request.notice_text ?? ""), "raised with the §7.6 notice");
    const hours = (new Date(r1.request.expires_at).getTime() - new Date(r1.request.created_at).getTime()) / 3_600_000;
    expect(Math.abs(hours - prices.device_request_expiry_hours) < 0.1, `expires in ${prices.device_request_expiry_hours} h`);
    threw = false;
    try { await dev.raiseRequest(plan0.id, { dealerCode: DEALER, type: "off", reason: "unreachable", toldCustomer: true, by: null, via: "whatsapp" }); } catch (e) { threw = true; console.log("  second refused:", (e as Error).message); }
    expect(threw, "second request on the same file refused while one is open");
    detail = await views.fileDetail(plan0.id);
    expect(detail.open_device_request?.id === r1.request.id, "fileDetail shows the open request");
    console.log("  queue counts", j(await dev.queueCounts()), "dealer open list", (await dev.listForDealer(DEALER, { open: true })).length);

    step("5. Sales Head approves → notice (channels logged) → stub command → command_sent");
    const d1 = await dev.decideRequest(r1.request.id, { approve: true, by: admin?.id ?? dealerUser!.id, byName: admin?.name ?? "Admin" });
    console.log("  after approve", j({ status: d1.status, notice_channels: d1.notice_channels, command_ref: d1.command_ref, adapter: d1.command_adapter, notice_sent_at: d1.notice_sent_at }));
    expect(d1.status === "command_sent" && d1.command_adapter === "stub", "stub adapter → command_sent (awaiting device confirmation)");
    const msgs = await reminders.customerMessagesFor(plan0.id);
    console.log("  customer messages", msgs.map((m) => `${m.kind}/${m.channel}:${m.status}${m.error ? ` (${m.error})` : ""}`));
    expect(msgs.some((m) => m.kind === "device_notice"), "device notice attempt logged per channel");

    step("6. device ACK via command_ref → acked, plan.immobilised_at set; monitoring shows switched off");
    const ack1 = await dev.ackRequest(d1.command_ref!, { ok: true });
    expect(ack1.status === "acked", "acked");
    let p = await files.requirePlan(plan0.id);
    expect(!!p.immobilised_at, "plan.immobilised_at set");
    snap = await battery.batterySnapshot(p, { full: false });
    console.log("  immobiliser", j(snap.immobiliser));
    expect(snap.immobiliser.state === "off", "snapshot says switched off");
    mon = await battery.batteryMonitoring(DEALER);
    expect(mon.tiles.switched_off >= 1, "monitoring tile counts the switched-off battery");
    expect(!dev.eligibilityOf("off", await dev.deviceContext(plan0.id)).allowed, "second switch-off blocked while off");

    step("7. switch-ON after payment → approve → ack → mobilised + restored notice");
    const r2 = await dev.raiseRequest(plan0.id, { dealerCode: DEALER, type: "on", reason: "payment_received", toldCustomer: false, by: dealerUser?.id ?? null, via: "whatsapp" });
    expect(r2.request.status === "raised" && r2.request.type === "on", "switch-on raised from WhatsApp without the told-customer tick");
    const d2 = await dev.decideRequest(r2.request.id, { approve: true, by: admin?.id ?? dealerUser!.id, byName: admin?.name ?? "Admin" });
    const ack2 = await dev.ackRequest(r2.request.id, { ok: true });
    p = await files.requirePlan(plan0.id);
    expect(d2.status === "command_sent" && ack2.status === "acked" && !!p.mobilised_at && p.mobilised_at! > p.immobilised_at!, "mobilised after ack");
    snap = await battery.batterySnapshot(p, { full: false });
    expect(snap.immobiliser.state === "on", "snapshot back on");

    step("8. reject path, cancel path, expiry path");
    const r3 = await dev.raiseRequest(plan0.id, { dealerCode: DEALER, type: "off", reason: "unreachable", toldCustomer: true, by: dealerUser?.id ?? null, via: "web" });
    threw = false;
    try { await dev.decideRequest(r3.request.id, { approve: false, by: admin?.id ?? "x" }); } catch (e) { threw = true; console.log("  reject without reason refused:", (e as Error).message); }
    expect(threw, "reject needs a reason");
    const d3 = await dev.decideRequest(r3.request.id, { approve: false, reason: "e2e: customer paid at the counter", by: admin?.id ?? dealerUser!.id, byName: admin?.name ?? "Admin" });
    expect(d3.status === "rejected", "rejected with reason");
    const r4 = await dev.raiseRequest(plan0.id, { dealerCode: DEALER, type: "off", reason: "moved_out_of_city", toldCustomer: true, by: dealerUser?.id ?? null, via: "web" });
    const c4 = await dev.cancelRequest(r4.request.id, DEALER);
    expect(c4.status === "cancelled", "dealer cancelled while raised");
    threw = false;
    try { await dev.cancelRequest(r1.request.id, DEALER); } catch { threw = true; }
    expect(threw, "cannot cancel an acked request");
    const r5 = await dev.raiseRequest(plan0.id, { dealerCode: DEALER, type: "off", reason: "emis_overdue", toldCustomer: true, by: dealerUser?.id ?? null, via: "web" });
    const { otherFinanceDeviceRequests } = await import("@/lib/db/schema");
    await db.update(otherFinanceDeviceRequests).set({ expires_at: new Date(Date.now() - 60_000) }).where(eq(otherFinanceDeviceRequests.id, r5.request.id));
    const expired = await dev.expireRequests();
    console.log("  expired", expired);
    expect(expired >= 1 && (await dev.requireRequest(r5.request.id)).status === "expired", "cron expired the stale request");
    threw = false;
    try { await dev.decideRequest(r5.request.id, { approve: true, by: admin?.id ?? "x" }); } catch (e) { threw = true; console.log("  decide on expired:", (e as Error).message); }
    expect(threw, "expired request cannot be approved");
    const hist = await dev.requestHistory(plan0.id);
    console.log("  history", hist.map((h) => `${h.type}:${h.status}`).join(" "));
    console.log("  queue", j(await dev.queueCounts()));

    step("9. battery alerts cron (dry + real) with alert prefs");
    const cfg = await settings.getDealerConfig(DEALER);
    console.log("  alert prefs", j(settings.alertPrefsOf(cfg)), "reminder settings", j(settings.reminderSettingsOf(cfg)));
    console.log("  alerts dry", j(await alerts.runBatteryAlerts(new Date(), true)));
    console.log("  alerts real", j(await alerts.runBatteryAlerts(new Date(), false)));
    console.log("  alerts again (dedupe)", j(await alerts.runBatteryAlerts(new Date(), false)));

    step("10. customer reminders: switch on for the dealer, run (expect skipped — no DLT ids / no WA chat), dedupe rows");
    await settings.setDealerConfig(DEALER, { customer_reminders: true, reminder_settings: { sms: true, whatsapp: true, kinds: ["due_3d", "due_today", "overdue_1", "overdue_3", "overdue_7", "received"] } }, admin?.id ?? null);
    // make the backdated instalment exactly 7 days overdue for one run, then put it back to 20
    const seven = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
    await db.update(otherFinanceInstallments).set({ due_date: seven }).where(eq(otherFinanceInstallments.id, unpaid.id));
    const rem = await reminders.runCustomerReminders(new Date(), DEALER);
    console.log("  reminders", j(rem));
    const rem2 = await reminders.runCustomerReminders(new Date(), DEALER);
    console.log("  reminders again", j(rem2));
    await db.update(otherFinanceInstallments).set({ due_date: backDue }).where(eq(otherFinanceInstallments.id, unpaid.id));
    const msgs2 = await reminders.customerMessagesFor(plan0.id);
    console.log("  messages", msgs2.map((m) => `${m.kind}/${m.channel}:${m.status}`).join(" "));
    expect(msgs2.some((m) => m.kind === "overdue_7"), "overdue_7 reminder attempt logged");
    expect((rem2.dealers[0]?.sent ?? 0) + (rem2.dealers[0]?.skipped ?? 0) === 0 || rem2.dealers[0]?.considered === rem.dealers[0]?.considered, "second run adds no duplicate rows (dedupe)");
    const dupes = await db.execute(sql`select dedupe_key, count(*) c from other_finance_customer_messages group by dedupe_key having count(*) > 1`);
    expect((dupes as unknown as { rows?: unknown[] }).rows?.length === 0 || (Array.isArray(dupes) && dupes.length === 0), "no duplicate dedupe keys");

    step("11. statements + revenue (GST)");
    const month = statement.monthOf(new Date());
    const st = await statement.buildStatement(DEALER, month, admin?.id ?? null);
    console.log("  statement", j({ month: st.month, lines: st.lines.length, totals: st.totals, opening: st.opening_balance, closing: st.closing_balance }));
    expect(st.totals.gst_pct === prices.gst_pct && st.totals.total === Math.round((st.totals.taxable * (1 + prices.gst_pct / 100)) * 100) / 100, "GST applied to the taxable value");
    const html = statement.statementHtml(st);
    expect(html.includes("<!doctype html>") && html.includes(st.dealer.name), "statement HTML renders");
    console.log("  months", j(await statement.statementMonths(DEALER)));
    const rev = await statement.revenueReport(month);
    console.log("  revenue", j({ month: rev.month, dealers: rev.totals.dealers, totals: rev.totals, first: rev.rows[0] }));
    expect(rev.rows.some((r) => r.dealer_code === DEALER), "revenue report lists the dealer");
    console.log("  runMonthlyStatements", j(await statement.runMonthlyStatements(new Date())));

    step("12. auto-recharge rule (no Razorpay call) + dry cron");
    threw = false;
    try { await auto.saveAutoRecharge(DEALER, { enabled: true, threshold: 500, amount: 10 }); } catch (e) { threw = true; console.log("  too small refused:", (e as Error).message); }
    expect(threw, "amount below recharge_min refused");
    const ar = await auto.saveAutoRecharge(DEALER, { enabled: true, threshold: 500, amount: 2000 });
    console.log("  auto-recharge", j(ar));
    expect(ar.enabled && ar.threshold === 500 && ar.amount === 2000 && ar.status === "none", "rule saved, mandate none");
    console.log("  runAutoRecharge dry", j(await auto.runAutoRecharge(new Date(), true)));
    expect((await auto.runAutoRecharge(new Date(), true)).checked === 0, "nothing fires without a registered mandate");
    const matched = await auto.mandateWebhook({ orderId: "order_e2e_none", customerId: null, tokenId: null, status: "registered" });
    expect(matched === false, "webhook with unknown order ignored");
    await auto.saveAutoRecharge(DEALER, { enabled: false, threshold: 500, amount: 2000 });

    step("13. renewal maths on a copy (pure)");
    const until = access.renewedUntil(plan0.access_until, prices.access_months);
    console.log("  renewed until would be", until.toISOString().slice(0, 10));
  } finally {
    await cleanup();
  }
  console.log("\nE2E PHASE 2/3 OK");
  process.exit(0);
}
main().catch((e) => { console.error("E2E FAILED", e); process.exit(1); });
