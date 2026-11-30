import { describe, expect, it } from "vitest";

import {
  isPostSanctionDocType,
  isSanctioned,
  mayRemove,
  postSanctionAccess,
  summarize,
} from "../post-sanction-docs-rules";

describe("E-399 post-sanction documents — rules", () => {
  it("opens only after sanction", () => {
    expect(isSanctioned({ kycStatus: "pending_final_approval", hasSanctionRow: false })).toBe(false);
    expect(isSanctioned({ kycStatus: "loan_sanctioned", hasSanctionRow: false })).toBe(true);
    expect(isSanctioned({ kycStatus: "Dispatched", hasSanctionRow: false })).toBe(true);
    expect(isSanctioned({ kycStatus: "sold", hasSanctionRow: false })).toBe(true);
    expect(isSanctioned({ kycStatus: null, hasSanctionRow: true })).toBe(true);
  });

  it("knows the three document types", () => {
    expect(isPostSanctionDocType("installation_photo")).toBe(true);
    expect(isPostSanctionDocType("invoice")).toBe(true);
    expect(isPostSanctionDocType("other")).toBe(true);
    expect(isPostSanctionDocType("aadhaar_front")).toBe(false);
    expect(isPostSanctionDocType(null)).toBe(false);
  });

  it("summary: photos + invoice are required, other is optional", () => {
    expect(summarize([]).missing).toEqual(["installation_photo", "invoice"]);
    const s = summarize([{ doc_type: "installation_photo" }, { doc_type: "installation_photo" }, { doc_type: "other" }]);
    expect(s.counts).toEqual({ installation_photo: 2, invoice: 0, other: 1 });
    expect(s.missing).toEqual(["invoice"]);
    expect(s.complete).toBe(false);
    expect(summarize([{ doc_type: "invoice" }, { doc_type: "installation_photo" }]).complete).toBe(true);
  });

  const base = { userId: "u1", dealerOfFile: false, salespersonIds: [] as string[], lenderOfFile: false };

  it("access: staff manage, dealer + salesperson upload, lender views, others none", () => {
    for (const role of ["admin", "sales_head", "ceo", "business_head"]) {
      expect(postSanctionAccess({ ...base, role })).toBe("manage");
    }
    expect(postSanctionAccess({ ...base, role: "dealer", dealerOfFile: true })).toBe("upload");
    expect(postSanctionAccess({ ...base, role: "dealer", dealerOfFile: false })).toBe("none");
    // a dealer is never let in through the salesperson arm
    expect(postSanctionAccess({ ...base, role: "dealer", salespersonIds: ["u1"] })).toBe("none");
    expect(postSanctionAccess({ ...base, role: "asm", salespersonIds: ["u9", "u1"] })).toBe("upload");
    expect(postSanctionAccess({ ...base, role: "inside_sales_rep", salespersonIds: ["u9"] })).toBe("none");
    expect(postSanctionAccess({ ...base, role: "nbfc_partner", lenderOfFile: true })).toBe("view");
    expect(postSanctionAccess({ ...base, role: "nbfc_partner", lenderOfFile: false })).toBe("none");
  });

  it("remove: staff any file, uploaders their own, viewers nothing", () => {
    expect(mayRemove("manage", "u1", "u2")).toBe(true);
    expect(mayRemove("upload", "u1", "u1")).toBe(true);
    expect(mayRemove("upload", "u1", "u2")).toBe(false);
    expect(mayRemove("upload", "u1", null)).toBe(false);
    expect(mayRemove("view", "u1", "u1")).toBe(false);
  });
});
