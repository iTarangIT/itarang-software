import { describe, expect, it } from "vitest";
import {
  buildEmployeeDays,
  dayKey,
  engagementOf,
  eventKindOf,
  isQuestion,
  istDayOf,
  istDaysBetween,
  minutesText,
  personKeyOf,
  redactDigits,
  sessionize,
  summarizePeople,
  type WaEvent,
} from "../waAdoptionRules";

const at = (hhmm: string, day = "2026-12-05") => new Date(`${day}T${hhmm}:00+05:30`).toISOString();

function ev(p: Partial<WaEvent> & { at: string }): WaEvent {
  return {
    channel: "assistant",
    actorKey: "u:sonu",
    actorName: "Sonu",
    actorRole: "asm",
    actorKind: "employee",
    direction: "in",
    kind: "text",
    text: "kal ka plan batao",
    ...p,
  };
}

describe("istDayOf / istDaysBetween", () => {
  it("buckets 01:30 IST into the IST day, not the UTC one", () => {
    expect(istDayOf("2026-12-04T20:00:00Z")).toBe("2026-12-05"); // 01:30 IST next day
    expect(istDayOf("2026-12-05T18:29:00Z")).toBe("2026-12-05"); // 23:59 IST
  });
  it("lists every day inclusive and tolerates a reversed range", () => {
    expect(istDaysBetween("2026-12-01", "2026-12-03")).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
    expect(istDaysBetween("2026-12-03", "2026-12-01")).toEqual([]);
  });
});

describe("redactDigits", () => {
  it("keeps the last 4 of a phone / Aadhaar and hides a 6-digit code whole", () => {
    expect(redactDigits("call 9876543210 today")).toBe("call ••••••3210 today");
    expect(redactDigits("LINK 482913")).toBe("LINK ••••••");
    expect(redactDigits("flat 12345")).toBe("flat 12345");
  });
  it("masks an e-mail address but keeps its domain", () => {
    expect(redactDigits("mail durgavatitraders123@gmail.com today")).toBe(`mail du${"•".repeat(17)}@gmail.com today`);
    expect(redactDigits("a@b.co")).toBe("a•@b.co");
  });
});

describe("isQuestion", () => {
  it("counts typed and spoken words, not taps, media or LINK codes", () => {
    expect(isQuestion(ev({ at: at("10:00") }))).toBe(true);
    expect(isQuestion(ev({ at: at("10:00"), kind: "voice", text: "remark update kar do" }))).toBe(true);
    expect(isQuestion(ev({ at: at("10:00"), kind: "tap", text: "Confirm" }))).toBe(false);
    expect(isQuestion(ev({ at: at("10:00"), kind: "media", text: null }))).toBe(false);
    expect(isQuestion(ev({ at: at("10:00"), text: "LINK 123456", handling: "link_ok" }))).toBe(false);
    expect(isQuestion(ev({ at: at("10:00"), text: "   " }))).toBe(false);
    expect(isQuestion(ev({ at: at("10:00"), direction: "out" }))).toBe(false);
  });
});

describe("eventKindOf", () => {
  it("maps both tables' type vocabularies", () => {
    expect(eventKindOf("audio", "in")).toBe("voice");
    expect(eventKindOf("interactive", "in")).toBe("tap");
    expect(eventKindOf("buttons", "out")).toBe("other");
    expect(eventKindOf("document", "in")).toBe("media");
    expect(eventKindOf("template", "out")).toBe("template");
    expect(eventKindOf("location_request", "out")).toBe("location");
    expect(eventKindOf(null, "in")).toBe("other");
  });
});

describe("sessionize", () => {
  it("splits on a gap over 30 minutes and floors a one-message session at 1 minute", () => {
    const s = sessionize([
      ev({ at: at("10:00") }),
      ev({ at: at("10:00"), direction: "out", text: "Plan: ..." }),
      ev({ at: at("10:20"), text: "Aditya Tile ka remark" }),
      ev({ at: at("10:51"), text: "pohunch gaya" }), // 31 min after 10:20 → new session
    ]);
    expect(s).toHaveLength(2);
    expect(s[0].inbound).toBe(2);
    expect(s[0].outbound).toBe(1);
    expect(s[0].minutes).toBe(20);
    expect(s[0].questions.map((q) => q.text)).toEqual(["kal ka plan batao", "Aditya Tile ka remark"]);
    expect(s[1].minutes).toBe(1);
  });
  it("a run of outbound-only messages is kept with 0 minutes (pushed, not a session)", () => {
    const s = sessionize([ev({ at: at("19:00"), direction: "out", text: "Reminder" })]);
    expect(s).toHaveLength(1);
    expect(s[0].inbound).toBe(0);
    expect(s[0].minutes).toBe(0);
  });
  it("sorts unordered input", () => {
    const s = sessionize([ev({ at: at("10:05") }), ev({ at: at("10:00") })]);
    expect(s).toHaveLength(1);
    expect(s[0].start).toBe(at("10:00"));
  });
});

describe("engagementOf", () => {
  const base = { inbound: 1, outbound: 1, questions: 0, taps: 0, media: 0, toolCalls: 0, actions: 0 };
  it("tells active from opened from pushed from none", () => {
    expect(engagementOf({ ...base, inbound: 0, outbound: 0 })).toBe("none");
    expect(engagementOf({ ...base, inbound: 0 })).toBe("pushed");
    expect(engagementOf({ ...base, questions: 1 })).toBe("opened");
    expect(engagementOf({ ...base, questions: 2 })).toBe("active");
    expect(engagementOf({ ...base, toolCalls: 1 })).toBe("active");
    expect(engagementOf({ ...base, media: 1 })).toBe("active");
    expect(engagementOf({ ...base, taps: 4 })).toBe("opened");
    expect(engagementOf({ ...base, taps: 5 })).toBe("active");
  });
});

describe("buildEmployeeDays", () => {
  it("one row per person × number × IST day, with tool calls joined by dayKey", () => {
    const events = [
      ev({ at: at("10:00") }),
      ev({ at: at("10:01"), direction: "out" }),
      ev({ at: at("10:02"), text: "Gayatri Enterprises remark update karo 9876543210", kind: "voice" }),
      ev({ at: at("23:50", "2026-12-04"), text: "late night" }), // previous IST day
      ev({ at: at("11:00"), actorKey: "p:919217094344", actorName: "Nidhi Pathak", channel: "onboarding", kind: "tap", text: "docs_skip" }),
      ev({ at: at("11:01"), actorKey: "p:919217094344", actorName: "Nidhi Pathak", channel: "onboarding", kind: "media", text: null }),
    ];
    const toolCalls = new Map([[dayKey("u:sonu", "assistant", "2026-12-05"), 2]]);
    const rows = buildEmployeeDays(events, { toolCalls });
    expect(rows).toHaveLength(3);
    const sonu5 = rows.find((r) => r.actorKey === "u:sonu" && r.day === "2026-12-05")!;
    expect(sonu5.sessions).toBe(1);
    expect(sonu5.minutes).toBe(2);
    expect(sonu5.questions.map((q) => q.text)).toEqual(["kal ka plan batao", "Gayatri Enterprises remark update karo ••••••3210"]);
    expect(sonu5.voice).toBe(1);
    expect(sonu5.toolCalls).toBe(2);
    expect(sonu5.engagement).toBe("active");
    const sonu4 = rows.find((r) => r.actorKey === "u:sonu" && r.day === "2026-12-04")!;
    expect(sonu4.engagement).toBe("opened");
    const nidhi = rows.find((r) => r.channel === "onboarding")!;
    expect(nidhi.taps).toBe(1);
    expect(nidhi.media).toBe(1);
    expect(nidhi.questions).toEqual([]);
    expect(nidhi.engagement).toBe("active");
    expect(nidhi.personKey).toBe("n:nidhi pathak");
  });
  it("newest day first, then name", () => {
    const rows = buildEmployeeDays([
      ev({ at: at("10:00", "2026-12-01"), actorKey: "u:b", actorName: "Bina" }),
      ev({ at: at("10:00", "2026-12-02"), actorKey: "u:a", actorName: "Anupam" }),
      ev({ at: at("10:00", "2026-12-02"), actorKey: "u:b", actorName: "Bina" }),
    ]);
    expect(rows.map((r) => `${r.day} ${r.name}`)).toEqual(["2026-12-02 Anupam", "2026-12-02 Bina", "2026-12-01 Bina"]);
  });
});

describe("summarizePeople", () => {
  it("merges a login across both numbers, adds silent expected people at zero", () => {
    const rows = buildEmployeeDays([
      ev({ at: at("10:00"), actorKey: "u:r", actorName: "Rupali Trivedi" }),
      ev({ at: at("10:01"), actorKey: "u:r", actorName: "Rupali Trivedi", text: "second" }),
      ev({ at: at("12:00"), actorKey: "u:r", actorName: "Rupali Trivedi", channel: "onboarding", kind: "tap", text: "docs_skip" }),
      ev({ at: at("09:00", "2026-12-04"), actorKey: "u:r", actorName: "Rupali Trivedi" }),
    ]);
    const people = summarizePeople(rows, [
      { actorKey: "u:r", name: "Rupali Trivedi", role: "inside_sales_rep", channel: "assistant" },
      { actorKey: "u:anupam", name: "Anupam", role: "asm", channel: "assistant" },
    ]);
    expect(people).toHaveLength(2);
    const r = people[0];
    expect(r.name).toBe("Rupali Trivedi");
    expect(r.channels).toEqual(["assistant", "onboarding"]);
    expect(r.expected).toBe(true);
    expect(r.daysUsed).toBe(2);
    expect(r.daysActive).toBe(1);
    expect(r.sessions).toBe(3);
    expect(r.questions).toBe(3);
    expect(r.lastUsed).toBe("2026-12-05");
    const a = people[1];
    expect(a.name).toBe("Anupam");
    expect(a.sessions).toBe(0);
    expect(a.expected).toBe(true);
    expect(a.lastUsed).toBeNull();
  });
  it("a phone-only actor and a login with the same name merge by name", () => {
    expect(personKeyOf("p:9199", "Nidhi Pathak")).toBe("n:nidhi pathak");
    expect(personKeyOf("u:x", "Nidhi Pathak")).toBe("u:x");
  });
  it("an operator by phone on the onboarding number is the same person as her login on the assistant", () => {
    const rows = buildEmployeeDays([
      ev({ at: at("10:00"), actorKey: "u:rupali", actorName: "Rupali Trivedi", actorRole: "inside_sales_rep" }),
      ev({ at: at("16:00"), actorKey: "p:919217094344", actorName: "Rupali Trivedi", actorRole: "onboarding_operator", channel: "onboarding", kind: "tap", text: "docs_skip" }),
    ]);
    expect(new Set(rows.map((r) => r.personKey))).toEqual(new Set(["u:rupali"]));
    const people = summarizePeople(rows, [
      { actorKey: "p:919217094344", name: "Rupali Trivedi", role: "onboarding_operator", channel: "onboarding" },
      { actorKey: "u:rupali", name: "Rupali Trivedi", role: "inside_sales_rep", channel: "assistant" },
    ]);
    expect(people).toHaveLength(1);
    expect(people[0].channels).toEqual(["assistant", "onboarding"]);
    expect(people[0].expected).toBe(true);
    expect(people[0].role).toBe("inside_sales_rep");
  });
  it("two logins with the same name are NOT merged with a phone-only actor of that name", () => {
    const rows = buildEmployeeDays([
      ev({ at: at("10:00"), actorKey: "u:a1", actorName: "Amit" }),
      ev({ at: at("10:00"), actorKey: "u:a2", actorName: "Amit" }),
      ev({ at: at("10:00"), actorKey: "p:91999", actorName: "Amit", channel: "onboarding" }),
    ]);
    expect(new Set(rows.map((r) => r.personKey)).size).toBe(3);
  });
});

describe("minutesText", () => {
  it("formats", () => {
    expect(minutesText(0)).toBe("0 min");
    expect(minutesText(45)).toBe("45 min");
    expect(minutesText(125)).toBe("2 h 05 min");
  });
});
