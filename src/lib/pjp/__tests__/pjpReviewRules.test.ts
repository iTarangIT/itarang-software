// E-403 — the pure rules behind the PJP review loop, the visit report and the
// manager summary: who may submit when, planned purpose → actual outcome,
// daily target + red flags, new vs repeat counts, and the visit-report parser
// (what Gemini returns, what a hand-written row looks like, what the words
// alone give).
import { describe, expect, it } from "vitest";
import {
    canSubmitWeek,
    dailyTargetFrom,
    dayFlag,
    deriveOutcome,
    newRepeatCounts,
    visitKind,
    weekTargets,
    type ActivityItem,
    type VisitReport,
} from "../pjpRules";
import { buildVisitReport, cleanReportText, fallbackExtracted, parseExtracted, readVisitReport } from "../visitReport";

const report = (over: Partial<VisitReport> = {}): VisitReport => ({
    transcript: "2 battery order liya, payment Friday. GST copy pending.",
    summary: "Order for 2 batteries; payment Friday; GST copy pending.",
    discussed: ["order", "payment", "GST"],
    completed: ["Order for 2 batteries"],
    pending: ["GST copy"],
    next_step: "Collect payment Friday",
    achieved: null,
    source: "voice",
    channel: "whatsapp",
    recorded_at: "2026-12-07T10:00:00.000Z",
    extracted_by: "gemini:test",
    ...over,
});

describe("canSubmitWeek", () => {
    const plan = { review_status: "not_submitted", status: "active" };
    it("an active week with stops → ok; again after a send-back", () => {
        expect(canSubmitWeek(plan, 3, "2026-12-12", "2026-12-07")).toEqual({ ok: true });
        expect(canSubmitWeek({ ...plan, review_status: "changes_requested" }, 3, "2026-12-12", "2026-12-07")).toEqual({ ok: true });
    });
    it("no stops, already in review, approved, or a week that is over → the reason", () => {
        expect(canSubmitWeek(plan, 0, "2026-12-12", "2026-12-07")).toMatchObject({ ok: false, reason: expect.stringContaining("ek stop") });
        expect(canSubmitWeek({ ...plan, review_status: "submitted" }, 3, "2026-12-12", "2026-12-07")).toMatchObject({ ok: false, reason: expect.stringContaining("review") });
        expect(canSubmitWeek({ ...plan, review_status: "approved" }, 3, "2026-12-12", "2026-12-07")).toMatchObject({ ok: false, reason: expect.stringContaining("approved") });
        expect(canSubmitWeek(plan, 3, "2026-11-28", "2026-12-07")).toMatchObject({ ok: false, reason: expect.stringContaining("nikal gaya") });
        expect(canSubmitWeek({ ...plan, status: "completed" }, 3, "2026-12-12", "2026-12-07")).toMatchObject({ ok: false });
    });
});

describe("deriveOutcome — planned purpose → actual outcome", () => {
    const quotation: ActivityItem = { kind: "quotation", at: "2026-12-07T09:00:00Z", label: "Quotation issued", detail: null, by: "Rahul" };
    it("a stop not visited has no outcome", () => {
        expect(deriveOutcome({ purpose: "battery_sale", plan_status: "planned", outcome_json: null }, [quotation])).toEqual({ question: "Order / quotation issued", done: null, detail: null, from: "none" });
    });
    it("the ASM's own 'achieved' wins over everything", () => {
        const o = deriveOutcome({ purpose: "battery_sale", plan_status: "verified", outcome_json: null, visit_report: report({ achieved: "partial" }) }, [quotation]);
        expect(o).toMatchObject({ done: "partial", from: "report" });
        expect(o.detail).toBe("Order for 2 batteries; payment Friday; GST copy pending.");
    });
    it("an activity on the lead that answers the purpose → Done, named", () => {
        expect(deriveOutcome({ purpose: "battery_sale", plan_status: "verified", outcome_json: null }, [quotation])).toEqual({ question: "Order / quotation issued", done: "yes", detail: "Quotation issued", from: "activity" });
        // A quotation does not answer an onboarding visit.
        expect(deriveOutcome({ purpose: "onboarding", plan_status: "verified", outcome_json: null }, [quotation])).toMatchObject({ question: "Onboarding initiated", done: null, from: "none" });
    });
    it("a report without 'achieved': done-only → yes, done + pending → partial, pending-only → no", () => {
        const base = { purpose: "payment", plan_status: "partial", outcome_json: null } as const;
        expect(deriveOutcome({ ...base, visit_report: report({ completed: ["Cheque collected"], pending: [] }) }, []).done).toBe("yes");
        expect(deriveOutcome({ ...base, visit_report: report() }, []).done).toBe("partial");
        expect(deriveOutcome({ ...base, visit_report: report({ completed: [], pending: ["Payment promised Friday"] }) }, []).done).toBe("no");
        expect(deriveOutcome({ ...base, visit_report: report({ completed: [], pending: [] }) }, []).done).toBeNull();
    });
    it("the older two-question answers show as text, undecided", () => {
        expect(deriveOutcome({ purpose: "service", plan_status: "off_plan", outcome_json: { q1: "Charger replaced", q2: "" } }, [])).toEqual({ question: "Issue resolved", done: null, detail: "Charger replaced", from: "answers" });
    });
});

describe("daily target, day flags, week totals", () => {
    it("monthly target ÷ working days, rounded up; default 4 when nothing is set", () => {
        expect(dailyTargetFrom(100, 26)).toBe(4);
        expect(dailyTargetFrom(130, 26)).toBe(5);
        expect(dailyTargetFrom(10, 26)).toBe(1);
        expect(dailyTargetFrom(null, 26)).toBe(4);
        expect(dailyTargetFrom(100, 0)).toBe(4);
        expect(dailyTargetFrom(0, 26)).toBe(4);
    });
    const stop = (plan_status: string, visit_kind: "new" | "repeat" | null = null) => ({ plan_status, visit_kind });
    it("dayFlag: off → off; nothing → none; fewer than target → short (moved-away stops do not count)", () => {
        expect(dayFlag({ off: { reason: "leave" }, stops: [] }, 4)).toBe("off");
        expect(dayFlag({ off: null, stops: [] }, 4)).toBe("none");
        expect(dayFlag({ off: null, stops: [stop("planned"), stop("rescheduled"), stop("verified")] }, 4)).toBe("short");
        expect(dayFlag({ off: null, stops: [stop("planned"), stop("planned"), stop("verified"), stop("not_visited")] }, 4)).toBe("ok");
    });
    it("weekTargets: working days × target, planned across working days, the short and empty days listed", () => {
        const t = weekTargets(
            [
                { date: "2026-12-07", off: null, stops: [stop("verified"), stop("verified"), stop("planned"), stop("planned")] },
                { date: "2026-12-08", off: null, stops: [stop("planned")] },
                { date: "2026-12-09", off: { reason: "holiday" }, stops: [] },
                { date: "2026-12-10", off: null, stops: [] },
            ],
            4,
        );
        expect(t).toEqual({ target_per_day: 4, working_days: 3, target_week: 12, planned: 5, short_days: ["2026-12-08"], empty_days: ["2026-12-10"] });
    });
    it("newRepeatCounts: by kind, and how many of each were actually visited", () => {
        expect(newRepeatCounts([stop("verified", "new"), stop("planned", "new"), stop("partial", "repeat"), stop("not_visited", "repeat"), stop("rescheduled", "repeat")])).toEqual({ new: 2, repeat: 2, new_done: 1, repeat_done: 1 });
        expect(visitKind(null)).toBe("new");
        expect(visitKind("2026-11-20")).toBe("repeat");
    });
});

describe("visit report — parse, fallback, build, read", () => {
    it("cleanReportText trims, collapses whitespace and caps the length", () => {
        expect(cleanReportText("  do   lines\n\n here  ")).toBe("do lines here");
        expect(cleanReportText("x".repeat(5000)).length).toBeLessThanOrEqual(2000);
    });
    it("parseExtracted keeps the model's lists bounded and returns null for an empty answer", () => {
        const e = parseExtracted({ summary: " Order taken ", discussed: ["a", "", 3, "b"], completed: Array.from({ length: 20 }, (_, i) => `c${i}`), pending: null, next_step: "", achieved: "YES" });
        expect(e).not.toBeNull();
        expect(e!.summary).toBe("Order taken");
        expect(e!.discussed).toEqual(["a", "b"]);
        expect(e!.completed.length).toBeLessThanOrEqual(10);
        expect(e!.pending).toEqual([]);
        expect(e!.next_step).toBeNull();
        expect(e!.achieved).toBe("yes");
        expect(parseExtracted({ summary: "", discussed: [], completed: [], pending: [], next_step: null })).toBeNull();
        expect(parseExtracted("junk")).toBeNull();
    });
    it("fallbackExtracted keeps the words as the summary; buildVisitReport stamps source / channel / achieved", () => {
        const text = "Dealer se mila, 2 battery order liya. GST copy pending.";
        const r = buildVisitReport(text, { extracted: fallbackExtracted(text), extracted_by: "none" }, { source: "voice", channel: "whatsapp", now: new Date("2026-12-07T10:00:00Z"), achieved: "partial" });
        expect(r).toMatchObject({ transcript: text, summary: text, completed: [], pending: [], achieved: "partial", source: "voice", channel: "whatsapp", recorded_at: "2026-12-07T10:00:00.000Z", extracted_by: "none" });
        // The ASM's explicit answer beats the model's.
        const r2 = buildVisitReport(text, { extracted: { ...fallbackExtracted(text), achieved: "no" }, extracted_by: "gemini:x" }, { source: "text", channel: "crm", achieved: "yes" });
        expect(r2.achieved).toBe("yes");
        const r3 = buildVisitReport(text, { extracted: { ...fallbackExtracted(text), achieved: "no" }, extracted_by: "gemini:x" }, { source: "text", channel: "crm" });
        expect(r3.achieved).toBe("no");
    });
    it("readVisitReport: a stored row round-trips; a bare transcript still reads; junk is null", () => {
        const r = report();
        expect(readVisitReport(JSON.parse(JSON.stringify(r)))).toEqual(r);
        const bare = readVisitReport({ transcript: "Sirf baat hui, order nahi." });
        expect(bare).toMatchObject({ transcript: "Sirf baat hui, order nahi.", summary: "Sirf baat hui, order nahi.", source: "text", channel: "crm", achieved: null });
        expect(readVisitReport(null)).toBeNull();
        expect(readVisitReport("x")).toBeNull();
        expect(readVisitReport({})).toBeNull();
    });
});
