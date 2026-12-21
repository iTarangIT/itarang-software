import { describe, expect, it } from "vitest";

import { decidePartner, readCompanyChoice } from "../companyChoice";

describe("the onboarding company question", () => {
  it("reads the answer, and an older form that does not ask as no answer", () => {
    expect(readCompanyChoice({})).toBeNull();
    expect(readCompanyChoice({ onboardingCompany: "other" })).toBeNull();
    expect(readCompanyChoice({ onboardingCompany: "itarang", executiveCode: "TRN-RS01" })).toEqual({ company: "itarang", code: null });
    expect(readCompanyChoice({ onboardingCompany: "trontek", executiveCode: " TRN-RS01 " })).toEqual({ company: "trontek", code: "TRN-RS01" });
    expect(readCompanyChoice({ onboardingCompany: "trontek", executiveCode: 5 })).toEqual({ company: "trontek", code: null });
  });

  const trontek = { company: "trontek", code: null } as const;
  const itarang = { company: "itarang", code: null } as const;

  it("lets the dealer decide while it is a draft", () => {
    expect(decidePartner({ choice: trontek, status: null, tagged: false })).toEqual({ partner: true, mayChange: true });
    expect(decidePartner({ choice: itarang, status: "draft", tagged: true })).toEqual({ partner: false, mayChange: true });
  });

  it("ignores the browser once the application was submitted", () => {
    for (const status of ["submitted", "correction_requested", "approved"]) {
      expect(decidePartner({ choice: trontek, status, tagged: false })).toEqual({ partner: false, mayChange: false });
      expect(decidePartner({ choice: itarang, status, tagged: true })).toEqual({ partner: true, mayChange: false });
    }
  });

  it("treats no answer as iTarang unless the draft is already Trontek's", () => {
    expect(decidePartner({ choice: null, status: null, tagged: false }).partner).toBe(false);
    expect(decidePartner({ choice: null, status: "draft", tagged: true }).partner).toBe(true);
  });
});
