import { describe, expect, it } from "vitest";
import { applyFilters, filterChoices, filterQuery, readFilters, toCsv, type CustomerKycRow } from "../customerKycList";

const row = (o: Partial<CustomerKycRow>): CustomerKycRow => ({
  leadId: "L1", customer: "Asha", dealer: "Demo", dealerId: "ACC-1", salesperson: "Ravi", kycStatus: "pending", submittedAt: new Date("2026-12-21T20:00:00Z"), videoWaiting: false, ...o,
});
const rows = [row({}), row({ leadId: "L2", customer: "Bina", dealer: "Other", salesperson: null, kycStatus: "kyc_approved", submittedAt: null })];

describe("Trontek customer KYC list", () => {
  it("reads filters from the link, dropping bad dates", () => {
    expect(readFilters({ q: [" asha "], from: "2026-12-01", to: "21/12/2026" })).toEqual({ q: "asha", status: "", dealer: "", salesperson: "", from: "2026-12-01", to: "" });
    expect(filterQuery(readFilters({ dealer: "Demo", from: "2026-12-01" }))).toBe("dealer=Demo&from=2026-12-01");
  });
  it("filters by each field; the date is the IST day", () => {
    const ids = (f: Record<string, unknown>) => applyFilters(rows, readFilters(f)).map((r) => r.leadId);
    expect(ids({})).toEqual(["L1", "L2"]);
    expect(ids({ q: "ravi" })).toEqual(["L1"]);
    expect(ids({ status: "Approved" })).toEqual(["L2"]);
    expect(ids({ dealer: "Other" })).toEqual(["L2"]);
    expect(ids({ salesperson: "Not known" })).toEqual(["L2"]);
    expect(ids({ from: "2026-12-22", to: "2026-12-22" })).toEqual(["L1"]); // 20:00 UTC is 22 Dec in India
    expect(ids({ to: "2026-12-21" })).toEqual([]);
  });
  it("offers only what is in the list", () => {
    expect(filterChoices(rows)).toEqual({ statuses: ["Approved", "Pending"], dealers: ["Demo", "Other"], salespeople: ["Not known", "Ravi"] });
  });
  it("writes a CSV Excel can open, with formulas made inert", () => {
    const csv = toCsv([row({ customer: "=HYPERLINK(1)", dealer: 'A, "B"' })]);
    expect(csv.startsWith("\uFEFFLead ID,Customer,Dealer,Salesperson,Sent in,Status,Video to check\r\n")).toBe(true);
    expect(csv).toContain(`L1,'=HYPERLINK(1),"A, ""B""",Ravi,2026-12-22,Pending,No\r\n`);
  });
});
