// GET /api/admin/adoption/whatsapp?from=&to=&channel=all|assistant|onboarding&who=employees|all&format=json|xlsx
//
// 7 Dec 2026 — "WhatsApp Assistant – Adoption Report" (owner Rushikesh): per
// employee, per IST day, on BOTH company numbers (AI Assistant + Onboarding):
// sessions, time spent, the questions asked, and whether they were actively
// using it or just opening it. Rules in src/lib/adoption/waAdoptionRules.ts.
//
// Management only: admin, CEO, sales head, business head. Text in the file
// and the JSON is masked (runs of 6+ digits keep their last 4) — the report
// is about usage, not about the dealers' numbers.
//
// format=xlsx — one workbook: People (totals over the range), Daily (the
// Employee × Date grid of the brief), Questions (every question with its
// time). The attachment download is logged by withErrorHandler (A39).

import ExcelJS from "exceljs";
import { z } from "zod";

import { guardApi } from "@/lib/auth/apiGuard";
import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { styleHeader, zebra } from "@/lib/excel/sheetStyle";
import { CHANNEL_LABEL, ENGAGEMENT_LABEL, istDayOf, istTimeOf, minutesText } from "@/lib/adoption/waAdoptionRules";
import { loadWaAdoptionReport, normalizeFilters, type WaAdoptionReport } from "@/lib/adoption/waAdoptionStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const ADOPTION_READ_ROLES = ["admin", "ceo", "sales_head", "business_head"];

const Query = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  channel: z.enum(["all", "assistant", "onboarding"]).optional(),
  who: z.enum(["employees", "all"]).optional(),
  format: z.enum(["json", "xlsx"]).optional(),
});

const roleText = (r: string | null) => (r ? r.replace(/_/g, " ") : "");

async function workbook(report: WaAdoptionReport): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "iTarang CRM";
  wb.created = new Date();

  const people = wb.addWorksheet("People");
  people.columns = [
    { header: "Employee", key: "name", width: 26 },
    { header: "Role", key: "role", width: 18 },
    { header: "Numbers used", key: "channels", width: 30 },
    { header: "Set up to use", key: "expected", width: 12 },
    { header: "Days used", key: "daysUsed", width: 10 },
    { header: "Days active", key: "daysActive", width: 11 },
    { header: "Sessions", key: "sessions", width: 10 },
    { header: "Total time (min)", key: "minutes", width: 14 },
    { header: "Questions asked", key: "questions", width: 14 },
    { header: "Button taps", key: "taps", width: 11 },
    { header: "Uploads", key: "media", width: 9 },
    { header: "Tool calls", key: "toolCalls", width: 10 },
    { header: "Actions done", key: "actions", width: 12 },
    { header: "Last used", key: "lastUsed", width: 12 },
  ];
  styleHeader(people.getRow(1));
  report.people.forEach((p, i) => {
    const row = people.addRow({
      name: p.name,
      role: roleText(p.role),
      channels: p.channels.map((c) => CHANNEL_LABEL[c]).join(", "),
      expected: p.expected ? "Y" : "N",
      daysUsed: p.daysUsed,
      daysActive: p.daysActive,
      sessions: p.sessions,
      minutes: p.minutes,
      questions: p.questions,
      taps: p.taps,
      media: p.media,
      toolCalls: p.toolCalls,
      actions: p.actions,
      lastUsed: p.lastUsed ?? "never",
    });
    zebra(row, i);
  });

  const daily = wb.addWorksheet("Daily");
  daily.columns = [
    { header: "Employee", key: "name", width: 26 },
    { header: "Date", key: "day", width: 12 },
    { header: "Number", key: "channel", width: 20 },
    { header: "Sessions", key: "sessions", width: 10 },
    { header: "Total duration", key: "duration", width: 14 },
    { header: "Questions asked", key: "nq", width: 14 },
    { header: "Question details", key: "questions", width: 80 },
    { header: "Button taps", key: "taps", width: 11 },
    { header: "Voice notes", key: "voice", width: 11 },
    { header: "Uploads", key: "media", width: 9 },
    { header: "Tool calls", key: "toolCalls", width: 10 },
    { header: "Actions done", key: "actions", width: 12 },
    { header: "Status", key: "engagement", width: 26 },
  ];
  styleHeader(daily.getRow(1));
  report.days.forEach((d, i) => {
    const row = daily.addRow({
      name: d.name,
      day: d.day,
      channel: CHANNEL_LABEL[d.channel],
      sessions: d.sessions,
      duration: minutesText(d.minutes),
      nq: d.questions.length,
      questions: d.questions.map((q) => `${istTimeOf(q.at)} ${q.kind === "voice" ? "🎤 " : ""}${q.text}`).join("\n"),
      taps: d.taps,
      voice: d.voice,
      media: d.media,
      toolCalls: d.toolCalls,
      actions: d.actions,
      engagement: ENGAGEMENT_LABEL[d.engagement],
    });
    zebra(row, i);
  });

  const qs = wb.addWorksheet("Questions");
  qs.columns = [
    { header: "Employee", key: "name", width: 26 },
    { header: "Date", key: "day", width: 12 },
    { header: "Time (IST)", key: "time", width: 11 },
    { header: "Number", key: "channel", width: 20 },
    { header: "Typed / spoken", key: "kind", width: 14 },
    { header: "Question", key: "text", width: 90 },
  ];
  styleHeader(qs.getRow(1));
  let i = 0;
  for (const d of report.days) {
    for (const q of d.questions) {
      const row = qs.addRow({ name: d.name, day: istDayOf(q.at), time: istTimeOf(q.at), channel: CHANNEL_LABEL[d.channel], kind: q.kind === "voice" ? "voice note" : "typed", text: q.text });
      zebra(row, i++);
    }
  }

  const about = wb.addWorksheet("About");
  about.columns = [{ header: "Item", key: "k", width: 22 }, { header: "Value", key: "v", width: 100 }];
  styleHeader(about.getRow(1));
  [
    ["Range (IST)", `${report.range.from} to ${report.range.to} (${report.range.days} days)`],
    ["Numbers", report.filters.channel === "all" ? "AI Assistant + Onboarding" : CHANNEL_LABEL[report.filters.channel]],
    ["People", report.filters.who === "all" ? "Employees and dealers" : "Employees only"],
    ["Session", "Messages with no gap over 30 minutes between them. A run with no reply from the person is not a session."],
    ["Total duration", "First to last message of each session, at least 1 minute per session."],
    ["Question", "An inbound typed message or voice note with words in it. Button taps, uploads and LINK codes are counted separately."],
    ["Actively using", "2+ questions, or any tool call / confirmed action / upload, or 5+ button taps in the day."],
    ["Masking", "Runs of 6+ digits keep their last 4 digits only."],
    ["Generated", report.generatedAt],
  ].forEach(([k, v], j) => zebra(about.addRow({ k, v }), j));

  return Buffer.from(await wb.xlsx.writeBuffer());
}

export const GET = withErrorHandler(async (req: Request) => {
  const auth = await guardApi(ADOPTION_READ_ROLES);
  if (!auth.ok) return auth.response;

  const url = new URL(req.url);
  const parsed = Query.safeParse(Object.fromEntries(url.searchParams.entries()));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Invalid query.", 400);

  const today = istDayOf(new Date());
  const filters = normalizeFilters(parsed.data, today);
  const report = await loadWaAdoptionReport(filters);

  if (parsed.data.format === "xlsx") {
    const buf = await workbook(report);
    const name = `whatsapp-adoption_${filters.from}_${filters.to}.xlsx`;
    return new Response(new Uint8Array(buf), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "no-store",
      },
    });
  }
  return successResponse(report);
});
