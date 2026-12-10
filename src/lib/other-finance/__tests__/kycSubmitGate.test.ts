import { describe, expect, it } from "vitest";

import { decideKycSubmitWalletGate } from "../kyc-submit-gate";

describe("Other Finance — wallet gate on Submit for verification", () => {
    it("does not apply to iTarang-finance or cash files", () => {
        expect(decideKycSubmitWalletGate({ paymentMethod: "finance", charge: 40, balance: 0, alreadyCharged: false }).applies).toBe(false);
        expect(decideKycSubmitWalletGate({ paymentMethod: "cash", charge: 40, balance: 0, alreadyCharged: false }).applies).toBe(false);
    });

    it("tells the dealer what will be deducted when the wallet covers it", () => {
        const g = decideKycSubmitWalletGate({ paymentMethod: "other_finance", charge: 40, balance: 100, alreadyCharged: false });
        expect(g.applies).toBe(true);
        expect(g.ok).toBe(true);
        expect(g.message).toContain("₹40 will be deducted from your wallet");
    });

    it("blocks with a recharge message when the balance is short or zero", () => {
        for (const balance of [0, 39.99]) {
            const g = decideKycSubmitWalletGate({ paymentMethod: "other_finance", charge: 40, balance, alreadyCharged: false });
            expect(g.ok).toBe(false);
            expect(g.message).toMatch(/below the ₹40 document verification charge/);
            expect(g.message).toMatch(/Recharge/);
            expect(g.rechargeUrl).toBe("/dealer-portal/other-finance/wallet");
        }
    });

    it("lets a re-submit through once the charge was already taken, and when the charge is zero", () => {
        expect(decideKycSubmitWalletGate({ paymentMethod: "other_finance", charge: 40, balance: 0, alreadyCharged: true }).ok).toBe(true);
        expect(decideKycSubmitWalletGate({ paymentMethod: "other_finance", charge: 0, balance: 0, alreadyCharged: false }).ok).toBe(true);
    });
});

describe("E-408 modes", () => {
  it("full-file wording and refusal", () => {
    const ok = decideKycSubmitWalletGate({ paymentMethod: "other_finance", mode: "full_file", charge: 300, balance: 500, alreadyCharged: false });
    expect(ok.ok).toBe(true);
    expect(ok.message).toContain("complete file");
    const short = decideKycSubmitWalletGate({ paymentMethod: "other_finance", mode: "full_file", charge: 300, balance: 100, alreadyCharged: false });
    expect(short.ok).toBe(false);
    expect(short.message).toContain("one-time file fee");
  });
  it("step wording is itemised", () => {
    const g = decideKycSubmitWalletGate({ paymentMethod: "other_finance", mode: "step", charge: 120, balance: 500, alreadyCharged: false, breakdown: "Aadhaar ₹20 · PAN ₹20", laterCharge: 60 });
    expect(g.message).toContain("Aadhaar ₹20");
    expect(g.message).toContain("at dispatch");
  });
  it("never applies to iTarang Finance", () => {
    expect(decideKycSubmitWalletGate({ paymentMethod: "finance", mode: "full_file", charge: 300, balance: 0, alreadyCharged: false }).applies).toBe(false);
  });
});
