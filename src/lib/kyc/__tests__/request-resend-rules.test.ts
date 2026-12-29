import { describe, expect, it } from "vitest";
import { resendSummary } from "../request-resend-rules";

describe("resend result", () => {
  it("names who got it", () => {
    expect(resendSummary([{ name: "Nidhi", state: "sent" }, { name: "Shop", state: "nudged" }])).toEqual({ ok: true, message: "Sent on WhatsApp to Nidhi, Shop." });
  });
  it("never calls a failed or waiting message sent", () => {
    expect(resendSummary([{ name: "Nidhi", state: "failed" }])).toEqual({ ok: false, message: "WhatsApp to Nidhi failed." });
    expect(resendSummary([{ name: "Nidhi", state: "nudge_failed" }]).ok).toBe(false);
    expect(resendSummary([{ name: "Nidhi", state: "parked_silent" }])).toEqual({ ok: false, message: "Nidhi will get it when they next message iTarang on WhatsApp." });
  });
  it("says so when nobody was reached", () => {
    expect(resendSummary([])).toEqual({ ok: false, message: "Nobody could be reached on WhatsApp for this file." });
  });
});
