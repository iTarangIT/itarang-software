import { describe, expect, it } from "vitest";

import { ANALYSES, ANALYSIS_IDS, gridCell, isTableAnalysis } from "@/lib/reports/analysesShared";
import {
    activityByDateTable,
    activityByPersonTable,
    addActivity,
    dayLabel,
    fmtTarget,
    perWorkingDay,
    repeatOf,
    sheetName,
    targetRow,
    targetStatusWords,
    targetsTable,
    teamTargetsTable,
    weekdayLabel,
    ZERO_ACTIVITY,
    type TargetReportRow,
} from "@/lib/reports/activityReportRules";

// 8 Dec 2026 — Kartik's two reports: date-wise activity against target, and
// target achievement per person. The pure half.

const target = (over: Partial<TargetReportRow> = {}): TargetReportRow => ({
    user_id: "u1",
    user_name: "Asha",
    user_role: "asm",
    metric: "dealer_visits",
    metric_label: "Dealer visits (new + existing)",
    status: "accepted",
    final_target: 150,
    ceo_target: 100,
    stretch: 50,
    is_custom: false,
    unit: null,
    kind: "count",
    pushed_at: "2026-12-01T05:00:00.000Z",
    accepted_at: "2026-12-02T05:00:00.000Z",
    hours_since_push_unaccepted: null,
    correction_open: false,
    progress: { monthly_target: 150, mtd_target: 30, actual: 27, pct_of_mtd: 90, remaining: 123, required_per_day: 6.15 },
    ...over,
});

describe("8 Dec reports — registration", () => {
    it("both reports are analyses with a card, marked as table reports that download themselves", () => {
        for (const id of ["daily_activity", "target_achievement"]) {
            expect(ANALYSIS_IDS).toContain(id);
            expect(isTableAnalysis(id)).toBe(true);
            expect(ANALYSES.find((a) => a.id === id)?.dataset).toBe("report");
        }
        expect(isTableAnalysis("meetings")).toBe(false);
        expect(ANALYSES.map((a) => a.id).sort()).toEqual([...ANALYSIS_IDS].sort());
    });

    it("prints money and preformatted cells", () => {
        expect(gridCell(1234567.4, "money")).toBe("₹12,34,567");
        expect(gridCell("₹1,00,000", "fmt")).toBe("₹1,00,000");
        expect(gridCell(12.5, "num")).toBe("12.5");
        expect(gridCell(12, "num")).toBe("12");
        expect(gridCell(null, "fmt")).toBe("—");
    });
});

describe("day-wise target", () => {
    it("spreads a monthly target over the month's working days; a per-day metric is its own daily figure", () => {
        expect(perWorkingDay(150, "count", 25)).toBe(6);
        expect(perWorkingDay(100, "count", 26)).toBe(3.85);
        expect(perWorkingDay(500000, "money", 25)).toBe(20000);
        expect(perWorkingDay(40, "per_day", 25)).toBe(40);
        expect(perWorkingDay(150, "count", 0)).toBe(0);
    });

    it("formats targets the way the metric reads", () => {
        expect(fmtTarget(150, "count")).toBe("150");
        expect(fmtTarget(3.846, "count")).toBe("3.8");
        expect(fmtTarget(500000, "money")).toBe("₹5,00,000");
        expect(fmtTarget(40, "per_day")).toBe("40 / day");
        expect(fmtTarget(12, "count", "demos")).toBe("12 demos");
        expect(fmtTarget(null, "count")).toBe("—");
    });
});

describe("activity tables", () => {
    // 5 Dec 2026 is a Saturday (working), 6 Dec a Sunday (closed), 7 Dec a Monday.
    const days = [
        { day: "2026-12-05", working: true, holiday: false },
        { day: "2026-12-06", working: false, holiday: false },
        { day: "2026-12-07", working: true, holiday: false },
    ];

    it("labels days and marks closed days", () => {
        expect(dayLabel("2026-12-08")).toBe("08 Dec 2026");
        expect(weekdayLabel("2026-12-07", true, false)).toBe("Mon");
        expect(weekdayLabel("2026-12-06", false, false)).toBe("Sun · off");
        expect(weekdayLabel("2026-12-25", false, true)).toBe("Fri · holiday");
    });

    it("by date: one row per day, zeros kept, repeat = visits − fresh, total ties", () => {
        const byDay = new Map([
            ["2026-12-05", addActivity(ZERO_ACTIVITY, { visits: 5, fresh_visits: 2, calls: 10, converted: 1 })],
            ["2026-12-07", addActivity(ZERO_ACTIVITY, { visits: 3, fresh_visits: 3, quotes: 2 })],
        ]);
        const t = activityByDateTable(days, byDay);
        expect(t.rows).toHaveLength(3);
        expect(t.rows[0].repeat_visits).toBe(3);
        expect(t.rows[1].visits).toBe(0);
        expect(t.rows[1].weekday).toBe("Sun · off");
        expect(t.total?.visits).toBe(8);
        expect(t.total?.fresh_visits).toBe(5);
        expect(t.total?.repeat_visits).toBe(3);
        expect(t.total?.calls).toBe(10);
        expect(t.total?.converted).toBe(1);
        expect(t.total?.quotes).toBe(2);
        expect(String(t.total?.day)).toContain("2 working");
        expect(repeatOf({ visits: 2, fresh_visits: 5 })).toBe(0);
    });

    it("by date and person: everyone on a working day, only the active on a closed day", () => {
        const people = [
            { id: "b", name: "Bina", role: "inside_sales_rep" },
            { id: "a", name: "Asha", role: "asm" },
        ];
        const by = new Map([
            ["2026-12-05|a", addActivity(ZERO_ACTIVITY, { visits: 4, fresh_visits: 1 })],
            ["2026-12-06|b", addActivity(ZERO_ACTIVITY, { calls: 7 })],
        ]);
        const t = activityByPersonTable(days, people, by, (r) => r ?? "");
        // 5 Dec: both (working); 6 Dec: Bina only (closed, she called); 7 Dec: both.
        expect(t.rows.map((r) => `${r.day} ${r.person}`)).toEqual([
            "05 Dec 2026 Asha",
            "05 Dec 2026 Bina",
            "06 Dec 2026 Bina",
            "07 Dec 2026 Asha",
            "07 Dec 2026 Bina",
        ]);
        expect(t.rows[0].visits).toBe(4);
        expect(t.rows[2].calls).toBe(7);
        expect(t.total?.visits).toBe(4);
        expect(t.total?.calls).toBe(7);
    });
});

describe("target tables", () => {
    it("status words", () => {
        expect(targetStatusWords({ status: "accepted", correction_open: false })).toBe("Accepted");
        expect(targetStatusWords({ status: "pushed", correction_open: false })).toBe("Sent, not accepted yet");
        expect(targetStatusWords({ status: "pushed", correction_open: true })).toBe("Correction asked");
        expect(targetStatusWords({ status: "pending_approval", correction_open: false })).toBe("Posted, not sent to member");
    });

    it("a person × metric row: CEO + stretch, per working day, to date, actual, standing", () => {
        const r = targetRow(target(), 25);
        expect(r.person).toBe("Asha");
        expect(r.role).toBe("ASM");
        expect(r.ceo_target).toBe("100");
        expect(r.stretch).toBe("50");
        expect(r.monthly_target).toBe("150");
        expect(r.per_day).toBe("6");
        expect(r.mtd_target).toBe("30");
        expect(r.actual).toBe("27");
        expect(r.pct).toBe(90);
        expect(r.rag).toBe("Close (80–99%)");
        expect(r.remaining).toBe("123");
        expect(r.required_per_day).toBe("6.2");
        expect(r.in_force).toBe(1);
    });

    it("not measured reads as words, never 0; money reads in ₹", () => {
        const r = targetRow(
            target({ metric: "kyc_disbursed", metric_label: "KYC disbursed", progress: { monthly_target: 10, mtd_target: 2, actual: null, pct_of_mtd: null, remaining: null, required_per_day: null } }),
            25,
        );
        expect(r.actual).toBe("not measured");
        expect(r.rag).toBe("Not measured");
        expect(r.pct).toBeNull();
        const m = targetRow(
            target({ metric: "revenue", metric_label: "Total revenue ₹", kind: "money", ceo_target: 500000, stretch: 0, final_target: 500000, progress: { monthly_target: 500000, mtd_target: 100000, actual: 120000, pct_of_mtd: 120, remaining: 380000, required_per_day: 19000 } }),
            25,
        );
        expect(m.monthly_target).toBe("₹5,00,000");
        expect(m.stretch).toBe("—");
        expect(m.per_day).toBe("₹20,000");
        expect(m.rag).toBe("On target");
    });

    it("team roll-up adds only targets in force over the listed people", () => {
        const rows = [
            target(),
            target({ user_id: "u2", user_name: "Bina", status: "pushed", ceo_target: 80, stretch: 0, final_target: 80, progress: { monthly_target: 80, mtd_target: 16, actual: 20, pct_of_mtd: 125, remaining: 60, required_per_day: 3 } }),
            // Posted, not sent: listed per person, not in the team figure.
            target({ user_id: "u3", user_name: "Chetan", status: "pending_approval", progress: { monthly_target: 150, mtd_target: 30, actual: 5, pct_of_mtd: 17, remaining: 145, required_per_day: 7.25 } }),
            // Not on the listed people.
            target({ user_id: "u9", user_name: "Zed" }),
        ];
        const t = teamTargetsTable(rows, new Set(["u1", "u2", "u3"]), { total: 25, elapsed: 5 });
        expect(t.rows).toHaveLength(1);
        expect(t.rows[0].people).toBe(2);
        expect(t.rows[0].monthly_target).toBe("230");
        expect(t.rows[0].mtd_target).toBe("46");
        expect(t.rows[0].actual).toBe("47");
        expect(t.rows[0].pct).toBe(102);
        expect(t.rows[0].per_day).toBe("9.2");
        const per = targetsTable(rows, { total: 25, elapsed: 5 }, "Dec 2026");
        expect(per.rows).toHaveLength(4);
        expect(per.rows.map((r) => r.person)).toEqual(["Asha", "Bina", "Chetan", "Zed"]);
        expect(per.rows[2].status).toBe("Posted, not sent to member");
    });

    it("sheet names fit Excel", () => {
        expect(sheetName("Targets against actuals — Dec 2026 (long title here)")).toHaveLength(31);
        expect(sheetName("A/B: C?")).toBe("A-B- C-");
    });
});
