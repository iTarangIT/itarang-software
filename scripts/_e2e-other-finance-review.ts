/**
 * Kartik review (10 Dec 2026, E-408) — end-to-end checks through the library
 * on database-1 (sandbox). WRITES to the test dealer ACC-ITARANG-001 and its
 * active file, then restores everything it changed (wallet lines are reversed,
 * plan / dealer columns put back, test payments reversed) unless --keep.
 *
 *   node --import tsx --env-file=.env.local scripts/_e2e-other-finance-review.ts [--keep]
 *
 * Checks:
 *   1. step mode — a check is charged once; a second success costs nothing
 *   2. full-file mode — per-check charge skipped; one fee at Submit, once
 *   3. gates — Submit wording per mode; dispatch covered by the file fee
 *   4. daily plan — 90 instalments, one per day
 *   5. payments — two partial payments on one EMI both listed; duplicate refused
 *      without confirmation, accepted with it
 *   6. collections — week window totals (due / collected / pending) + CSV rows
 */
export {};

const DEALER = process.env.OF_DEALER || "ACC-ITARANG-001";
const KEEP = process.argv.includes("--keep");
let failures = 0;
const check = (name: string, ok: boolean, info?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info !== undefined ? `  ${JSON.stringify(info)}` : ""}`);
};

async function main() {
  const { db } = await import("@/lib/db");
  const { and, eq, inArray } = await import("drizzle-orm");
  const { otherFinancePlans, otherFinanceDealerConfigs, dealerWalletLedger, users } = await import("@/lib/db/schema");
  const settings = await import("@/lib/other-finance/settings");
  const wallet = await import("@/lib/other-finance/wallet");
  const vc = await import("@/lib/other-finance/verification-charge");
  const gate = await import("@/lib/other-finance/kyc-submit-gate");
  const dgate = await import("@/lib/other-finance/dispatch-wallet-gate");
  const schedule = await import("@/lib/other-finance/schedule");
  const payments = await import("@/lib/other-finance/payments");
  const history = await import("@/lib/other-finance/payment-history");
  const { weekWindow, istDate } = await import("@/lib/other-finance/collections-rules");

  const host = new URL(process.env.DATABASE_URL!).hostname.split(".")[0];
  console.log("DB:", host);
  if (host !== "database-1") throw new Error("refusing to run outside database-1 (sandbox)");

  const [plan] = await db.select().from(otherFinancePlans).where(and(eq(otherFinancePlans.dealer_code, DEALER), eq(otherFinancePlans.status, "active"))).limit(1);
  if (!plan) throw new Error(`no active Other/Self Finance file for ${DEALER}`);
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin")).limit(1);
  console.log("file", plan.file_no, "lead", plan.lead_id);

  // Snapshot what we change.
  const [cfgRow] = await db.select().from(otherFinanceDealerConfigs).where(eq(otherFinanceDealerConfigs.dealer_code, DEALER)).limit(1);
  const savedPlan = { charge_mode: plan.charge_mode, verification_charges: plan.verification_charges, full_file_charge_ledger_id: plan.full_file_charge_ledger_id, processing_charge_ledger_id: plan.processing_charge_ledger_id };
  const balance0 = wallet.n((await wallet.getOrCreateDealerWallet(DEALER)).balance);
  const t0 = new Date();
  const createdPayments: string[] = [];

  try {
    // Room in the wallet for the test charges.
    await wallet.postManualCredit({ dealerCode: DEALER, amount: 500, reason: "e2e review test credit", description: "Manual credit (e2e review)", postedBy: admin?.id ?? null });

    console.log("\n── 1. step mode");
    await settings.setDealerConfig(DEALER, { charge_mode: "step", verification_prices: null, full_file_charge: null }, admin?.id ?? null);
    await db.update(otherFinancePlans).set({ charge_mode: "step", verification_charges: {}, full_file_charge_ledger_id: null }).where(eq(otherFinancePlans.id, plan.id));
    const prices = await settings.effectivePrices(DEALER);
    const first = await vc.chargeVerificationOnce(plan.lead_id, "pan", admin?.id ?? null);
    const second = await vc.chargeVerificationOnce(plan.lead_id, "pan", admin?.id ?? null);
    check("PAN charged once at the PAN price", first === prices.verification_prices.pan && second === 0, { first, second });
    const unknown = await vc.chargeVerificationOnce(plan.lead_id, "cibil");
    check("unpriced check type charges nothing", unknown === 0);

    console.log("\n── 2. full-file mode");
    await settings.setDealerConfig(DEALER, { charge_mode: "full_file", full_file_charge: 300 }, admin?.id ?? null);
    await db.update(otherFinancePlans).set({ charge_mode: null, verification_charges: {}, full_file_charge_ledger_id: null, processing_charge_ledger_id: null }).where(eq(otherFinancePlans.id, plan.id));
    const r1 = await vc.freezeModeAndChargeAtSubmit(plan.lead_id, admin?.id ?? null);
    const r2 = await vc.freezeModeAndChargeAtSubmit(plan.lead_id, admin?.id ?? null);
    check("full-file fee taken once at Submit", r1.mode === "full_file" && r1.charged === 300 && r2.charged === 0, { r1, r2 });
    const aadhaar = await vc.chargeVerificationOnce(plan.lead_id, "aadhaar");
    check("no per-check charge on a full-file file", aadhaar === 0);
    const [ff] = await db.select().from(otherFinancePlans).where(eq(otherFinancePlans.id, plan.id)).limit(1);
    check("file marked full-file", vc.isFullFilePlan(ff), { charge_mode: ff.charge_mode });

    console.log("\n── 3. gates");
    const lead = { id: plan.lead_id, dealer_id: DEALER, payment_method: "other_finance" };
    const g = await gate.kycSubmitWalletGate(lead);
    check("Submit gate: full-file already paid", g.applies && g.ok && g.alreadyCharged && g.message.includes("one-time fee"), g.message);
    const dg = await dgate.dispatchWalletGate(lead);
    check("dispatch covered by the file fee", dg.applies && dg.ok && dg.alreadyCharged, dg.message);
    const fin = await gate.kycSubmitWalletGate({ ...lead, payment_method: "finance" });
    check("iTarang Finance lead: no gate", !fin.applies);
    await db.update(otherFinancePlans).set({ charge_mode: null, verification_charges: {}, full_file_charge_ledger_id: null, processing_charge_ledger_id: null }).where(eq(otherFinancePlans.id, plan.id));
    await settings.setDealerConfig(DEALER, { charge_mode: "step" }, admin?.id ?? null);
    const gs = await gate.kycSubmitWalletGate(lead);
    check("Submit gate: step mode itemised", gs.applies && gs.message.includes("Aadhaar") && gs.message.includes("Credit report") && (!!plan.disbursal_charge_ledger_id || gs.message.includes("at dispatch")), gs.message);

    console.log("\n── 4. daily plan");
    const daily = schedule.buildDealerSchedule({ loan: 30000, ratePct: 18, method: "reducing", frequency: "daily", count: 90, firstDue: "2027-01-01" });
    check("90 daily instalments, consecutive days", daily.rows.length === 90 && daily.rows[1].due_date === "2027-01-02" && daily.rows[89].due_date === "2027-03-31", { first: daily.rows[0], last: daily.rows[89].due_date });

    console.log("\n── 5. payments");
    const today = istDate();
    const p1 = await payments.recordPayment(plan.id, { amount: 1000, mode: "cash", paidOn: today, by: admin?.id ?? null, byName: "e2e", channel: "web", note: "e2e partial 1" });
    const id1 = (p1 as { payment?: { id: string } }).payment?.id ?? (p1 as { id?: string }).id;
    if (id1) createdPayments.push(id1);
    const p2 = await payments.recordPayment(plan.id, { amount: 1500, mode: "upi", reference: "E2E-UTR-1", paidOn: today, by: admin?.id ?? null, byName: "e2e", channel: "web", note: "e2e partial 2" });
    const id2 = (p2 as { payment?: { id: string } }).payment?.id ?? (p2 as { id?: string }).id;
    if (id2) createdPayments.push(id2);
    const list = await payments.listPayments(plan.id);
    const byInst = history.paymentsByInstallment(list.filter((p) => !p.reversed_at).map((p) => ({ ...p, paid_on: String(p.paid_on), allocations: (p.allocations as never) ?? null })));
    const instWithBoth = [...byInst.values()].find((txns) => txns.some((t) => t.payment_id === id1) && txns.some((t) => t.payment_id === id2));
    check("both partial payments listed against one EMI", !!instWithBoth, instWithBoth?.map((t) => ({ amount: t.amount })));
    let dupRefused = false;
    try {
      await payments.recordPayment(plan.id, { amount: 1500, mode: "upi", reference: "E2E-UTR-1", paidOn: today, by: admin?.id ?? null, channel: "web" });
    } catch (e) {
      dupRefused = (e as { code?: string }).code === "possible_duplicate";
    }
    check("duplicate refused without confirmation", dupRefused);
    const p3 = await payments.recordPayment(plan.id, { amount: 1500, mode: "upi", reference: "E2E-UTR-1", paidOn: today, by: admin?.id ?? null, channel: "web", confirmDuplicate: true });
    const id3 = (p3 as { payment?: { id: string } }).payment?.id ?? (p3 as { id?: string }).id;
    if (id3) createdPayments.push(id3);
    check("duplicate accepted with confirmation", !!id3);
    const dups = history.duplicateIds((await payments.listPayments(plan.id)).filter((p) => !p.reversed_at).map((p) => ({ ...p, paid_on: String(p.paid_on), allocations: null })));
    check("duplicate flagged in history", !!id3 && dups.has(id3));

    console.log("\n── 6. collections");
    const win = weekWindow(today);
    const col = await payments.collections(DEALER, "week", new Date(), win);
    const s = col.summary as { collected?: number; due?: number; pending?: number };
    check("week totals present, collected ≥ ₹4,000 from this run", (s.collected ?? 0) >= 4000, { window: win, summary: s });
  } finally {
    if (!KEEP) {
      console.log("\n── restore");
      for (const id of createdPayments) {
        try { await payments.reversePayment(plan.id, id, { by: admin?.id ?? null, byName: "e2e", reason: "e2e review clean-up", silent: true }); } catch (e) { console.log("reverse payment", id, (e as Error).message); }
      }
      const lines = await db.select().from(dealerWalletLedger).where(and(eq(dealerWalletLedger.dealer_code, DEALER), inArray(dealerWalletLedger.kind, ["charge", "manual_credit"])));
      for (const l of lines.filter((x) => x.created_at >= t0)) {
        try { await wallet.reverseLedgerLine({ ledgerId: l.id, reason: "e2e review clean-up", postedBy: admin?.id ?? null }); } catch (e) { console.log("reverse line", l.id, (e as Error).message); }
      }
      await db.update(otherFinancePlans).set(savedPlan as never).where(eq(otherFinancePlans.id, plan.id));
      await db
        .update(otherFinanceDealerConfigs)
        .set({ charge_mode: cfgRow?.charge_mode ?? null, full_file_charge: cfgRow?.full_file_charge ?? null, verification_prices: cfgRow?.verification_prices ?? null })
        .where(eq(otherFinanceDealerConfigs.dealer_code, DEALER));
      const balance1 = wallet.n((await wallet.getOrCreateDealerWallet(DEALER)).balance);
      check("wallet balance restored", Math.abs(balance1 - balance0) < 0.01, { before: balance0, after: balance1 });
    }
    console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} FAILED`}`);
    process.exit(failures ? 1 : 0);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
