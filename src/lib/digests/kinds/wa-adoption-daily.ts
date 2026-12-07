/**
 * WhatsApp adoption — the daily mail (7 Dec 2026, "WhatsApp Assistant –
 * Adoption Report", owner Rushikesh).
 *
 * Every evening at 21:00 IST: who used the two company WhatsApp numbers TODAY
 * (the AI Assistant number and the Onboarding number), per employee —
 * sessions, time spent, questions asked, button taps, uploads — and who is set
 * up to use them but did not. The `detailed` format lists every question with
 * its time. Same numbers as /admin/adoption/whatsapp; the rules are in
 * src/lib/adoption/waAdoptionRules.ts.
 *
 * Goes to the CEO, the sales heads, the business head and the admins
 * (resolved at send time), plus anyone added on the settings screen.
 *
 * `db`-touching code is imported inside the functions — listing the registry
 * must not require DATABASE_URL (see kyc-review.ts).
 */

import type { DigestDetail, DigestFigures, DigestKindDescriptor, DigestSection, DigestTable } from "../types";

const SECTIONS: DigestSection[] = [
  { key: "summary", label: "Day totals", hint: "Employees who used it, sessions, total time and questions asked today.", group: "activity" },
  { key: "people", label: "Employee table", hint: "One row per employee per number: sessions, time, questions, taps, uploads, status.", group: "activity" },
  { key: "questions", label: "Questions asked (detailed format only)", hint: "Every question with its time, per employee.", group: "activity" },
  { key: "silent", label: "Who did not use it", hint: "People set up on a number (linked login / active operator) with no message today.", group: "backlog" },
];

const MANAGEMENT_ROLES = ["ceo", "sales_head", "business_head", "admin"];

function dayText(istDay: string): string {
  return new Date(`${istDay}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

async function collect(istDay: string): Promise<{ ok: boolean; figures: DigestFigures; error?: string }> {
  try {
    const [{ loadWaAdoptionReport }, { CHANNEL_LABEL, ENGAGEMENT_LABEL, minutesText }] = await Promise.all([
      import("@/lib/adoption/waAdoptionStore"),
      import("@/lib/adoption/waAdoptionRules"),
    ]);
    const r = await loadWaAdoptionReport({ from: istDay, to: istDay, channel: "all", who: "employees" });
    const t = r.totals;
    const used = r.days.filter((d) => d.inbound > 0).sort((a, b) => b.sessions - a.sessions || b.minutes - a.minutes || a.name.localeCompare(b.name));
    const silent = r.people.filter((p) => p.expected && p.daysUsed === 0);

    const tables: DigestTable[] = [
      {
        key: "people",
        title: "Employee usage today",
        columns: ["Employee", "Number", "Sessions", "Time", "Questions", "Taps", "Uploads", "Status"],
        rows: used.map((d) => [d.name, CHANNEL_LABEL[d.channel], d.sessions, minutesText(d.minutes), d.questions.length, d.taps, d.media, ENGAGEMENT_LABEL[d.engagement]]),
        textColumns: 2,
        empty: "Nobody used either WhatsApp number today.",
        note: "Session = messages with no gap over 30 minutes; a run with no reply from the person is not a session. Time = first to last message of each session, at least 1 minute.",
      },
      {
        key: "silent",
        title: "Set up, but did not use it today",
        columns: ["Employee", "Role", "Number(s)"],
        rows: silent.map((p) => [p.name, (p.role ?? "").replace(/_/g, " "), p.channels.map((c) => CHANNEL_LABEL[c]).join(", ")]),
        textColumns: 3,
        empty: "Everyone who is set up used it today.",
      },
    ];

    return {
      ok: true,
      figures: {
        headline: [
          `${dayText(istDay)}: ${t.expectedUsed} of ${t.peopleExpected} people set up used WhatsApp — ${t.sessions} session${t.sessions === 1 ? "" : "s"}, ${minutesText(t.minutes)}, ${t.questions} question${t.questions === 1 ? "" : "s"} asked.`,
        ],
        activity: [
          { key: "summary", label: "Employees who used it", value: t.peopleUsed },
          { key: "summary", label: "of which set up to use it", value: t.expectedUsed, indent: true },
          { key: "summary", label: "Sessions", value: t.sessions },
          { key: "summary", label: "Total time", value: t.minutes, display: minutesText(t.minutes) },
          { key: "questions", label: "Questions asked", value: t.questions, bucket: "questions" },
          { key: "summary", label: "Button taps", value: t.taps, indent: true },
          { key: "summary", label: "Uploads (photos / documents)", value: t.media, indent: true },
          { key: "summary", label: "Actively using (employee-days)", value: t.activeDays },
          { key: "summary", label: "Opened only (employee-days)", value: t.openedDays, indent: true },
          { key: "summary", label: "AI Assistant number — sessions", value: r.byChannel.assistant.sessions },
          { key: "summary", label: "Onboarding number — sessions", value: r.byChannel.onboarding.sessions },
        ],
        backlog: [{ key: "silent", label: "Set up but did not use it today", value: silent.length }],
        tables,
        coveredDay: istDay,
      },
    };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error("[digest:wa_adoption_daily] build failed:", error);
    return { ok: false, figures: { activity: [], backlog: [] }, error };
  }
}

async function collectDetail(istDay: string): Promise<{ ok: boolean; detail: DigestDetail; error?: string }> {
  try {
    const [{ loadWaAdoptionReport }, { CHANNEL_LABEL }] = await Promise.all([
      import("@/lib/adoption/waAdoptionStore"),
      import("@/lib/adoption/waAdoptionRules"),
    ]);
    const r = await loadWaAdoptionReport({ from: istDay, to: istDay, channel: "all", who: "employees" });
    const questions = r.days
      .flatMap((d) => d.questions.map((q) => ({ id: `${d.actorKey}|${d.channel}|${q.at}`, title: `${q.kind === "voice" ? "🎤 " : ""}${q.text}`, subtitle: d.name, city: null, state: null, source: CHANNEL_LABEL[d.channel], at: q.at })))
      .sort((a, b) => a.subtitle.localeCompare(b.subtitle) || a.at.localeCompare(b.at));
    return { ok: true, detail: { questions } };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return { ok: false, detail: {}, error };
  }
}

async function resolveAudience(): Promise<string[]> {
  const [{ db }, { sql }] = await Promise.all([import("@/lib/db"), import("drizzle-orm")]);
  const rows = (await db.execute(sql`
    SELECT DISTINCT email FROM users
     WHERE is_active = TRUE AND email IS NOT NULL AND trim(email) <> ''
       AND role IN (${sql.join(MANAGEMENT_ROLES.map((r) => sql`${r}`), sql`, `)})
  `)) as unknown as Array<{ email: string }>;
  return rows.map((r) => r.email);
}

export const waAdoptionDailyDigest: DigestKindDescriptor = {
  id: "wa_adoption_daily",
  label: "WhatsApp Adoption Report",
  description:
    "One mail every evening at 21:00: who used the company WhatsApp numbers today (the AI Assistant and the Onboarding " +
    "number) — per employee: sessions, time spent, questions asked, taps and uploads, and whether they were actively using " +
    "it or only opening it — plus who is set up but did not use it. Goes to the CEO, sales heads, business head and admins.",
  settingsKey: "wa_adoption_daily_digest",
  settingsHref: "/admin/settings/wa-adoption",
  ctaHref: "/admin/adoption/whatsapp",
  ctaLabel: "Open the adoption report",
  sections: SECTIONS,
  slots: ["evening"],
  defaults: { enabled: true, recipients: [], eveningHour: 21, eveningMinute: 0 },
  audience: { label: "The CEO, sales heads, business head and admins", resolve: resolveAudience },
  subject: ({ dayLabel }) => `iTarang WhatsApp Adoption — ${dayLabel}`,
  collect,
  collectDetail,
};
