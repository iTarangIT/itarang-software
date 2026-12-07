/**
 * Read-only check of the WhatsApp adoption report against a real database.
 *
 *   node --import tsx --env-file=.env.local scripts/verify-wa-adoption.ts [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--who all]
 *
 * Imports the real loader (src/lib/adoption/waAdoptionStore.ts) instead of
 * restating its SQL, prints the per-person totals and the Employee × Date
 * rows with the first questions, then the 9 PM digest's figures for `to`.
 * Nothing is written.
 */

import { loadWaAdoptionReport, normalizeFilters } from "@/lib/adoption/waAdoptionStore";
import { CHANNEL_LABEL, ENGAGEMENT_LABEL, istDayOf, istTimeOf, minutesText } from "@/lib/adoption/waAdoptionRules";
import { waAdoptionDailyDigest } from "@/lib/digests/kinds/wa-adoption-daily";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const today = istDayOf(new Date());
  const f = normalizeFilters({ from: arg("from"), to: arg("to"), who: arg("who") === "all" ? "all" : "employees", channel: "all" }, today);
  console.log(`DB host: ${new URL(process.env.DATABASE_URL ?? "postgres://x@unknown/x").hostname.split(".")[0]}`);
  console.log(`Range ${f.from} → ${f.to} (IST), ${f.who}\n`);

  const r = await loadWaAdoptionReport(f);
  const t = r.totals;
  console.log(`People used ${t.peopleUsed} (set up: ${t.expectedUsed}/${t.peopleExpected}) · sessions ${t.sessions} · time ${minutesText(t.minutes)} · questions ${t.questions} · taps ${t.taps} · uploads ${t.media} · tool calls ${t.toolCalls} · actions ${t.actions}`);
  console.log(`Employee-days: active ${t.activeDays}, opened ${t.openedDays}, pushed-only ${t.pushedDays}`);
  console.log(`By number: assistant ${r.byChannel.assistant.people} people / ${r.byChannel.assistant.sessions} sessions; onboarding ${r.byChannel.onboarding.people} people / ${r.byChannel.onboarding.sessions} sessions\n`);

  console.log("PEOPLE");
  for (const p of r.people) {
    console.log(`  ${p.name.padEnd(28)} ${(p.role ?? "").padEnd(18)} ${p.channels.map((c) => CHANNEL_LABEL[c]).join("+").padEnd(40)} days ${String(p.daysUsed).padStart(2)}/${r.range.days}  active ${String(p.daysActive).padStart(2)}  sess ${String(p.sessions).padStart(3)}  ${minutesText(p.minutes).padStart(10)}  q ${String(p.questions).padStart(3)}  taps ${String(p.taps).padStart(3)}  up ${String(p.media).padStart(3)}${p.expected ? "" : "  (not set up)"}${p.daysUsed === 0 ? "  ← no usage" : ""}`);
  }

  console.log("\nEMPLOYEE × DATE (newest first, first 40 rows)");
  for (const d of r.days.slice(0, 40)) {
    console.log(`  ${d.day}  ${d.name.padEnd(24)} ${CHANNEL_LABEL[d.channel].padEnd(20)} sess ${d.sessions}  ${minutesText(d.minutes).padStart(9)}  in ${String(d.inbound).padStart(3)} out ${String(d.outbound).padStart(3)}  q ${String(d.questions.length).padStart(2)}  taps ${String(d.taps).padStart(2)}  up ${String(d.media).padStart(2)}  tools ${d.toolCalls}  ${ENGAGEMENT_LABEL[d.engagement]}`);
    for (const q of d.questions.slice(0, 3)) console.log(`      ${istTimeOf(q.at)} ${q.kind === "voice" ? "🎤 " : ""}${q.text.slice(0, 110)}`);
    if (d.questions.length > 3) console.log(`      … +${d.questions.length - 3} more`);
  }

  console.log(`\nDIGEST (${waAdoptionDailyDigest.id}) for ${f.to}`);
  const fig = await waAdoptionDailyDigest.collect(f.to);
  console.log(`  ok=${fig.ok}${fig.error ? ` error=${fig.error}` : ""}`);
  for (const h of fig.figures.headline ?? []) console.log(`  ${h}`);
  for (const a of fig.figures.activity) console.log(`  ${a.indent ? "   " : ""}${a.label}: ${a.display ?? a.value}`);
  for (const b of fig.figures.backlog) console.log(`  [backlog] ${b.label}: ${b.value}`);
  for (const tb of fig.figures.tables ?? []) {
    console.log(`  TABLE ${tb.title} (${tb.rows.length} rows)`);
    for (const row of tb.rows.slice(0, 12)) console.log(`    ${row.join(" | ")}`);
  }
  const det = await waAdoptionDailyDigest.collectDetail(f.to);
  console.log(`  detail ok=${det.ok} questions=${det.detail.questions?.length ?? 0}`);
  process.exit(0);
}

main().catch((err) => {
  console.error("Fatal:", err instanceof Error ? err.message : err);
  process.exit(1);
});
