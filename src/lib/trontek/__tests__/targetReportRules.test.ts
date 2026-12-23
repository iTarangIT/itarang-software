import { describe, expect, it } from "vitest";

import { readReward, reportCsv, resultOf, rewardForViewer, targetMet, type ReportRow } from "../targetReportRules";

const count = { target: 10, perDay: false };

describe("targetMet", () => {
  it("needs the whole month's number", () => {
    expect(targetMet({ ...count, actual: 9 }, false)).toBe(false);
    expect(targetMet({ ...count, actual: 10 }, false)).toBe(true);
  });
  it("is never met by an unmeasured figure or a zero target", () => {
    expect(targetMet({ ...count, actual: null }, true)).toBe(false);
    expect(targetMet({ target: 0, actual: 5, perDay: false }, true)).toBe(false);
  });
  it("counts a daily average only once the month is over", () => {
    expect(targetMet({ target: 40, actual: 50, perDay: true }, false)).toBe(false);
    expect(targetMet({ target: 40, actual: 50, perDay: true }, true)).toBe(true);
  });
});

it("resultOf", () => {
  expect(resultOf([]).result).toBe("not_yet");
  expect(resultOf([{ met: false }]).result).toBe("not_yet");
  expect(resultOf([{ met: true }, { met: false }])).toEqual({ met: 1, total: 2, result: "partly" });
  expect(resultOf([{ met: true }]).result).toBe("achieved");
});

describe("readReward", () => {
  it("takes any amount, with everything else optional", () => {
    expect(readReward({ amount: "₹1,000" })).toEqual({ amount: 1000, voucherCode: null, voucherLink: null, details: null });
  });
  it("refuses no amount, a negative one and a link that is not http(s)", () => {
    for (const amount of ["", "0", "-200", "abc"]) expect(typeof readReward({ amount })).toBe("string");
    expect(typeof readReward({ amount: 200, voucherLink: "javascript:alert(1)" })).toBe("string");
  });
});

const reward = { amount: 500, voucherCode: "AB-12", voucherLink: "https://a.in/x", details: "PIN 1", voucherHidden: false, by: "A", at: "" };

it("keeps the voucher from a Trontek sales manager only", () => {
  expect(rewardForViewer(reward, "trontek_manager")).toMatchObject({ amount: 500, voucherCode: null, voucherLink: null, details: null, voucherHidden: true });
  expect(rewardForViewer(reward, "ceo")).toEqual(reward);
});

it("the CSV has the amount once per person and never the voucher", () => {
  const t = { label: "KYC", target: 2, actual: 2, perDay: false, money: false, unit: null, met: true };
  const row: ReportRow = { executiveId: "e", name: "R", managerName: "M", targets: [t, t], met: 2, total: 2, result: "achieved", reward };
  const csv = reportCsv("2026-12", [row]);
  expect(csv.match(/500\.00/g)).toHaveLength(1);
  expect(csv).not.toMatch(/AB-12|a\.in|PIN 1/);
});
