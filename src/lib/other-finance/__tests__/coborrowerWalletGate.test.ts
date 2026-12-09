import { describe, expect, it } from "vitest";
import { decideCoBorrowerWalletGate } from "../coborrower-charge-rules";

const base = { paymentMethod: "other_finance", hasPlan: true, charge: 40, balance: 100, alreadyCharged: false };

describe("decideCoBorrowerWalletGate (9 Dec 2026)", () => {
  it("does not apply to iTarang Finance / cash, or before the file exists", () => {
    expect(decideCoBorrowerWalletGate({ ...base, paymentMethod: "finance", balance: 0 })).toMatchObject({ applies: false, ok: true });
    expect(decideCoBorrowerWalletGate({ ...base, paymentMethod: "cash", balance: 0 })).toMatchObject({ applies: false, ok: true });
    expect(decideCoBorrowerWalletGate({ ...base, hasPlan: false, balance: 0 })).toMatchObject({ applies: false, ok: true });
  });

  it("enough balance → says what the co-borrower's checks will cost", () => {
    const g = decideCoBorrowerWalletGate(base);
    expect(g).toMatchObject({ applies: true, ok: true, charge: 40 });
    expect(g.message).toContain("₹40 will be deducted from your wallet for the co-borrower's document verification");
  });

  it("short wallet → refused with a recharge message", () => {
    const g = decideCoBorrowerWalletGate({ ...base, balance: 39 });
    expect(g.ok).toBe(false);
    expect(g.message).toContain("Recharge the wallet");
  });

  it("already charged on this file, or a ₹0 charge → never blocks", () => {
    expect(decideCoBorrowerWalletGate({ ...base, balance: 0, alreadyCharged: true }).ok).toBe(true);
    expect(decideCoBorrowerWalletGate({ ...base, balance: 0, charge: 0 }).ok).toBe(true);
  });
});
