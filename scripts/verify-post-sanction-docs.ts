/**
 * E-399 — post-sanction documents, end to end against a real (sandbox) database.
 *
 *   node --import tsx --env-file=.env.local scripts/verify-post-sanction-docs.ts \
 *     <SANCTIONED-LEAD-ID> <SALESPERSON-USER-ID> --i-understand-this-mutates
 *
 * THIS SCRIPT MUTATES (sandbox only — it refuses database-2). It adds, for the
 * run only: a lead_dealer_reviews row naming the salesperson as the file's
 * initiator, a whatsapp_operators row giving them a fake WhatsApp number, the
 * uploaded lead_post_sanction_docs rows and the notification rows — and
 * removes all of them at the end. WhatsApp runs in dry-run (WA_DRY_RUN=1, a
 * 1×1 PNG fixture for media) and every email is captured in memory (nodemailer
 * patched, AgentMail off), so no real person is messaged. Uploaded objects stay
 * in sandbox storage (tiny).
 *
 * Covers: access rules on real rows; the sanction ask (bell + email + WhatsApp
 * button to dealer and salesperson); a web upload by the dealer (bell / email
 * to iTarang + salesperson + lender, WhatsApp to the salesperson, nothing back
 * to the dealer); the salesperson's WhatsApp upload from their operator hub
 * (ps_start → Invoice → file → Done → notices); list summary; remove rules.
 */
process.env.WA_DRY_RUN = "1";
process.env.WA_DRY_RUN_MEDIA_FIXTURE = "1";
delete process.env.AGENTMAIL_API_KEY;
delete process.env.AGENTMAIL_INBOX;
process.env.SMTP_HOST = "127.0.0.1";
process.env.SMTP_PORT = "2526";
process.env.SMTP_USER = "verify";
process.env.SMTP_PASS = "verify";

const FAKE_WA = "919999900417";
let failed = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  if (!cond) failed += 1;
  console.log(`  ${cond ? "✔" : "✖"} ${name}${detail ? ` — ${detail}` : ""}`);
};

async function main() {
  const [leadId, spUserId] = process.argv.slice(2);
  if (!leadId || !spUserId || !process.argv.includes("--i-understand-this-mutates")) {
    console.error("usage: verify-post-sanction-docs.ts <LEAD-ID> <SALESPERSON-USER-ID> --i-understand-this-mutates");
    process.exit(2);
  }
  const host = new URL(process.env.DATABASE_URL ?? "http://none").hostname;
  if (!host.startsWith("database-1.")) {
    console.error(`refusing: DATABASE_URL is ${host.split(".")[0]}, not database-1 (sandbox)`);
    process.exit(2);
  }

  // Capture every email instead of sending it.
  const mails: { to: string[]; subject: string }[] = [];
  const nodemailer = (await import("nodemailer")).default as unknown as { createTransport: unknown };
  nodemailer.createTransport = () => ({
    sendMail: async (m: { to: string | string[]; subject: string }) => {
      mails.push({ to: ([] as string[]).concat(m.to), subject: m.subject });
      return { messageId: "verify", accepted: ([] as string[]).concat(m.to), rejected: [] };
    },
    verify: async () => true,
  });

  const { db } = await import("@/lib/db");
  const { and, eq, inArray, sql } = await import("drizzle-orm");
  const s = await import("@/lib/db/schema");
  const psd = await import("@/lib/leads/post-sanction-docs");
  const { runTurn } = await import("@/lib/whatsapp/orchestrator");
  const { dryRunSends, dryRunClear } = await import("@/lib/whatsapp/dry-run");
  const { leadActionId } = await import("@/lib/whatsapp/leadActionButton");

  const [lead] = await db.select().from(s.leads).where(eq(s.leads.id, leadId)).limit(1);
  if (!lead?.dealer_id) throw new Error("lead not found / no dealer");
  const [dealerUser] = await db
    .select({ id: s.users.id, role: s.users.role, name: s.users.name, email: s.users.email, dealer_id: s.users.dealer_id })
    .from(s.users)
    .where(and(eq(s.users.dealer_id, lead.dealer_id), eq(s.users.is_active, true)))
    .limit(1);
  const [sp] = await db
    .select({ id: s.users.id, role: s.users.role, name: s.users.name, email: s.users.email })
    .from(s.users)
    .where(eq(s.users.id, spUserId))
    .limit(1);
  const [otherAsm] = await db
    .select({ id: s.users.id, role: s.users.role, name: s.users.name })
    .from(s.users)
    .where(and(eq(s.users.role, "asm"), sql`${s.users.id}::text <> ${spUserId}`))
    .limit(1);
  const [admin] = await db
    .select({ id: s.users.id, role: s.users.role, name: s.users.name })
    .from(s.users)
    .where(and(eq(s.users.role, "admin"), eq(s.users.is_active, true)))
    .limit(1);
  const [assign] = await db
    .select({ tenant_id: s.nbfcLeadAssignments.tenant_id })
    .from(s.nbfcLeadAssignments)
    .where(and(eq(s.nbfcLeadAssignments.lead_id, leadId), eq(s.nbfcLeadAssignments.status, "selected")))
    .limit(1);
  const [nbfcSeat] = assign
    ? await db
        .select({ id: s.users.id, role: s.users.role, name: s.users.name })
        .from(s.nbfcUsers)
        .innerJoin(s.users, eq(s.users.id, s.nbfcUsers.user_id))
        .where(and(eq(s.nbfcUsers.tenant_id, assign.tenant_id), eq(s.users.role, "nbfc_partner")))
        .limit(1)
    : [];
  if (!dealerUser || !sp) throw new Error("dealer login / salesperson not found");
  console.log(`DB ${host.split(".")[0]} · lead ${leadId} (${lead.kyc_status}) · dealer ${dealerUser.name} · salesperson ${sp.name}\n`);

  const started = new Date().toISOString();
  const [review] = await db
    .insert(s.leadDealerReviews)
    .values({
      lead_id: leadId,
      dealer_id: lead.dealer_id,
      reason_kind: "single_owned",
      channel: "whatsapp",
      initiated_by_user_id: sp.id,
      initiated_by_name: sp.name,
      initiator_wa_phone: FAKE_WA,
      status: "approved",
    })
    .returning({ id: s.leadDealerReviews.id });
  const [op] = await db
    .insert(s.whatsappOperators)
    .values({ wa_phone: FAKE_WA, display_name: `${sp.name} (verify)`, user_id: sp.id, notes: "verify-post-sanction-docs" })
    .returning({ id: s.whatsappOperators.id });

  const notifRows = async (type: string) =>
    db
      .select({ user_id: s.notifications.user_id })
      .from(s.notifications)
      .where(and(eq(s.notifications.lead_id, leadId), eq(s.notifications.type, type), sql`${s.notifications.created_at} >= ${started}`));

  try {
    // 1. Facts + access on real rows
    console.log("1. Who may do what");
    const facts = (await psd.postSanctionFacts(leadId))!;
    ok("file counts as sanctioned", facts.sanctioned, String(lead.kyc_status));
    ok("salesperson recognised from the dealer check", facts.salespersonIds.includes(sp.id));
    ok("sanctioning lender found", facts.lenderTenantIds.length > 0, facts.lenderTenantIds.join(","));
    ok("dealer → upload", (await psd.postSanctionAccessFor(dealerUser, facts)) === "upload");
    ok("salesperson who sent it → upload", (await psd.postSanctionAccessFor(sp, facts)) === "upload");
    if (otherAsm) ok("another ASM → none", (await psd.postSanctionAccessFor(otherAsm, facts)) === "none");
    if (admin) ok("admin → manage", (await psd.postSanctionAccessFor(admin, facts)) === "manage");
    if (nbfcSeat) ok("lender seat → view", (await psd.postSanctionAccessFor(nbfcSeat, facts)) === "view");

    let seq = 0;
    const turn = async (ev: Record<string, unknown>) => {
      dryRunClear();
      seq += 1;
      await runTurn({ providerMessageId: `verify-psd-${Date.now()}-${seq}`, waPhone: FAKE_WA, raw: { synthetic: true }, ...ev } as never);
      return dryRunSends();
    };
    const state = async () => {
      const [x] = await db
        .select({ st: s.whatsappOnboardingSessions.current_state })
        .from(s.whatsappOnboardingSessions)
        .where(eq(s.whatsappOnboardingSessions.wa_phone, FAKE_WA))
        .orderBy(sql`${s.whatsappOnboardingSessions.updated_at} DESC`)
        .limit(1);
      return x?.st ?? "(none)";
    };
    // The salesperson's operator hub exists before the sanction (as in real life).
    await turn({ type: "text", text: "hi" });

    // 2. The sanction ask
    console.log("\n2. On sanction: ask dealer + salesperson");
    dryRunClear();
    mails.length = 0;
    await psd.requestPostSanctionDocs(leadId, "Verify Lender");
    const asked = (await notifRows("loan.post_sanction_docs_requested")).map((r) => r.user_id);
    ok("bell → dealer", asked.includes(dealerUser.id));
    ok("bell → salesperson", asked.includes(sp.id));
    ok("email → dealer", mails.some((m) => dealerUser.email && m.to.includes(dealerUser.email)), `${mails.length} mail(s)`);
    ok("email → salesperson", !sp.email || mails.some((m) => m.to.includes(sp.email!)));
    const askWa = dryRunSends().filter((x) => (x.buttons ?? []).some((b) => b.id === leadActionId("ps_start", leadId)));
    ok("WhatsApp with Upload button → salesperson", askWa.some((x) => x.to === FAKE_WA), askWa.map((x) => x.to).join(","));
    ok("WhatsApp with Upload button → dealer chat (if any)", askWa.length >= 1);

    // 3. Web upload by the dealer
    console.log("\n3. Dealer uploads on the web (Step 5)");
    dryRunClear();
    mails.length = 0;
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const saved = await psd.addPostSanctionFiles({
      facts,
      user: dealerUser,
      docType: "installation_photo",
      files: [{ buffer: png, name: "install-1.png", mimeType: "image/png" }],
      channel: "web",
    });
    await psd.announcePostSanctionUpload({ facts, user: dealerUser, docs: saved, channel: "web" });
    ok("row saved", saved.length === 1 && saved[0].channel === "web");
    const up = (await notifRows("loan.post_sanction_docs_uploaded")).map((r) => r.user_id);
    ok("bell → salesperson", up.includes(sp.id));
    ok("bell → admin", !admin || up.includes(admin.id));
    ok("bell → lender", !nbfcSeat || up.includes(nbfcSeat.id));
    ok("no bell back to the dealer who uploaded", !up.includes(dealerUser.id));
    ok("email sent", mails.length > 0, `${mails.length} mail(s): ${mails.map((m) => m.subject).join(" | ").slice(0, 80)}`);
    ok("WhatsApp notice → salesperson", dryRunSends().some((x) => x.to === FAKE_WA && /uploaded/i.test(x.body)));

    // 4. Salesperson uploads the invoice from their WhatsApp hub
    console.log("\n4. Salesperson uploads the invoice on WhatsApp");
    let out = await turn({ type: "interactive", text: leadActionId("ps_start", leadId) });
    ok("tap Upload docs → asks what it is", (await state()) === "DC_PSD_TYPE", out.map((x) => x.body.slice(0, 50)).join(" | "));
    out = await turn({ type: "interactive", text: "psd_invoice" });
    ok("pick Invoice → waits for the file", (await state()) === "DC_PSD_WAIT");
    dryRunClear();
    mails.length = 0;
    out = await turn({ type: "image", mediaProviderId: "fixture", mimeType: "image/png" });
    ok("file acknowledged", out.some((x) => /Got it/.test(x.body)), out.map((x) => x.body.slice(0, 60)).join(" | "));
    out = await turn({ type: "interactive", text: "docs_done" });
    const done = out.map((x) => x.body).join(" | ");
    ok("Done → summary; required docs complete", /All required documents are in/.test(done), done.slice(0, 160));
    const rows = await psd.listPostSanctionDocs(leadId);
    const inv = rows.find((r) => r.doc_type === "invoice");
    ok("invoice row by the salesperson via WhatsApp", !!inv && inv.uploaded_by === sp.id && inv.channel === "whatsapp");
    const up2 = (await notifRows("loan.post_sanction_docs_uploaded")).map((r) => r.user_id);
    ok("bell → dealer after salesperson upload", up2.includes(dealerUser.id));
    ok("hub back on the operator menu", (await state()) === "OP_MENU", await state());

    // 5. Remove rules
    console.log("\n5. Remove");
    const access = await psd.postSanctionAccessFor(dealerUser, facts);
    let refused = false;
    try {
      await psd.removePostSanctionDoc({ leadId, docId: inv!.id, user: dealerUser, access });
    } catch {
      refused = true;
    }
    ok("dealer cannot remove the salesperson's file", refused);
    await psd.removePostSanctionDoc({ leadId, docId: saved[0].id, user: dealerUser, access });
    ok("dealer removes own file", !(await psd.listPostSanctionDocs(leadId)).some((r) => r.id === saved[0].id));
  } finally {
    // Clean-up: everything this run added.
    await db.execute(sql`DELETE FROM lead_post_sanction_docs WHERE lead_id = ${leadId} AND created_at >= ${started}`);
    await db.execute(
      sql`DELETE FROM notifications WHERE lead_id = ${leadId} AND created_at >= ${started} AND type LIKE 'loan.post_sanction%'`,
    );
    await db.execute(
      sql`DELETE FROM whatsapp_messages WHERE session_id IN (SELECT id FROM whatsapp_onboarding_sessions WHERE wa_phone = ${FAKE_WA})`,
    );
    await db.delete(s.whatsappOnboardingSessions).where(eq(s.whatsappOnboardingSessions.wa_phone, FAKE_WA));
    // The sanction push parks the lead in the dealer chat's Save Drafts — undo that.
    await db.execute(
      sql`UPDATE whatsapp_onboarding_sessions SET context = context #- ${`{parked,${leadId}}`}::text[]
          WHERE context -> 'parked' ? ${leadId}`,
    );
    if (op) await db.delete(s.whatsappOperators).where(eq(s.whatsappOperators.id, op.id));
    if (review) await db.delete(s.leadDealerReviews).where(inArray(s.leadDealerReviews.id, [review.id]));
    console.log("\ncleaned up test rows");
  }
  console.log(failed ? `\n${failed} check(s) FAILED` : "\nall checks passed");
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

export {};
