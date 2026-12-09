import { describe, expect, it } from "vitest";
import { decideDispatchWalletGate } from "../dispatch-wallet-gate";

describe("decideDispatchWalletGate (9 Dec 2026)", () => {
  it("does not apply to iTarang Finance or cash leads", () => {
    for (const pm of ["finance", "cash", null]) {
      const g = decideDispatchWalletGate({ paymentMethod: pm, charge: 60, balance: 0, alreadyCharged: false });
      expect(g.applies).toBe(false);
      expect(g.ok).toBe(true);
    }
  });

  it("enough balance → tells the dealer what will be deducted", () => {
    const g = decideDispatchWalletGate({ paymentMethod: "other_finance", charge: 60, balance: 100, alreadyCharged: false });
    expect(g).toMatchObject({ applies: true, ok: true, charge: 60, balance: 100 });
    expect(g.message).toContain("will be deducted from your wallet for dispatch");
    expect(g.message).toContain("₹60");
  });

  it("balance exactly the charge is enough", () => {
    expect(decideDispatchWalletGate({ paymentMethod: "other_finance", charge: 60, balance: 60, alreadyCharged: false }).ok).toBe(true);
  });

  it("short wallet → refused with a recharge message", () => {
    const g = decideDispatchWalletGate({ paymentMethod: "other_finance", charge: 60, balance: 40, alreadyCharged: false });
    expect(g.ok).toBe(false);
    expect(g.message).toContain("Recharge the wallet");
  });

  it("already charged or no charge set → never blocks", () => {
    expect(decideDispatchWalletGate({ paymentMethod: "other_finance", charge: 60, balance: 0, alreadyCharged: true }).ok).toBe(true);
    expect(decideDispatchWalletGate({ paymentMethod: "other_finance", charge: 0, balance: 0, alreadyCharged: false }).ok).toBe(true);
  });
});
