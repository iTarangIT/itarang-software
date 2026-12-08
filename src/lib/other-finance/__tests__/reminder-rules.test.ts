import { describe, expect, it } from "vitest";
import { FALLBACK_TEXT, daysFromDue, dedupeKey, fillReminder, kindForOffset } from "../reminder-rules";

describe("kindForOffset — EMI SMS kinds reused", () => {
  it("maps the day offsets", () => {
    expect(kindForOffset(-3)).toBe("due_3d");
    expect(kindForOffset(0)).toBe("due_today");
    expect(kindForOffset(1)).toBe("overdue_1");
    expect(kindForOffset(3)).toBe("overdue_3");
    expect(kindForOffset(7)).toBe("overdue_7");
  });
  it("other offsets send nothing", () => {
    expect(kindForOffset(-2)).toBeNull();
    expect(kindForOffset(2)).toBeNull();
    expect(kindForOffset(30)).toBeNull();
  });
});

describe("daysFromDue", () => {
  it("positive after the due date, negative before", () => {
    expect(daysFromDue("2026-12-05", "2026-12-08")).toBe(3);
    expect(daysFromDue("2026-12-11", "2026-12-08")).toBe(-3);
    expect(daysFromDue("2026-12-08", "2026-12-08")).toBe(0);
  });
});

describe("dedupeKey", () => {
  it("one per anchor · kind · channel", () => {
    expect(dedupeKey({ installmentId: "i1", planId: "p1", kind: "due_today", channel: "sms" })).toBe("inst:i1|due_today|sms");
    expect(dedupeKey({ paymentId: "pay1", planId: "p1", kind: "received", channel: "whatsapp" })).toBe("pay:pay1|received|whatsapp");
    expect(dedupeKey({ planId: "p1", kind: "x", channel: "sms" })).toBe("plan:p1|x|sms");
  });
});

describe("fillReminder", () => {
  it("fills every placeholder and leaves unknown ones empty", () => {
    const v = { name: "Ramesh", amount: "8,251", due_date: "05 Dec 2026", lender: "Ayansh Motors", next_due_date: "05 Jan 2027", days_overdue: "3", total_due: "8,251", pending_emis: "1", paid_date: "08 Dec 2026" };
    const t = fillReminder(FALLBACK_TEXT.overdue_3, v);
    expect(t).toMatch(/Ramesh/);
    expect(t).toMatch(/Ayansh Motors/);
    expect(t).not.toMatch(/\{/);
    expect(fillReminder("Hi {name} {unknown}", v)).toBe("Hi Ramesh ");
  });
  it("fallback texts exist for all six kinds", () => {
    expect(Object.keys(FALLBACK_TEXT).sort()).toEqual(["due_3d", "due_today", "overdue_1", "overdue_3", "overdue_7", "received"]);
  });
});
