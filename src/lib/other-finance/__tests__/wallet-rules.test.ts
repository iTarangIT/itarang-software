import { describe, expect, it } from "vitest";
import { DEFAULT_OTHER_FINANCE_PRICES, insufficientFundsMessage, mergePrices, normalizeOtherFinancePrices, priceLines, summarize } from "../rules";

// The original worked example (₹40 + ₹60 = ₹100 a file) with the E-408 per-check prices set to 0.
const prices = mergePrices({ ...DEFAULT_OTHER_FINANCE_PRICES, verification_prices: { aadhaar: 0, pan: 0, bank: 0, rc: 0 } }, null);

describe("prices", () => {
  it("defaults = doc worked example, ₹100 per file", () => {
    expect(prices.processing_charge).toBe(40);
    expect(prices.disbursal_charge).toBe(60);
    expect(prices.per_file).toBe(100);
    expect(prices.overridden).toEqual([]);
  });
  it("a dealer override replaces only what it sets", () => {
    const p = mergePrices(DEFAULT_OTHER_FINANCE_PRICES, { processing_charge: "25", disbursal_charge: null, access_months: 6 });
    expect(p.processing_charge).toBe(25);
    expect(p.disbursal_charge).toBe(60);
    expect(p.access_months).toBe(6);
    expect(p.overridden).toEqual(["processing_charge", "access_months"]);
  });
  it("normalize ignores junk and negatives", () => {
    const p = normalizeOtherFinancePrices({ processing_charge: -5, disbursal_charge: "abc", access_months: 0 });
    expect(p).toEqual(DEFAULT_OTHER_FINANCE_PRICES);
  });
});

describe("walletSummary rules", () => {
  it("₹1,000 = 10 files, not low, not blocked", () => {
    const s = summarize("DLR-001", 1000, prices, null);
    expect(s.files_left).toBe(10);
    expect(s.low).toBe(false);
    expect(s.blocked).toBe(false);
  });
  it("₹160 = 1 file → low (< 2) but not blocked", () => {
    const s = summarize("DLR-001", 160, prices, null);
    expect(s.files_left).toBe(1);
    expect(s.low).toBe(true);
    expect(s.blocked).toBe(false);
  });
  it("₹30 < processing charge → blocked", () => {
    const s = summarize("DLR-001", 30, prices, null);
    expect(s.files_left).toBe(0);
    expect(s.blocked).toBe(true);
  });
  it("INSUFFICIENT_FUNDS wording matches the NBFC wallet pattern", () => {
    expect(insufficientFundsMessage(60, 100)).toBe(
      "Wallet balance ₹60 is too low — this action needs ₹100. Please top up the wallet and try again.",
    );
  });
});

describe("E-408 charge modes", () => {
  const base = mergePrices(DEFAULT_OTHER_FINANCE_PRICES, null);
  it("step mode by default: every check + report + disbursal", () => {
    expect(base.charge_mode).toBe("step");
    expect(base.step_total).toBe(20 * 4 + 40 + 60);
    expect(base.per_file).toBe(180);
    expect(base.upfront).toBe(120);
    expect(priceLines(base).map((l) => l.amount)).toEqual([20, 20, 20, 20, 40, 60]);
  });
  it("a dealer may pick full-file with his own fee", () => {
    const p = mergePrices(DEFAULT_OTHER_FINANCE_PRICES, { charge_mode: "full_file", full_file_charge: "250" });
    expect(p.charge_mode).toBe("full_file");
    expect(p.per_file).toBe(250);
    expect(p.upfront).toBe(250);
    expect(p.overridden).toContain("full_file_charge");
    expect(summarize("D", 240, p, null).blocked).toBe(true);
    expect(summarize("D", 500, p, null).files_left).toBe(2);
  });
  it("per-check overrides are partial", () => {
    const p = mergePrices(DEFAULT_OTHER_FINANCE_PRICES, { verification_prices: { aadhaar: 50 } });
    expect(p.verification_prices).toEqual({ aadhaar: 50, pan: 20, bank: 20, rc: 20 });
  });
  it("junk charge mode falls back to the Settings default", () => {
    const p = mergePrices({ ...DEFAULT_OTHER_FINANCE_PRICES, default_charge_mode: "full_file" }, { charge_mode: "weekly" });
    expect(p.charge_mode).toBe("full_file");
  });
});
