/**
 * Trontek's master-data sheet: the columns, and the checks an upload must pass.
 * Pure. masterWorkbook.ts turns .xlsx into these rows and back; team.ts saves.
 *
 * Sheets link by employee ID, never by name: names repeat and get misspelt.
 */
import { normalizeMobile } from "@/lib/leads/dealer-check-settings-rules";

export type SheetKey = "managers" | "executives" | "dealers";
export type Column = { key: string; header: string; required: boolean; note: string; sample: string };

const col = (key: string, header: string, required: boolean, sample: string, note = ""): Column => ({
  key, header, required, sample, note,
});
const LIST = "Separate several with commas.";

export const SHEETS: Record<SheetKey, { title: string; columns: Column[] }> = {
  managers: {
    title: "Managers",
    columns: [
      col("full_name", "Full name", true, "Sample Manager", "As it should appear on the dashboard."),
      col("employee_id", "Employee ID", true, "SAMPLE-M1", "Unique. The other sheets refer to this."),
      col("designation", "Designation", false, "Area Sales Manager"),
      col("email", "Official email", true, "manager@example.com", "This becomes the CRM login ID."),
      col("mobile", "Mobile number", true, "9000000001", "10 digits."),
      col("states", "Assigned states", true, "Uttar Pradesh, Bihar", LIST),
      col("territory", "Territory", true, "UP East", "One short name, shown on the dashboard."),
      col("base_location", "Base location", false, "Lucknow"),
    ],
  },
  executives: {
    title: "Sales Executives",
    columns: [
      col("full_name", "Full name", true, "Sample Executive"),
      col("employee_id", "Employee ID", true, "SAMPLE-E1", "Unique."),
      col("mobile", "Mobile number", true, "9000000002", "10 digits."),
      col("territory", "Territory", true, "UP East"),
      col("districts", "Districts", false, "Lucknow, Kanpur", LIST),
      col("cities", "Cities", false, "Lucknow", LIST),
      col("manager_employee_id", "Reporting manager employee ID", true, "SAMPLE-M1", "Must be on the Managers sheet or already in the CRM."),
      col("distributors", "Associated distributors", false, "Sample Distributor", LIST),
    ],
  },
  dealers: {
    title: "Dealers",
    columns: [
      col("dealership_name", "Dealership name", true, "SAMPLE Motors"),
      col("proprietor_name", "Proprietor name", false, "Sample Owner"),
      col("mobile", "Mobile number", true, "9000000003", "10 digits. One row per number."),
      col("location", "Location", false, "Alambagh, Lucknow"),
      col("pincode", "PIN code", false, "226005", "6 digits."),
      col("distributor", "Associated distributor", false, "Sample Distributor"),
      col("executive_employee_id", "Mapped sales executive employee ID", true, "SAMPLE-E1", "Must be on the Sales Executives sheet or already in the CRM."),
      col("itarang_dealer_code", "Existing iTarang dealer code", false, "", "Only if the dealer already has one."),
    ],
  },
};

/** One sheet row: its Excel row number and the text of each column. */
export type RawRow = { row: number; values: Record<string, string> };
export type RawMaster = Record<SheetKey, RawRow[]>;
export type RowError = { sheet: string; row: number; column: string; message: string };

export type ManagerRow = {
  employee_id: string; full_name: string; designation: string | null; email: string; mobile: string;
  states: string[]; territory: string; base_location: string | null;
};
export type ExecutiveRow = {
  employee_id: string; full_name: string; mobile: string; territory: string;
  districts: string[]; cities: string[]; distributors: string[]; manager_employee_id: string;
};
export type DealerRow = {
  dealership_name: string; proprietor_name: string | null; mobile: string; location: string | null;
  pincode: string | null; distributor: string | null; executive_employee_id: string; itarang_dealer_code: string | null;
};
export type MasterData = { managers: ManagerRow[]; executives: ExecutiveRow[]; dealers: DealerRow[] };

/** Members already in the CRM, keyed by employeeKey(). */
export type KnownMembers = Map<string, { kind: string; isActive: boolean }>;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const employeeKey = (id: string) => id.trim().toUpperCase();
export const splitList = (v: string) => [...new Set(v.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean))];

/** The template's example rows, which an upload ignores. */
export function isSampleRow(sheet: SheetKey, v: Record<string, string>): boolean {
  return /^SAMPLE\b/i.test((sheet === "dealers" ? v.dealership_name : v.employee_id) ?? "");
}

export function checkMaster(raw: RawMaster, known: KnownMembers): { data: MasterData; errors: RowError[] } {
  const errors: RowError[] = [];
  const data: MasterData = { managers: [], executives: [], dealers: [] };

  const rowsOf = (key: SheetKey) =>
    raw[key].filter((r) => Object.values(r.values).some((v) => v.trim()) && !isSampleRow(key, r.values));

  const reader = (key: SheetKey, r: RawRow) => {
    const { title, columns } = SHEETS[key];
    const fail = (k: string, message: string) => {
      errors.push({ sheet: title, row: r.row, column: columns.find((c) => c.key === k)!.header, message });
    };
    const get = (k: string) => (r.values[k] ?? "").trim();
    for (const c of columns) {
      if (c.required && !get(c.key)) fail(c.key, "Required");
      if (get(c.key).length > 500) fail(c.key, "Too long");
    }
    if (get("employee_id").length > 40) fail("employee_id", "Use 40 characters or fewer");
    const mobile = () => {
      const m = normalizeMobile(get("mobile"));
      if (!m && get("mobile")) fail("mobile", "Enter a 10-digit Indian mobile number");
      return m ?? "";
    };
    return { get, fail, mobile, orNull: (k: string) => get(k) || null };
  };

  const seen = new Map<string, "manager" | "executive">();
  const claimId = (id: string, kind: "manager" | "executive", fail: (k: string, m: string) => void) => {
    const key = employeeKey(id);
    if (!key) return;
    if (seen.has(key)) return fail("employee_id", "This employee ID is used more than once in the file");
    seen.set(key, kind);
    const existing = known.get(key);
    if (existing && existing.kind !== kind) fail("employee_id", `Already in the CRM as ${existing.kind}`);
    else if (existing && !existing.isActive) fail("employee_id", "This person is switched off in the CRM. Switch them on first");
  };
  const refersTo = (id: string, kind: "manager" | "executive") => {
    const inFile = seen.get(employeeKey(id));
    if (inFile) return inFile === kind;
    const existing = known.get(employeeKey(id));
    return !!existing && existing.kind === kind && existing.isActive;
  };

  const emails = new Set<string>();
  for (const r of rowsOf("managers")) {
    const { get, fail, mobile, orNull } = reader("managers", r);
    claimId(get("employee_id"), "manager", fail);
    const email = get("email").toLowerCase();
    if (email && !EMAIL.test(email)) fail("email", "Not a valid email");
    if (email && emails.has(email)) fail("email", "This email is used more than once in the file");
    emails.add(email);
    data.managers.push({
      employee_id: get("employee_id"), full_name: get("full_name"), designation: orNull("designation"), email,
      mobile: mobile(), states: splitList(get("states")), territory: get("territory"), base_location: orNull("base_location"),
    });
  }

  for (const r of rowsOf("executives")) {
    const { get, fail, mobile } = reader("executives", r);
    claimId(get("employee_id"), "executive", fail);
    const manager = get("manager_employee_id");
    if (manager && !refersTo(manager, "manager")) fail("manager_employee_id", `No active manager with employee ID ${manager}`);
    data.executives.push({
      employee_id: get("employee_id"), full_name: get("full_name"), mobile: mobile(), territory: get("territory"),
      districts: splitList(get("districts")), cities: splitList(get("cities")), distributors: splitList(get("distributors")),
      manager_employee_id: manager,
    });
  }

  const mobiles = new Set<string>();
  for (const r of rowsOf("dealers")) {
    const { get, fail, mobile, orNull } = reader("dealers", r);
    const m = mobile();
    if (m && mobiles.has(m)) fail("mobile", "This mobile number is used more than once in the file");
    mobiles.add(m);
    const pincode = orNull("pincode");
    if (pincode && !/^[1-9]\d{5}$/.test(pincode)) fail("pincode", "Enter a 6-digit PIN code");
    if (get("itarang_dealer_code").length > 50) fail("itarang_dealer_code", "Use 50 characters or fewer");
    const executive = get("executive_employee_id");
    if (executive && !refersTo(executive, "executive")) fail("executive_employee_id", `No active executive with employee ID ${executive}`);
    data.dealers.push({
      dealership_name: get("dealership_name"), proprietor_name: orNull("proprietor_name"), mobile: m,
      location: orNull("location"), pincode, distributor: orNull("distributor"),
      executive_employee_id: executive, itarang_dealer_code: orNull("itarang_dealer_code"),
    });
  }
  return { data, errors };
}
