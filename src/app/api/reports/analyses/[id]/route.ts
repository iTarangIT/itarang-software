// GET /api/reports/analyses/[id] — Reports › Analyses (Sales Head redesign).
//   lead_sources  ?from&to&group=door|origin|campaign&team&state
//   ai_score      ?from&to&source&team
//   meetings      ?from&to&manager&city
//   cohorts       ?from&to   (A22)  turnaround ?from&to (A23)  ai_outcomes ?from&to (A24)
//   daily_activity      ?from&to&team=field|inside&person=<user id>&group=date|person   (8 Dec report 1)
//   target_achievement  ?month=YYYY-MM&team&person                                      (8 Dec report 2)
//   The two reports also take &format=xlsx (one sheet per table) or &format=csv
//   (&table=<key>, default the first table).
// Dates are inclusive IST days (yyyy-mm-dd). Each result carries its own checks.

import { NextRequest } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth-utils";
import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { aiScoreAccuracyByBand, leadSources, meetingsByManagerCity } from "@/lib/reports/analyses";
import { ACTIVITY_GROUPS, isAnalysisId, isTableAnalysis, LEAD_SOURCE_GROUPS, type TablesResult } from "@/lib/reports/analysesShared";
import { aiOutcomes, cohorts, turnaround } from "@/lib/reports/analysesGrid";
import { dailyActivity, targetAchievement, tablesToSheets } from "@/lib/reports/analysesActivity";
import { reportFileName, tablesToWorkbook } from "@/lib/reports/activityReportExcel";
import { csvEscape } from "@/lib/leads/queueCsv";

export const dynamic = "force-dynamic";

const READ_ROLES = ["admin", "ceo", "sales_head", "business_head"];
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const Query = z.object({
    from: isoDate.optional(),
    to: isoDate.optional(),
    group: z.enum([...LEAD_SOURCE_GROUPS, ...ACTIVITY_GROUPS]).optional(),
    team: z.enum(["field", "inside"]).optional(),
    state: z.string().trim().max(100).optional(),
    source: z.string().trim().max(40).optional(),
    manager: z.string().trim().max(100).optional(),
    city: z.string().trim().max(100).optional(),
    // 8 Dec reports
    month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
    person: z.string().trim().max(64).optional(),
    format: z.enum(["json", "xlsx", "csv"]).default("json"),
    table: z.string().trim().max(40).optional(),
});

export const GET = withErrorHandler(async (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => {
    const user = await requireRole(READ_ROLES);
    const { id } = await ctx.params;
    if (!isAnalysisId(id)) return errorResponse("Unknown analysis.", 400);

    const raw = Object.fromEntries(
        [...new URL(req.url).searchParams.entries()].filter(([, v]) => v.trim() !== ""),
    );
    const parsed = Query.safeParse(raw);
    if (!parsed.success) return errorResponse("Invalid filters.", 400);
    const f = parsed.data;

    if (isTableAnalysis(id)) {
        if (f.from && f.to && f.from <= f.to && (Date.parse(f.to) - Date.parse(f.from)) / 86_400_000 + 1 > 366) {
            return errorResponse("Pick at most 366 days.", 400);
        }
        const group = f.group === "date" || f.group === "person" ? f.group : undefined;
        const filters = { from: f.from, to: f.to, month: f.month, team: (f.team ?? "all") as "all" | "field" | "inside", person: f.person, group };
        const result = id === "daily_activity" ? await dailyActivity(filters) : await targetAchievement(filters);
        if (f.format === "json") return successResponse(result);
        return exportTables(id as "daily_activity" | "target_achievement", result, f.format, f.table);
    }
    if (f.group === "date" || f.group === "person") return errorResponse("Invalid filters.", 400);
    const g = { ...f, group: f.group as (typeof LEAD_SOURCE_GROUPS)[number] | undefined };

    if (id === "lead_sources") return successResponse(await leadSources(g, user));
    if (id === "ai_score") return successResponse(await aiScoreAccuracyByBand(g));
    if (id === "cohorts") return successResponse(await cohorts(g));
    if (id === "turnaround") return successResponse(await turnaround(g));
    if (id === "ai_outcomes") return successResponse(await aiOutcomes(g));
    return successResponse(await meetingsByManagerCity(g));
});

/** The report as a file: every table a sheet (.xlsx), or one table as CSV. */
async function exportTables(id: "daily_activity" | "target_achievement", result: TablesResult, format: "xlsx" | "csv", table?: string): Promise<Response> {
    const name = reportFileName(id, result);

    if (format === "csv") {
        const sheets = tablesToSheets(result);
        const idx = Math.max(0, result.tables.findIndex((t) => t.key === table));
        const s = sheets[idx];
        const lines = [s.headers.map(csvEscape).join(","), ...s.rows.map((r) => r.map(csvEscape).join(","))];
        return new Response("\ufeff" + lines.join("\r\n"), {
            headers: {
                "Content-Type": "text/csv; charset=utf-8",
                "Content-Disposition": `attachment; filename="${name}.csv"`,
                "Cache-Control": "no-store",
            },
        });
    }

    const wb = await tablesToWorkbook(id, result);
    const buffer = await wb.xlsx.writeBuffer();
    return new Response(new Uint8Array(buffer as ArrayBuffer), {
        headers: {
            "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "Content-Disposition": `attachment; filename="${name}.xlsx"`,
            "Cache-Control": "no-store",
        },
    });
}
