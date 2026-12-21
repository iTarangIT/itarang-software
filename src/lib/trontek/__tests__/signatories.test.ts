import { beforeEach, describe, expect, it } from "vitest";

import { validateStep } from "@/components/onboarding/onboardingSchemas";
import { useOnboardingStore } from "@/store/onboardingStore";

const store = () => useOnboardingStore.getState();
const step5 = () =>
  validateStep({ ...store(), step: 5, finance: { ...store().finance, enableFinance: "yes" } } as never) as Record<string, string>;

describe("company signatories (E-410)", () => {
  beforeEach(() => store().chooseCompany("itarang"));

  it("are named after the company the dealer joins", () => {
    expect(step5().itarangSignatory1_name).toBe("iTarang signatory 1 name is required");
    store().chooseCompany("trontek");
    expect(step5().itarangSignatory1_name).toBe("Trontek signatory 1 name is required");
  });

  it("are cleared when the company changes, and kept when only the code does", () => {
    const name = () => store().agreement.itarangSignatory1.name;
    store().setField("agreement", "itarangSignatory1", { ...store().agreement.itarangSignatory1, name: "Asha" });
    store().chooseCompany("itarang");
    expect(name()).toBe("Asha");
    store().chooseCompany("trontek", "TRN-TA01");
    expect(name()).toBe("");
    store().setField("agreement", "itarangSignatory1", { ...store().agreement.itarangSignatory1, name: "Ravi" });
    store().chooseCompany("trontek", "TRN-TA02");
    expect(name()).toBe("Ravi");
  });
});
