import { describe, expect, it } from "vitest";

import { isOtherFinance, routesToNbfc } from "../payment-method";

describe("routesToNbfc", () => {
  it("iTarang Finance goes to the NBFCs", () => {
    expect(routesToNbfc("finance")).toBe(true);
    expect(routesToNbfc(" Finance ")).toBe(true);
  });
  it("Other Finance (dealer-managed, 7 Dec), cash, dealer finance and empty do not", () => {
    for (const pm of ["other_finance", " Other_Finance ", "cash", "dealer_finance", "", null, undefined]) expect(routesToNbfc(pm)).toBe(false);
  });
  it("isOtherFinance", () => {
    expect(isOtherFinance("other_finance")).toBe(true);
    expect(isOtherFinance(" Other_Finance ")).toBe(true);
    expect(isOtherFinance("finance")).toBe(false);
  });
});
