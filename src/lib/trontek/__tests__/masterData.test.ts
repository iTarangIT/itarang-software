import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";

import { checkMaster, type KnownMembers, type RawMaster } from "../masterData";
import { buildTemplate, readWorkbook, WorkbookError } from "../masterWorkbook";

const manager = { full_name: "Asha Rao", employee_id: "T1", email: "Asha@Example.com", mobile: "+91 98765 43210", states: "UP, Bihar, UP", territory: "East" };
const executive = { full_name: "Ravi Singh", employee_id: "T2", mobile: "9876543211", territory: "East", manager_employee_id: "t1" };
const dealer = { dealership_name: "Ram Motors", mobile: "9876543212", pincode: "226005", executive_employee_id: "T2" };

const file = (p: { managers?: object[]; executives?: object[]; dealers?: object[] }): RawMaster => {
  const rows = (list: object[] = []) => list.map((values, i) => ({ row: i + 2, values: values as Record<string, string> }));
  return { managers: rows(p.managers), executives: rows(p.executives), dealers: rows(p.dealers) };
};
const none: KnownMembers = new Map();
const messages = (raw: RawMaster, known = none) => checkMaster(raw, known).errors.map((e) => `${e.sheet} ${e.row} ${e.column}: ${e.message}`);

describe("checkMaster", () => {
  it("accepts a good file and cleans the values", () => {
    const { data, errors } = checkMaster(file({ managers: [manager], executives: [executive], dealers: [dealer] }), none);
    expect(errors).toEqual([]);
    expect(data.managers[0]).toMatchObject({ mobile: "9876543210", email: "asha@example.com", states: ["UP", "Bihar"] });
    expect(data.executives[0].manager_employee_id).toBe("t1");
  });

  it("names the sheet, row and column of each problem", () => {
    const found = messages(file({ managers: [{ ...manager, mobile: "12345", email: "nope" }, { ...manager, email: "nope", territory: "" }] }));
    expect(found.sort()).toEqual([
      "Managers 2 Mobile number: Enter a 10-digit Indian mobile number",
      "Managers 2 Official email: Not a valid email",
      "Managers 3 Employee ID: This employee ID is used more than once in the file",
      "Managers 3 Official email: Not a valid email",
      "Managers 3 Official email: This email is used more than once in the file",
      "Managers 3 Territory: Required",
    ].sort());
  });

  it("refuses links to people who are missing, switched off or of the wrong kind", () => {
    const linked = file({ executives: [executive] });
    expect(messages(linked)).toHaveLength(1);
    expect(messages(linked, new Map([["T1", { kind: "manager", isActive: true }]]))).toEqual([]);
    expect(messages(linked, new Map([["T1", { kind: "manager", isActive: false }]]))).toHaveLength(1);
    expect(messages(linked, new Map([["T1", { kind: "executive", isActive: true }]]))).toHaveLength(1);
    expect(messages(file({ managers: [manager], dealers: [{ ...dealer, executive_employee_id: "T1" }] }))).toHaveLength(1);
  });

  it("refuses to turn a manager into an executive, and a dealer mobile listed twice", () => {
    expect(messages(file({ managers: [manager] }), new Map([["T1", { kind: "executive", isActive: true }]]))).toHaveLength(1);
    const twice = file({ managers: [manager], executives: [executive], dealers: [dealer, { ...dealer, dealership_name: "Other" }] });
    expect(messages(twice)).toEqual(["Dealers 3 Mobile number: This mobile number is used more than once in the file"]);
  });
});

describe("the template", () => {
  it("reads back as an empty file: its sample rows are ignored", async () => {
    const { data, errors } = checkMaster(await readWorkbook(await buildTemplate()), none);
    expect(errors).toEqual([]);
    expect(data).toEqual({ managers: [], executives: [], dealers: [] });
  });

  it("survives being filled in, with numbers typed as numbers", async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await buildTemplate());
    wb.getWorksheet("Managers")!.addRow(["Asha Rao", "007", "", { text: "asha@example.com", hyperlink: "mailto:asha@example.com" }, 9876543210, "UP", "East", ""]);
    wb.getWorksheet("Sales Executives")!.addRow(["Ravi Singh", "008", 9876543211, "East", "", "", "007", ""]);
    const { data, errors } = checkMaster(await readWorkbook((await wb.xlsx.writeBuffer()) as ArrayBuffer), none);
    expect(errors).toEqual([]);
    expect(data.managers[0]).toMatchObject({ employee_id: "007", mobile: "9876543210", email: "asha@example.com" });
    expect(data.executives[0].manager_employee_id).toBe("007");
  });

  it("explains a wrong file in plain words", async () => {
    await expect(readWorkbook(new TextEncoder().encode("not excel").buffer as ArrayBuffer)).rejects.toThrow(WorkbookError);
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("Sheet1");
    await expect(readWorkbook((await wb.xlsx.writeBuffer()) as ArrayBuffer)).rejects.toThrow(/"Managers" sheet is missing/);
  });
});
