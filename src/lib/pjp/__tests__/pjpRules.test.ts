import { describe, expect, it } from "vitest";
import {
    LOCK_MESSAGE,
    PAST_MESSAGE,
    istToday,
    lockedDay,
    nextPlannableDay,
    opAllowed,
    parseDayWisePlan,
    shortDate,
    summarizeWeek,
    weekDays,
    weekLabel,
    weekOf,
} from "../pjpRules";

describe("istToday — the IST day boundary", () => {
    it("rolls over at 18:30 UTC", () => {
        expect(istToday(new Date("2026-12-09T18:29:59Z"))).toBe("2026-12-09");
        expect(istToday(new Date("2026-12-09T18:30:00Z"))).toBe("2026-12-10");
    });
});

describe("lockedDay / opAllowed", () => {
    const today = "2026-12-10";
    it("past, today, open", () => {
        expect(lockedDay("2026-12-09", today)).toBe("past");
        expect(lockedDay("2026-12-10", today)).toBe("today");
        expect(lockedDay("2026-12-11", today)).toBe("open");
    });
    it("today: only drop, check-in and outcome", () => {
        expect(opAllowed("add", "today")).toEqual({ ok: true }); // 5 Dec: a closed shop → add another one today
        expect(opAllowed("add", "past")).toEqual({ ok: false, reason: PAST_MESSAGE });
        expect(opAllowed("move_to", "today")).toEqual({ ok: false, reason: LOCK_MESSAGE });
        expect(opAllowed("move_from", "today")).toEqual({ ok: false, reason: LOCK_MESSAGE });
        expect(opAllowed("purpose", "today")).toEqual({ ok: false, reason: LOCK_MESSAGE });
        expect(opAllowed("day_off", "today")).toEqual({ ok: false, reason: LOCK_MESSAGE });
        expect(opAllowed("drop", "today")).toEqual({ ok: true });
        expect(opAllowed("checkin", "today")).toEqual({ ok: true });
        expect(opAllowed("outcome", "today")).toEqual({ ok: true });
    });
    it("open: everything but check-in", () => {
        expect(opAllowed("add", "open")).toEqual({ ok: true });
        expect(opAllowed("drop", "open")).toEqual({ ok: true });
        expect(opAllowed("checkin", "open").ok).toBe(false);
    });
    it("past: nothing", () => {
        for (const op of ["add", "drop", "move_to", "purpose", "checkin"] as const) {
            expect(opAllowed(op, "past")).toEqual({ ok: false, reason: PAST_MESSAGE });
        }
    });
});

describe("weekOf / weekDays", () => {
    it("Monday to Saturday; Sunday belongs to the next week", () => {
        expect(weekOf("2026-12-07")).toEqual({ start: "2026-12-07", end: "2026-12-12" }); // Mon
        expect(weekOf("2026-12-12")).toEqual({ start: "2026-12-07", end: "2026-12-12" }); // Sat
        expect(weekOf("2026-12-13")).toEqual({ start: "2026-12-14", end: "2026-12-19" }); // Sun
        expect(weekOf("2026-12-10")).toEqual({ start: "2026-12-07", end: "2026-12-12" }); // Wed
    });
    it("six dates, month boundary", () => {
        expect(weekDays("2026-11-30")).toEqual(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]);
        expect(weekLabel("2026-11-30")).toBe("30 Nov – 5 Dec");
        expect(weekLabel("2026-12-07")).toBe("7–12 Dec");
        expect(shortDate("2026-12-10")).toBe("Thu 10 Dec");
    });
});

describe("nextPlannableDay", () => {
    it("skips Off days and stops at Saturday", () => {
        expect(nextPlannableDay("2026-12-10")).toBe("2026-12-11");
        expect(nextPlannableDay("2026-12-10", ["2026-12-11"])).toBe("2026-12-12");
        expect(nextPlannableDay("2026-12-11", ["2026-12-12"])).toBeNull();
        expect(nextPlannableDay("2026-12-12")).toBeNull();
    });
});

describe("parseDayWisePlan", () => {
    const week = "2026-12-07";
    it("English and Hindi day words, dashes, colons, commas", () => {
        const r = parseDayWisePlan("Mon – Rk Agency, Infinity motors\nTue: Avadh battery aur Krishna\nShukravar - Bharat batteries", week);
        expect(r).toEqual({
            ok: true,
            days: [
                { date: "2026-12-07", names: ["Rk Agency", "Infinity motors"], off: false },
                { date: "2026-12-08", names: ["Avadh battery", "Krishna"], off: false },
                { date: "2026-12-11", names: ["Bharat batteries"], off: false },
            ],
        });
    });
    it("off days and dates", () => {
        const r = parseDayWisePlan("Sat off; 9 Dec – V pay finance", week);
        expect(r).toEqual({
            ok: true,
            days: [
                { date: "2026-12-12", names: [], off: true },
                { date: "2026-12-09", names: ["V pay finance"], off: false },
            ],
        });
    });
    it("refuses Sunday, other weeks and unreadable lines with a question", () => {
        expect(parseDayWisePlan("Sun – X", week).ok).toBe(false);
        expect(parseDayWisePlan("20 Dec – X", week).ok).toBe(false);
        expect(parseDayWisePlan("just some words", week).ok).toBe(false);
        expect(parseDayWisePlan("", week).ok).toBe(false);
    });
});

describe("summarizeWeek", () => {
    it("adherence counts verified over planned, off-plan excluded", () => {
        const s = summarizeWeek([
            { plan_status: "verified" },
            { plan_status: "verified" },
            { plan_status: "partial" },
            { plan_status: "not_visited" },
            { plan_status: "rescheduled" },
            { plan_status: "off_plan" },
            { plan_status: "planned" },
        ]);
        expect(s).toEqual({ planned: 5, verified: 2, partial: 1, rescheduled: 1, not_visited: 1, off_plan: 1, pending: 1, adherence_pct: 40 });
        expect(summarizeWeek([]).adherence_pct).toBeNull();
    });
});
