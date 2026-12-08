// Write the 8 Dec reports (Daily activity, Target achievement) as .xlsx files
// without going through the browser — the same workbook the API's &format=xlsx
// returns. Read-only against the database in .env.local.
//   node --import tsx --env-file=.env.local scripts/download-activity-reports.ts <outDir> [YYYY-MM ...]
// No month = this month. Each month gives two files.
export {};
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dailyActivity, targetAchievement } from "@/lib/reports/analysesActivity";
import { reportFileName, tablesToWorkbook } from "@/lib/reports/activityReportExcel";
import { monthRange } from "@/lib/dashboard/teamPerformanceRules";

async function main() {
    const [outDir, ...months] = process.argv.slice(2);
    if (!outDir) throw new Error("Give the folder to write into.");
    mkdirSync(outDir, { recursive: true });
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const list = months.length ? months : [today.slice(0, 7)];
    for (const month of list) {
        const { from, to } = monthRange(month, today);
        const daily = await dailyActivity({ from, to, team: "all", group: "person" });
        // The by-date table first, then by person: both sheets in one file.
        const byDate = await dailyActivity({ from, to, team: "all", group: "date" });
        daily.tables = [byDate.tables[0], daily.tables[0], daily.tables[1]];
        const ta = await targetAchievement({ month, team: "all" });
        for (const [id, r] of [["daily_activity", daily], ["target_achievement", ta]] as const) {
            const wb = await tablesToWorkbook(id, r);
            const file = join(outDir, `${reportFileName(id, r)}.xlsx`);
            writeFileSync(file, new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer));
            console.log(`${file}  (${r.tables.map((t) => `${t.title}: ${t.rows.length} rows`).join(" · ")}; checks ${r.checks.every((c) => c.holds) ? "all hold" : "BREAK"})`);
        }
    }
    process.exit(0);
}
main().catch((e) => {
    console.error(e);
    process.exit(2);
});
