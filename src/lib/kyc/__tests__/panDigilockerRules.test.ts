import { describe, expect, it } from "vitest";
import { coBorrowerPanDue, matchTableDob } from "../pan-digilocker-rules";

const now = new Date("2026-12-30T10:00:00Z");
const session = { with_pan: true, consent_given_at: "2026-12-30T09:55:00Z", aadhaarData: { name: "A" } };
const row = (status: string, over: object = {}) => ({ status, api_provider: "decentro", admin_action: null, updated_at: "2026-12-30T09:00:00Z", ...over });

describe("coBorrowerPanDue", () => {
  it("reads the PAN once the Aadhaar is in", () => {
    expect(coBorrowerPanDue(session, row("initiating"), now)).toBe(true);
    expect(coBorrowerPanDue(session, null, now)).toBe(true);
    expect(coBorrowerPanDue(session, row("failed"), now)).toBe(true); // failed by number before the consent
  });
  it("waits for consent, the Aadhaar and a link that asked for the PAN", () => {
    expect(coBorrowerPanDue({ ...session, consent_given_at: null }, null, now)).toBe(false);
    expect(coBorrowerPanDue({ ...session, aadhaarData: {} }, null, now)).toBe(false);
    expect(coBorrowerPanDue({ ...session, with_pan: false }, null, now)).toBe(false);
    expect(coBorrowerPanDue({ ...session, with_pan: undefined }, null, now)).toBe(false);
  });
  it("stops an hour after consent", () => {
    expect(coBorrowerPanDue({ ...session, consent_given_at: "2026-12-30T08:59:00Z" }, null, now)).toBe(false);
  });
  it("never repeats an answer or undoes a decision", () => {
    const after = { updated_at: "2026-12-30T09:56:00Z" };
    expect(coBorrowerPanDue(session, row("success"), now)).toBe(false);
    expect(coBorrowerPanDue(session, row("initiating", { admin_action: "accepted" }), now)).toBe(false);
    expect(coBorrowerPanDue(session, row("failed", after), now)).toBe(false);
    expect(coBorrowerPanDue(session, row("pending", { ...after, api_provider: "decentro_digilocker" }), now)).toBe(false);
  });
  it("leaves a read that is still going, and picks up a dead one", () => {
    expect(coBorrowerPanDue(session, row("in_progress", { updated_at: "2026-12-30T09:59:30Z" }), now)).toBe(false);
    expect(coBorrowerPanDue(session, row("in_progress"), now)).toBe(true);
  });
});

describe("matchTableDob", () => {
  it("gives one form for the same day", () => {
    const want = matchTableDob("1990-01-05");
    expect(want).toBe("05 Jan 1990");
    expect(matchTableDob("05-01-1990")).toBe(want);
    expect(matchTableDob("05/01/1990")).toBe(want);
  });
  it("leaves anything else alone", () => {
    expect(matchTableDob("5 January")).toBe("5 January");
    expect(matchTableDob("")).toBe("");
  });
});
