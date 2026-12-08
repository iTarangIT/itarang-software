/**
 * E-404 end-to-end on database-1 through the library (no HTTP):
 * enable dealer → open file (wallet empty → waiting_wallet) → manual credit →
 * auto advance → credit report → decide (approve with condition) → plan (floor
 * enforced) → dev OTP → dispatch → partial EMI → reverse → ledger check.
 * Writes to the sandbox dealer ACC-ITARANG-001 only.
 */
const DEALER = process.env.OF_DEALER || "ACC-ITARANG-001";
const LEAD_REF = process.env.OF_LEAD_REF || "#IT-2026-0087550";
const step = (n: string) => console.log(`\n── ${n}`);
const j = (v: unknown) => JSON.stringify(v, (_k, x) => (x instanceof Date ? x.toISOString() : x), 0);

export {};

async function main() {
  const { db } = await import("@/lib/db");
  const { eq } = await import("drizzle-orm");
  const { leads, users } = await import("@/lib/db/schema");
  const settings = await import("@/lib/other-finance/settings");
  const wallet = await import("@/lib/other-finance/wallet");
  const files = await import("@/lib/other-finance/files");
  const credit = await import("@/lib/other-finance/credit-report");
  const decision = await import("@/lib/other-finance/decision");
  const plan = await import("@/lib/other-finance/plan");
  const payments = await import("@/lib/other-finance/payments");
  const views = await import("@/lib/other-finance/views");

  console.log("DB HOST:", new URL(process.env.DATABASE_URL!).hostname);
  const [lead] = await db.select({ id: leads.id, name: leads.full_name, pm: leads.payment_method, kyc: leads.kyc_status, phone: leads.phone, mobile: leads.mobile }).from(leads).where(eq(leads.reference_id, LEAD_REF)).limit(1);
  if (!lead) throw new Error("lead not found " + LEAD_REF);
  const [dealerUser] = await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.email, "dealer@itarang.com")).limit(1);
  const [admin] = await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.role, "admin")).limit(1);
  console.log("lead", j(lead), "\ndealerUser", j(dealerUser), "\nadmin", j(admin));

  step("1. enable dealer, auto credit report ON, wallet summary");
  await settings.setDealerConfig(DEALER, { enabled: true, auto_credit_report: true }, admin?.id ?? null);
  const prices = await settings.effectivePrices(DEALER);
  console.log("prices", j(prices));
  console.log("wallet before", j(await wallet.walletSummary(DEALER)));

  step("2. open file (web)");
  const existing = await files.getPlanByLead(lead.id);
  if (existing) console.log("file already exists", existing.file_no, existing.status);
  const p0 = existing ?? (await files.openFile({ leadId: lead.id, dealerCode: DEALER, channel: "web", createdBy: dealerUser?.id ?? null }));
  console.log("file", p0.file_no, "status", p0.status);

  step("3. advance (consent trigger) with empty wallet → expect waiting_wallet");
  const adv = await files.advanceFile(p0.id, { trigger: "consent" });
  console.log("advance →", j(adv));
  let detail = await views.fileDetail(p0.id);
  console.log("status", detail.file.status, "blockers", j(detail.blockers), "docs", detail.doc_results.map((d) => `${d.doc_type}:${d.status}`).join(" "));

  step("4. manual credit ₹200 → advanceWaitingFiles → report should run (auto)");
  const credited = await wallet.postManualCredit({ dealerCode: DEALER, amount: 200, reason: "e2e test credit", description: "Manual credit (e2e)", postedBy: admin?.id ?? null });
  console.log("credit line", j({ id: (credited as { id?: string }).id ?? credited, }));
  const advs = await files.advanceWaitingFiles(DEALER);
  console.log("advanceWaitingFiles →", j(advs));
  detail = await views.fileDetail(p0.id);
  console.log("status", detail.file.status, "verification", j({ mode: detail.verification?.credit_report_mode, st: detail.verification?.credit_report_status, score: detail.verification?.credit_score, runs: detail.verification?.credit_report_runs, err: detail.verification?.credit_report_error }));
  console.log("wallet after report", j(await wallet.walletSummary(DEALER)));

  if (detail.file.status !== "needs_decision" && detail.file.status !== "approved") {
    step("4b. manual run (admin button) to see the blocker / result");
    const r = await credit.runCreditReport(p0.id, { by: admin?.id ?? null, byName: admin?.name, mode: "manual", reason: "e2e manual run" });
    console.log("manual run →", j(r));
    detail = await views.fileDetail(p0.id);
    console.log("status", detail.file.status, "blockers", j(detail.blockers));
  }

  step("5. decide: approve with condition (min down 30%, max tenure 12)");
  if (["needs_decision", "report_pending"].includes(detail.file.status)) {
    const d = await decision.decideFile(p0.id, { decision: "approved_with_condition", condition: { text: "Min 30% down, max 12 months", min_down_pct: 30, max_tenure: 12 }, reason: "e2e", by: admin?.id ?? null, byName: admin?.name });
    console.log("decided →", j({ status: (d as { plan?: { status?: string }; status?: string } | null)?.plan?.status ?? (d as { status?: string } | null)?.status ?? d }));
  } else console.log("skip decide; status", detail.file.status);
  detail = await views.fileDetail(p0.id);
  console.log("status", detail.file.status, "condition", j(detail.condition));

  step("6. plan: floor violation then valid plan");
  const { listDealerBatteries } = await import("@/lib/inventory/dealer-stock");
  const avail = await listDealerBatteries({ dealerId: DEALER });
  console.log("stock available", avail.length, j(avail.slice(0, 2)));
  const serial = avail[0]?.serial_number;
  if (detail.file.status === "approved" && serial) {
    try {
      await plan.savePlan(p0.id, { battery_serial: serial, selling_price: 120000, down_payment: 10000, tenure_months: 18, interest_pct: 18 }, dealerUser?.id ?? null);
      console.log("UNEXPECTED: floor violation accepted");
    } catch (e) { console.log("floor rejected as expected →", (e as Error).message); }
    const saved = await plan.savePlan(p0.id, { battery_serial: serial, selling_price: 120000, down_payment: 36000, tenure_months: 12, interest_pct: 18 }, dealerUser?.id ?? null);
    console.log("saved plan", j({ loan: saved.plan.loan_amount, emi: saved.plan.emi, first_due: saved.plan.first_due_date, rows: saved.preview.schedule.rows.length, total: saved.preview.schedule.total_payable }));

    step("7. OTP (dev path)");
    const otp = await plan.sendPlanOtp(p0.id);
    console.log("otp →", j(otp));
    if (otp.ok && (otp as { devOtp?: string }).devOtp) {
      const bad = await plan.confirmPlanOtp(p0.id, "000000", dealerUser?.id ?? null);
      console.log("wrong code →", j(bad));
      const good = await plan.confirmPlanOtp(p0.id, (otp as { devOtp?: string }).devOtp!, dealerUser?.id ?? null);
      console.log("right code →", j(good));
    } else console.log("no dev OTP available (NODE_ENV or SMS configured) — stopping before dispatch");

    const after = await files.requirePlan(p0.id);
    if (after.otp_verified_at) {
      step("8. dispatch with down payment cash");
      try {
        const disp = await plan.dispatchPlan(p0.id, { by: dealerUser!.id, byName: dealerUser?.name, channel: "web", downPayment: { amount: 36000, mode: "cash" } });
        console.log("dispatched →", j({ status: disp.plan.status, installments: disp.installments, charged: disp.charged, access_until: disp.access_until, warranty: disp.warranty_id }));
      } catch (e) { console.log("dispatch FAILED →", (e as Error).message); }
      detail = await views.fileDetail(p0.id);
      console.log("status", detail.file.status, "progress", j(detail.file.progress), "wallet", j(await wallet.walletSummary(DEALER)));
    }
  } else console.log("skip plan; status", detail.file.status, "serial", serial);

  if ((await files.requirePlan(p0.id)).status === "active") {
    step("9. partial EMI ₹5,000 → oldest-first; then ₹8,000 → reverse the first");
    const prev = await payments.previewAllocation(p0.id, 5000);
    console.log("preview", j(prev));
    const pay1 = await payments.recordPayment(p0.id, { amount: 5000, mode: "upi", reference: "E2E-UPI-1", by: dealerUser?.id ?? null, byName: dealerUser?.name, channel: "web" });
    console.log("pay1", j({ id: pay1.payment.id, alloc: pay1.allocation.summary, outstanding: pay1.allocation.outstanding_after, closed: pay1.closed }));
    const pay2 = await payments.recordPayment(p0.id, { amount: 8000, mode: "cash", by: dealerUser?.id ?? null, byName: dealerUser?.name, channel: "whatsapp" });
    console.log("pay2", j({ id: pay2.payment.id, alloc: pay2.allocation.summary, outstanding: pay2.allocation.outstanding_after }));
    const rev = await payments.reversePayment(p0.id, pay1.payment.id, { by: admin?.id ?? null, byName: admin?.name, reason: "e2e reversal" });
    console.log("reversed pay1 →", j(rev));
    detail = await views.fileDetail(p0.id);
    console.log("schedule", detail.schedule.slice(0, 3).map((r) => `${r.seq}:${r.aged.label}:${r.aged.remaining}`).join(" | "));
    console.log("progress", j(detail.file.progress));
    console.log("ledger", detail.ledger.map((l) => `${l.kind}/${l.charge_type ?? "-"} ${l.amount}`).join(" ; "));
  }

  step("10. dealer summary + collections + emi book + digest");
  const sum = await views.dealerSummary(DEALER);
  console.log("tiles", j(sum.tiles), "wallet", j({ balance: sum.wallet.balance, files_left: sum.wallet.files_left, low: sum.wallet.low }));
  console.log("collections week", j((await payments.collections(DEALER, "week")).totals), "overdue", j((await payments.collections(DEALER, "overdue")).totals));
  console.log("emiBook", (await payments.emiBook({ dealerCode: DEALER })).length, "rows");
  console.log("digest", j(await payments.dueDigest(DEALER)));
  process.exit(0);
}
main().catch((e) => { console.error("E2E FAILED", e); process.exit(1); });
