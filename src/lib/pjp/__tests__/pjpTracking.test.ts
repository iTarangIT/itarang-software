// 5 Dec — PJP tracking: the filter parser and the CSV are pure; the query is
// covered by scripts/verify-pjp.ts against a real DB.
import { describe, expect, it } from "vitest";
import { pjpHistoryCsv, trackingFiltersFromParams, type TrackingRow } from "../pjpTrackingRules";
import { changeDetail } from "../pjpRules";

const sp = (q: string) => new URLSearchParams(q);

describe("trackingFiltersFromParams", () => {
    it("defaults to the planned day, three weeks back to one week ahead", () => {
        const f = trackingFiltersFromParams(sp(""), "2026-12-05");
        expect(f).toMatchObject({ dateBy: "planned", from: "2026-11-21", to: "2026-12-12", member: null, q: null, action: null, source: null });
    });
    it("'changed' dates default to the last 30 days ending today", () => {
        const f = trackingFiltersFromParams(sp("dateBy=changed"), "2026-12-05");
        expect(f.from).toBe("2026-11-05");
        expect(f.to).toBe("2026-12-05");
    });
    it("swaps a reversed range, caps it at a year, drops unknown actions / channels, keeps the dealer text", () => {
        const f = trackingFiltersFromParams(sp("from=2026-12-10&to=2026-12-01&action=pjp_stop_move&source=sms&q=%20Araz%20&member=u1"));
        expect([f.from, f.to]).toEqual(["2026-12-01", "2026-12-10"]);
        expect(f.action).toBe("pjp_stop_move");
        expect(f.source).toBeNull();
        expect(f.q).toBe("Araz");
        expect(f.member).toBe("u1");
        expect(trackingFiltersFromParams(sp("action=delete_everything")).action).toBeNull();
        const wide = trackingFiltersFromParams(sp("from=2020-01-01&to=2026-12-01"));
        expect(wide.from).toBe("2025-11-30");
    });
});

describe("changeDetail", () => {
    it("describes the common changes in one line", () => {
        expect(changeDetail("pjp_stop_move", { planned_date: "2026-12-04" }, { planned_date: "2026-12-05" })).toBe("2026-12-04 → 2026-12-05");
        expect(changeDetail("pjp_stop_purpose", { purpose: "payment" }, { purpose: "service" })).toBe("payment → service");
        expect(changeDetail("pjp_stop_purpose", {}, { remark: "next visit" })).toBe("remark: next visit");
        expect(changeDetail("pjp_stop_drop", null, { reason_text: "Dukaan band", moved_to_date: "2026-12-06" })).toBe("Dukaan band → 2026-12-06");
        expect(changeDetail("pjp_plan_save", null, null)).toBe("");
    });
});

describe("pjpHistoryCsv", () => {
    const row: TrackingRow = {
        id: "a1", entity_type: "pjp_stop", entity_id: "s1", action: "pjp_stop_add", performed_by: "u1", performed_by_name: "Sonu",
        source: "crm", old_data: null, new_data: { dealer: "Acme, Traders", planned_date: "2026-12-07", purpose: "onboarding" },
        created_at: "2026-12-04T10:58:00.000Z", planned_date: "2026-12-07", dealer_name: "Acme, Traders", owner_id: "u1", owner_name: "Sonu",
        purpose: "onboarding", plan_status: "planned", account_id: "ACC-1", dealer_lead_id: null,
    };
    it("has a BOM, CRLF rows, IST time, labels, and quotes the comma in the dealer name", () => {
        const csv = pjpHistoryCsv([row], false);
        expect(csv.startsWith("\uFEFFChanged at (IST),Planned day,ASM,Dealer,Change,Detail,By,Channel,Stop status now,Purpose now,Lead / account id\r\n")).toBe(true);
        const line = csv.split("\r\n")[1]!;
        expect(line).toContain("2026-12-04 16:28");
        expect(line).toContain('"Acme, Traders"');
        expect(line).toContain("Stop added");
        expect(line).toContain("Web");
        expect(line).toContain("ACC-1");
    });
    it("ends with a note when the export was cut", () => {
        expect(pjpHistoryCsv([row], true)).toMatch(/Showing the first 1 changes/);
    });
});
