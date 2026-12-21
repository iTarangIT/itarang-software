/** Trontek master data ⇄ .xlsx. The columns and rules live in masterData.ts. */
import ExcelJS from "exceljs";
import { SHEETS, type RawMaster, type SheetKey } from "./masterData";

const KEYS = Object.keys(SHEETS) as SheetKey[];
export const MAX_ROWS_PER_SHEET = 5000;

export async function buildTemplate(): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "iTarang CRM";
  const styleHeader = (row: ExcelJS.Row) => {
    row.font = { bold: true, color: { argb: "FFFFFFFF" } };
    row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1A1A1A" } };
    row.height = 24;
  };

  const help = wb.addWorksheet("Instructions");
  [20, 38, 12, 70].forEach((w, i) => (help.getColumn(i + 1).width = w));
  help.addRow(["Fill the Managers, Sales Executives and Dealers sheets, then send the file to iTarang."]);
  help.addRow(["Sheets are linked by employee ID, not by name. Rows starting with SAMPLE are ignored."]);
  help.addRow(["Do not rename the sheets or the column headings."]);
  help.addRow([]);
  styleHeader(help.addRow(["Sheet", "Column", "Required", "Notes"]));
  for (const k of KEYS) {
    for (const c of SHEETS[k].columns) help.addRow([SHEETS[k].title, c.header, c.required ? "Yes" : "No", c.note]);
  }

  for (const k of KEYS) {
    const ws = wb.addWorksheet(SHEETS[k].title, { views: [{ state: "frozen", ySplit: 1 }] });
    // "@" = text, so Excel keeps mobile numbers, PIN codes and leading zeros as typed.
    ws.columns = SHEETS[k].columns.map((c) => ({
      header: c.required ? `${c.header} *` : c.header,
      key: c.key,
      width: Math.max(18, c.header.length + 4),
      style: { numFmt: "@" },
    }));
    styleHeader(ws.getRow(1));
    const sample = ws.addRow(Object.fromEntries(SHEETS[k].columns.map((c) => [c.key, c.sample])));
    sample.font = { italic: true, color: { argb: "FF888888" } };
  }
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

/** A problem with the file itself (not with one row). The message is shown as is. */
export class WorkbookError extends Error {}

const plain = (s: string) => s.replace(/\*/g, "").replace(/\s+/g, " ").trim().toLowerCase();

export async function readWorkbook(bytes: ArrayBuffer): Promise<RawMaster> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(bytes);
  } catch {
    throw new WorkbookError("This is not a readable .xlsx file. Use the template.");
  }
  const out: RawMaster = { managers: [], executives: [], dealers: [] };
  for (const k of KEYS) {
    const { title, columns } = SHEETS[k];
    const ws = wb.worksheets.find((w) => plain(w.name) === plain(title));
    if (!ws) throw new WorkbookError(`The "${title}" sheet is missing. Use the template.`);
    if (ws.actualRowCount > MAX_ROWS_PER_SHEET + 1) throw new WorkbookError(`"${title}" has more than ${MAX_ROWS_PER_SHEET} rows.`);

    const at = new Map<string, number>();
    ws.getRow(1).eachCell((cell, n) => at.set(plain(cell.text), n));
    const missing = columns.filter((c) => !at.has(plain(c.header)));
    if (missing.length) throw new WorkbookError(`"${title}" is missing: ${missing.map((c) => c.header).join(", ")}.`);

    ws.eachRow((row, n) => {
      if (n === 1) return;
      const values = Object.fromEntries(
        columns.map((c) => [c.key, String(row.getCell(at.get(plain(c.header))!).text ?? "").trim()]),
      );
      out[k].push({ row: n, values });
    });
  }
  return out;
}
