/**
 * The 8 Dec reports as one Excel workbook: a sheet per table, bold total row,
 * and an "About" sheet with the filters and the self-checks so a file read
 * later says what it is. Shared by the API route (&format=xlsx) and the
 * download script (scripts/download-activity-reports.ts).
 */
import ExcelJS from "exceljs";

import { styleHeader, zebra } from "@/lib/excel/sheetStyle";
import { csvDateTime } from "@/lib/leads/queueCsv";
import { sheetName } from "./activityReportRules";
import { tablesToSheets } from "./analysesActivity";
import type { TablesResult } from "./analysesShared";

export const REPORT_TITLE: Record<"daily_activity" | "target_achievement", string> = {
    daily_activity: "Daily activity",
    target_achievement: "Target achievement",
};

/** File name without extension: report, range or month, timestamp. */
export function reportFileName(id: "daily_activity" | "target_achievement", result: TablesResult): string {
    const stamp = csvDateTime(new Date()).replace(/[: ]/g, "-");
    const range = id === "target_achievement" ? result.target_month : `${result.period.from}_${result.period.to}`;
    return `${id.replace(/_/g, "-")}-${range}-${stamp}`;
}

export async function tablesToWorkbook(id: "daily_activity" | "target_achievement", result: TablesResult): Promise<ExcelJS.Workbook> {
    const sheets = tablesToSheets(result);
    const wb = new ExcelJS.Workbook();
    wb.creator = "iTarang CRM";
    wb.created = new Date();
    const used = new Set<string>();
    sheets.forEach((s, i) => {
        let nm = sheetName(s.name);
        if (used.has(nm)) nm = sheetName(`${i + 1} ${s.name}`);
        used.add(nm);
        const ws = wb.addWorksheet(nm, { views: [{ state: "frozen", ySplit: 1 }] });
        ws.columns = s.headers.map((h, j) => ({ header: h, width: Math.min(44, Math.max(j === 0 ? 18 : 11, h.length + 3)) }));
        styleHeader(ws.getRow(1));
        const total = result.tables[i].total ? s.rows.length - 1 : -1;
        s.rows.forEach((r, k) => {
            const row = ws.addRow(r);
            zebra(row, k);
            if (k === total) row.font = { bold: true };
        });
    });
    const meta = wb.addWorksheet("About");
    meta.columns = [{ header: "Item", width: 34 }, { header: "Value", width: 90 }];
    styleHeader(meta.getRow(1));
    const rows: Array<[string, string]> = [
        ["Report", REPORT_TITLE[id]],
        ["Activity days", `${result.period.from} to ${result.period.to} (IST)`],
        ["Target month", result.target_month],
        ["Working days", `${result.working_days.elapsed} of ${result.working_days.total} elapsed`],
        ["Team", result.filters.team],
        ["Person", result.filters.person ? (result.people.find((p) => p.id === result.filters.person)?.name ?? result.filters.person) : "Everyone"],
        ...result.checks.map((c): [string, string] => [`Check: ${c.label}`, c.holds ? "Holds" : `Breaks — ${c.detail}`]),
        ["Generated", csvDateTime(new Date())],
    ];
    rows.forEach((r, k) => zebra(meta.addRow(r), k));
    return wb;
}
