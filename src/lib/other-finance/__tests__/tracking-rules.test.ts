import { describe, expect, it } from "vitest";
import { buildTracking, eventsFromRows, sideOf, toneOf, whereNow, type LogLine, type Person, type TrackRows } from "../tracking-rules";

const people: Record<string, Person> = {
  d1: { name: "Dealer One", role: "dealer", type: "dealer" },
  s1: { name: "Sales Head", role: "sales_head", type: "itarang" },
};
const who = (id: string | null | undefined) => (id ? (people[id] ?? null) : null);
const log = (at: string, line: string, over: Partial<LogLine> = {}): LogLine => ({ at, line, byName: "Dealer One", byRole: "dealer", actorType: "dealer", channel: "web", ...over });
const run = (rows: TrackRows, lines: LogLine[] = []) => buildTracking(lines, eventsFromRows(rows, who));

const link = { status: "document_fetched", link_sent_at: "2026-12-10T05:00:00Z", link_opened_at: null, customer_authorized_at: "2026-12-10T06:00:00Z", expires_at: "2026-12-12T05:00:00Z", updated_at: "2026-12-10T06:01:00Z", sms_delivered_at: null, sms_failed_reason: null };

describe("Other/Self Finance tracking", () => {
  it("shows the customer's Aadhaar steps, newest first", () => {
    const e = run({ digilocker: [link] });
    expect(e.map((x) => x.line)).toEqual(["Customer gave permission in DigiLocker (Aadhaar)", "Aadhaar (DigiLocker) link sent to the customer"]);
    expect(sideOf(e[0])).toBe("customer");
    expect(sideOf({ actorType: "house" })).toBe("dealer");
    expect(e[1].customerStep).toBe(true);
  });

  it("does not tell a step twice when the log has it, but keeps another one", () => {
    const sent = log("2026-12-10T05:00:20Z", "DigiLocker (Aadhaar) request sent (passed)");
    expect(run({ digilocker: [link] }, [sent]).filter((e) => /sent/.test(e.line))).toHaveLength(1);
    const later = { ...link, link_sent_at: "2026-12-11T05:00:00Z", customer_authorized_at: null };
    expect(run({ digilocker: [link, later] }, [sent]).filter((e) => /sent/.test(e.line))).toHaveLength(2);
    const co = log("2026-12-10T05:00:20Z", "DigiLocker (Aadhaar) request sent (co-borrower) (passed)");
    expect(run({ digilocker: [link] }, [co]).filter((e) => /sent/.test(e.line))).toHaveLength(2);
  });

  it("a failed Aadhaar step is not blamed on the customer, and a new link is told once", () => {
    const failed = { ...link, status: "failed", customer_authorized_at: null };
    const e = run({ digilocker: [failed] }, [log("2026-12-10T05:00:05Z", "Other/Self Finance · New Aadhaar link made for the customer")]);
    expect(e).toHaveLength(2);
    expect(e[0]).toMatchObject({ actorType: "system", customerStep: true, tone: "bad" });
  });

  it("consent already in the log is not repeated", () => {
    const c = { consent_for: "primary", consent_status: "verified", link_sent_at: null, signed_at: "2026-12-10T05:00:00Z", verified_at: null, verified_by: null, verification_source: null, rejected_at: null, rejected_by: null, rejection_reason: null };
    expect(run({ consents: [c] })).toHaveLength(1);
    expect(run({ consents: [c] }, [log("2026-12-10T05:00:01Z", "Entered the customer's consent code (consent verified)")])).toHaveLength(1);
  });

  it("messages that were never sent are not steps", () => {
    const m = (status: string) => ({ kind: "received", channel: "sms", status, error: null, created_at: "2026-12-10T05:00:00Z" });
    expect(run({ messages: [m("skipped"), m("sent")] }).map((e) => e.line)).toEqual(["SMS sent to the customer: EMI payment received"]);
  });

  it("names who decided a battery request and who took a payment", () => {
    const e = run({
      devices: [{ type: "off", reason: "emis_overdue", status: "rejected", raised_by: "d1", raised_via: "web", created_at: "2026-12-10T05:00:00Z", expires_at: null, decided_by: "s1", decided_at: "2026-12-10T06:00:00Z", decision_reason: "call first", command_sent_at: null, acked_at: null, failed_reason: null, updated_at: null }],
      payments: [{ kind: "emi", amount: "2000", mode: "upi", recorded_at: "2026-12-10T04:00:00Z", recorded_by: "d1", recorded_by_name: null, channel: "whatsapp", reversed_at: null, reversed_by: null, reversal_reason: null }],
    });
    expect(e.map((x) => [x.line, x.byName, x.tone])).toEqual([
      ["Request to switch the battery off rejected — call first", "Sales Head", "bad"],
      ["Dealer asked iTarang to switch the battery off — EMIs overdue", "Dealer One", "wait"],
      ["EMI payment of ₹2,000 recorded (upi)", "Dealer One", "good"],
    ]);
  });

  it("colours log lines", () => {
    expect(toneOf("Submitted the KYC for verification")).toBe("good");
    expect(toneOf("Other/Self Finance · Credit report failed — x")).toBe("bad");
    expect(toneOf("Sent the consent code to the customer (sms)")).toBe("wait");
    expect(toneOf("Uploaded pan card")).toBe("info");
    expect(toneOf("Skipped Cancelled cheque / passbook: later")).toBe("wait");
    expect(run({}, [log("2026-12-10T05:00:00Z", "DigiLocker (Aadhaar) request sent (passed)")])[0].line).toBe("DigiLocker (Aadhaar) request sent");
  });

  it("says whose turn it is", () => {
    const base = { status: "checks_pending", submitted: false, consentDone: false, aadhaarLinkLive: false, planEntered: false, otpVerified: false, requestedDoc: null };
    expect(whereNow(base).waitingOn).toBe("customer");
    expect(whereNow({ ...base, consentDone: true }).waitingOn).toBe("dealer");
    expect(whereNow({ ...base, consentDone: true, submitted: true, aadhaarLinkLive: true }).waitingOn).toBe("customer");
    expect(whereNow({ ...base, status: "report_pending" }).waitingOn).toBe("itarang");
    expect(whereNow({ ...base, status: "approved", planEntered: true, otpVerified: true }).text).toMatch(/dispatch/);
  });
});
