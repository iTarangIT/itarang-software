// 5 Dec — Dealer Verification Console cards = the rows the matching filter shows.
import { describe, expect, it } from "vitest";
import { STATUS_GROUP, countCards, statusMatches } from "../validationStatus";

const rows = [
    { status: "submitted", correctionRounds: 0 },
    { status: "pending_admin_review", correctionRounds: 0 },
    { status: "under_review", correctionRounds: 1 },
    { status: "approved", correctionRounds: 2 },
    { status: "rejected", correctionRounds: 0 },
    { status: "correction_requested", correctionRounds: 1 },
    { status: "under_correction", correctionRounds: 2 },
    { status: "agreement_completed", correctionRounds: 0 },
];

describe("statusMatches", () => {
    it("exact status, a bucket, or everything", () => {
        expect(statusMatches("approved", "approved")).toBe(true);
        expect(statusMatches("Approved", "approved")).toBe(true);
        expect(statusMatches("approved", "rejected")).toBe(false);
        expect(statusMatches("under_correction", STATUS_GROUP.correction)).toBe(true);
        expect(statusMatches("correction_requested", STATUS_GROUP.correction)).toBe(true);
        expect(statusMatches("submitted", STATUS_GROUP.pending)).toBe(true);
        expect(statusMatches("approved", STATUS_GROUP.pending)).toBe(false);
        expect(statusMatches(null, "")).toBe(true);
    });
});

describe("countCards", () => {
    it("each card equals the rows its filter keeps", () => {
        const c = countCards(rows);
        expect(c.submitted).toBe(rows.length);
        expect(c.pendingReview).toBe(rows.filter((r) => statusMatches(r.status, STATUS_GROUP.pending)).length);
        expect(c.approved).toBe(rows.filter((r) => statusMatches(r.status, "approved")).length);
        expect(c.rejected).toBe(rows.filter((r) => statusMatches(r.status, "rejected")).length);
        expect(c.correctionRequested).toBe(rows.filter((r) => statusMatches(r.status, STATUS_GROUP.correction)).length);
        expect(c.correctionRounds).toBe(3); // only the rows still in correction
        expect(c).toMatchObject({ pendingReview: 3, approved: 1, rejected: 1, correctionRequested: 2 });
    });
});
