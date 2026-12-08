/**
 * E-404 — drive the Other Finance WhatsApp console in dry-run mode.
 *
 *   node --import tsx --env-file=.env.local scripts/verify-whatsapp-other-finance.ts <DEALER-WA-PHONE> [--with-lead]
 *
 * <DEALER-WA-PHONE> is an APPROVED dealer's WhatsApp number (digits, e.g.
 * 919876543210). WA_DRY_RUN=1 swaps the Meta adapter for the capture stub,
 * set BEFORE the orchestrator import because getAdapter() caches.
 *
 * Writes: the dealer's WhatsApp session row (state + context) moves as the
 * chat is driven — exactly what a real tap does. With --with-lead it also
 * starts ONE customer lead (New Lead → Other Finance) and leaves it as a
 * draft inside the session (no leads row until consent is in).
 * No wallet money moves and no Razorpay link is created (recharge stops at
 * the amount picker).
 *
 * Asserts:
 *   1. Main menu has the "Other Finance" row (≤10 rows).
 *   2. Other Finance menu opens with the wallet line; ≤10 rows; salesperson rows differ.
 *   3. Wallet shows balance + files left, Recharge button (≤3 buttons).
 *   4. Recharge picker lists 5 amounts; "Other amount" asks for a number; a bad
 *      number is refused; "menu" exits to the main menu.
 *   5. Collections and Instalment files answer (list or empty-state text).
 *   6. (--with-lead) New Lead → mobile → Hot → "Other Finance": the gate either
 *      refuses (dealer not enabled → payment buttons again) or prints the
 *      wallet-cost notice and moves on; the session draft carries other_finance.
 *   Every send obeys Meta caps: ≤3 buttons, ≤10 rows, row titles ≤24 chars.
 */

process.env.WA_DRY_RUN = "1";

type Step = { name: string; ok: boolean; detail: string };
const steps: Step[] = [];
let failed = 0;
function pass(name: string, detail = "") {
  steps.push({ name, ok: true, detail });
  console.log(`  ✔ ${name}${detail ? ` — ${detail}` : ""}`);
}
function fail(name: string, detail = "") {
  steps.push({ name, ok: false, detail });
  failed += 1;
  console.log(`  ✖ ${name}${detail ? ` — ${detail}` : ""}`);
}
function check(cond: boolean, name: string, detail = "") {
  if (cond) pass(name, detail);
  else fail(name, detail);
}

export {};

async function main() {
  const dealerWaPhone = (process.argv[2] || "").replace(/\D/g, "");
  const withLead = process.argv.includes("--with-lead");
  if (!dealerWaPhone) {
    console.error("usage: verify-whatsapp-other-finance.ts <DEALER-WA-PHONE> [--with-lead]");
    process.exit(2);
  }

  const { runTurn } = await import("@/lib/whatsapp/orchestrator");
  const { dryRunSends, dryRunClear } = await import("@/lib/whatsapp/dry-run");
  const { resolveWhatsAppDealer } = await import("@/lib/whatsapp/dealer-identity");
  const { getDealerConfig } = await import("@/lib/other-finance/settings");
  const { walletSummary } = await import("@/lib/other-finance/wallet");

  console.log("DB HOST:", new URL(process.env.DATABASE_URL ?? "http://none").hostname);
  const dealer = await resolveWhatsAppDealer(dealerWaPhone);
  if (!dealer?.dealerCode) {
    console.error("That number does not resolve to an approved/active dealer.");
    process.exit(1);
  }
  const cfg = await getDealerConfig(dealer.dealerCode);
  const wallet = await walletSummary(dealer.dealerCode);
  console.log(`DEALER : ${dealer.dealerCode} (${dealer.dealerName ?? "?"}) · Other Finance ${cfg.enabled ? "ENABLED" : "disabled"} · wallet ₹${wallet.balance}\n`);

  let seq = 0;
  async function send(text: string, type: "interactive" | "text" = "interactive") {
    dryRunClear();
    seq += 1;
    await runTurn({
      providerMessageId: `verify-of-${Date.now()}-${seq}`,
      waPhone: dealerWaPhone,
      type,
      text,
      raw: { synthetic: true },
    } as Parameters<typeof runTurn>[0]);
    const sends = dryRunSends();
    for (const s of sends) {
      if ((s.buttons?.length ?? 0) > 3) fail("Meta cap: ≤3 buttons", `${s.buttons!.length} buttons on "${s.body.slice(0, 40)}"`);
      if ((s.rows?.length ?? 0) > 10) fail("Meta cap: ≤10 rows", `${s.rows!.length} rows on "${s.body.slice(0, 40)}"`);
      for (const r of s.rows ?? []) if (r.title.length > 24) fail("Meta cap: row title ≤24", `"${r.title}"`);
      for (const b of s.buttons ?? []) if (b.title.length > 20) fail("Meta cap: button title ≤20", `"${b.title}"`);
    }
    return sends;
  }
  const last = (sends: readonly { body: string; rows?: unknown[]; buttons?: unknown[] }[]) => sends[sends.length - 1];
  const bodies = (sends: readonly { body: string }[]) => sends.map((s) => s.body).join("\n---\n");

  console.log("1. Main menu");
  let out = await send("menu", "text");
  const menu = out.find((s) => s.rows?.some((r) => r.id === "menu_other_finance"));
  check(!!menu, "main menu has the Other Finance row", menu ? `${menu.rows!.length} rows` : bodies(out).slice(0, 200));

  console.log("2. Other Finance menu");
  out = await send("menu_other_finance");
  const ofMenu = last(out);
  if (!cfg.enabled) {
    check(/isn't switched on/.test(bodies(out)), "disabled dealer gets the 'not switched on' text", bodies(out).slice(0, 120));
    console.log("\nDealer is not enabled for Other Finance — enable it (Admin → Other Finance) to test the rest. Stopping here.");
    summary();
    return;
  }
  check(/Wallet:/.test(ofMenu?.body ?? "") && (ofMenu?.rows?.length ?? 0) >= 4, "menu shows the wallet line + rows", `${ofMenu?.rows?.length ?? 0} rows`);

  console.log("3. Wallet");
  out = await send("of_wallet");
  const w = last(out);
  check(/Balance:/.test(w?.body ?? "") && /file/.test(w?.body ?? ""), "wallet shows balance + files left", w?.body.split("\n")[2] ?? "");
  check((w?.buttons as { id: string }[] | undefined)?.some((b) => b.id === "of_recharge") ?? false, "Recharge button present");

  console.log("4. Recharge picker");
  out = await send("of_recharge");
  const rp = last(out);
  check((rp?.rows?.length ?? 0) === 5, "5 recharge amounts offered", `${rp?.rows?.length ?? 0} rows`);
  out = await send("rchg_other");
  check(/amount only/.test(bodies(out)), "Other amount asks for a number");
  out = await send("abc", "text");
  check(/doesn't look like an amount/.test(bodies(out)), "bad number refused");
  out = await send("menu", "text");
  check(out.some((s) => s.rows?.some((r) => r.id === "menu_new_lead")), "'menu' exits to the main menu");

  console.log("5. Collections + files");
  await send("menu_other_finance");
  out = await send("of_collect");
  check(/Collections|Nothing due/.test(bodies(out)), "collections answers", bodies(out).split("\n")[0]);
  await send("menu_other_finance");
  out = await send("of_files");
  check(/Instalment files|No Other\/Self Finance files|No Other Finance files/.test(bodies(out)), "instalment files answers", bodies(out).split("\n")[0]);
  await send("menu", "text");

  console.log("5b. Battery Monitoring + Device requests (Phase 2)");
  out = await send("menu_other_finance");
  const ofMenu2 = last(out);
  check(!!ofMenu2.rows?.some((r) => (r as { id: string }).id === "of_batt") && !!ofMenu2.rows?.some((r) => (r as { id: string }).id === "of_devreq"), "menu has Battery Monitoring + Device requests rows", `${ofMenu2.rows?.length} rows`);
  out = await send("of_batt");
  check(/Battery Monitoring|No batteries to monitor/.test(bodies(out)), "battery monitoring answers", bodies(out).split("\n")[0]);
  const battList = out.find((s) => s.rows?.some((r) => (r as { id: string }).id.startsWith("ofb_")));
  if (battList) {
    const first = (battList.rows as Array<{ id: string }>).find((r) => r.id.startsWith("ofb_"))!;
    out = await send(first.id);
    const b = bodies(out);
    check(/Charge:.*Health:/.test(b) && /Last seen:/.test(b) && /Power:/.test(b), "battery card shows charge · health · last seen · power", b.split("\n")[0]);
    check(/EMI:/.test(b), "battery card shows the EMI line");
    const devBtn = last(out).buttons?.find((x) => /^ofdoff_|^ofdon_/.test((x as { id: string }).id)) as { id: string; title: string } | undefined;
    if (devBtn) {
      out = await send(devBtn.id);
      const b2 = bodies(out);
      check(/Request switch-(off|on)/.test(b2) || /⚠️/.test(b2), "switch request asks for a reason (or explains why not)", b2.split("\n")[0]);
      if (/Request switch-off/.test(b2)) {
        out = await send("dr_emis_overdue");
        check(/have you asked/.test(bodies(out)), "switch-off asks the told-customer question");
        out = await send("dev_no");
        check(/Nothing was sent/.test(bodies(out)), "“Not yet” sends nothing");
      }
    } else console.log("  (no switch button on this battery — not overdue / no device; skipped)");
  }
  await send("menu", "text");
  await send("menu_other_finance");
  out = await send("of_devreq");
  check(/Device requests|No device requests/.test(bodies(out)), "device requests answers", bodies(out).split("\n")[0]);
  await send("menu", "text");

  if (withLead) {
    console.log("6. New Lead → Other Finance gate");
    const custMobile = `98${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
    await send("menu_new_lead");
    await send(custMobile, "text");
    await send("interest_hot");
    out = await send("pay_other");
    const b = bodies(out);
    check(/Other\/Self Finance|Other Finance/.test(b), "gate replied", b.split("\n")[0]);
    check(/from your wallet|isn't switched on/.test(b), "gate states the wallet cost or the refusal");
    // The console keeps the lead as a draft in the session until consent is
    // in (finalizeLead writes the leads row), so the draft is what to check.
    const { db } = await import("@/lib/db");
    const { whatsappOnboardingSessions } = await import("@/lib/db/schema");
    const { eq } = await import("drizzle-orm");
    const [sess] = await db.select({ state: whatsappOnboardingSessions.current_state, context: whatsappOnboardingSessions.context }).from(whatsappOnboardingSessions).where(eq(whatsappOnboardingSessions.wa_phone, dealerWaPhone)).limit(1);
    const draft = (sess?.context as { lead?: { paymentMethod?: string; mobile?: string } } | null)?.lead;
    check(draft?.paymentMethod === "other_finance", "draft lead carries payment_method other_finance", `state ${sess?.state} · mobile ${draft?.mobile ?? "?"}`);
    await send("menu", "text");
  }

  summary();
}

function summary() {
  console.log(`\n${steps.length - failed}/${steps.length} checks passed${failed ? ` — ${failed} FAILED` : ""}`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
