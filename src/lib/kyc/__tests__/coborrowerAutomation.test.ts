import { beforeEach, describe, expect, it, vi } from "vitest";

/** Stand-in database: selects answer from a queue, writes are recorded. */
const h = vi.hoisted(() => ({ selects: [] as unknown[][], writes: [] as Record<string, unknown>[] }));
vi.mock("@/lib/db", () => {
    const query = (rows: () => unknown[]) => {
        const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve(rows()).then(ok) };
        for (const m of ["from", "where", "orderBy", "limit", "leftJoin"]) q[m] = () => q;
        q.set = q.values = (v: Record<string, unknown>) => (h.writes.push(v), q);
        q.returning = () => Promise.resolve([]);
        return q;
    };
    return { db: { select: () => query(() => h.selects.shift() ?? []), update: () => query(() => []), insert: () => query(() => []) } };
});
const final = vi.hoisted(() => ({ applyKycFinalDecision: vi.fn() }));
vi.mock("@/lib/kyc/final-decision", () => ({
    ...final,
    ADMIN_CARD_VERIFICATION_TYPES: ["aadhaar", "pan", "bank", "cibil", "rc"],
}));
vi.mock("@/lib/notifications/events", () => ({ notifyKycAutoApproved: vi.fn() }));

const { autoApproveLeadKyc, parseCardDueAt } = await import("../auto-approval");
const { normaliseGender } = await import("../coborrower-auto-rules");
const { decideCoBorrowerGate } = await import("../coborrower-gate-rules");
const s = await import("../auto-approval-settings");

const on = s.normalizeKycAutoApprovalSettings({ enabled: true, slaMinutes: 60 });
const T0 = new Date("2027-01-02T06:00:00Z");
const after = (d: unknown, from = T0) => (new Date(d as string).getTime() - from.getTime()) / 60_000;

beforeEach(() => {
    h.selects = [];
    h.writes = [];
    final.applyKycFinalDecision.mockReset().mockResolvedValue({ ok: true });
});

describe("co-borrower automation settings", () => {
    it("is on, following the customer, for a row saved before it existed", () => {
        expect(on.coBorrower).toMatchObject({ enabled: true, slaMinutes: null, autoApproveCards: true });
    });

    it("keeps its own window, and null goes back to the customer's", () => {
        const own = s.normalizeKycAutoApprovalSettings({ coBorrower: { slaMinutes: 5, cardSlaMinutes: { pan: 10 } } }, on);
        expect(s.coBorrowerCardSlaMinutesFor("pan", own)).toBe(10);
        expect(s.coBorrowerCardSlaMinutesFor("bank", own)).toBe(5);
        const back = s.normalizeKycAutoApprovalSettings({ coBorrower: { slaMinutes: null, cardSlaMinutes: { pan: null } } }, own);
        expect(s.coBorrowerCardSlaMinutesFor("pan", back)).toBe(60);
    });
});

describe("the clock", () => {
    const own = s.normalizeKycAutoApprovalSettings({ coBorrower: { slaMinutes: 5 } }, on);

    it("leaves the co-borrower out of a customer-only stamp", () => {
        expect(parseCardDueAt(s.slaStampFor(T0, own).sla_card_due_at, "co_borrower")).toEqual({});
    });

    it("runs only the co-borrower's window once the customer is settled", () => {
        const stamp = s.slaStampFor(T0, own, "co_borrower");
        expect(after(stamp.sla_due_at)).toBe(5);
        expect(parseCardDueAt(stamp.sla_card_due_at)).toEqual({});
        expect(Object.keys(parseCardDueAt(stamp.sla_card_due_at, "co_borrower"))).toHaveLength(5);
    });

    it("points at the earliest of both applicants' deadlines", () => {
        const stamp = s.slaStampFor(T0, own, "both");
        expect(after(stamp.sla_due_at)).toBe(60);
        expect(after(stamp.sla_next_due_at)).toBe(5);
    });

    it("stamps nothing for the co-borrower when its switch is off", () => {
        const off = s.normalizeKycAutoApprovalSettings({ coBorrower: { enabled: false } }, on);
        expect(s.slaStampFor(T0, off, "co_borrower").sla_due_at).toBeNull();
        expect(parseCardDueAt(s.slaStampFor(T0, off, "both").sla_card_due_at, "co_borrower")).toEqual({});
    });
});

describe("the sweep", () => {
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 600_000);
    const windows = (due: Date) => ({ caseDueAt: past, cardDueAt: {}, coBorrowerCardDueAt: { aadhaar: due } });
    const coRows = () => h.writes.flat().filter((w) => (w as { applicant?: string }).applicant === "co_borrower");

    it("accepts the co-borrower's cards and documents, then approves", async () => {
        h.selects = [[{ submitted: past }]];
        expect((await autoApproveLeadKyc("L1", on, windows(past))).result).toBe("approved");
        expect(coRows()).toHaveLength(1);
        expect(h.writes).toContainEqual(expect.objectContaining({ status: "verified" }));
    });

    it("waits while a co-borrower card is inside its window", async () => {
        h.selects = [[{ submitted: past }]];
        const out = await autoApproveLeadKyc("L1", on, windows(future));
        expect(out).toMatchObject({ result: "waiting", nextDueAt: future });
        expect(final.applyKycFinalDecision).not.toHaveBeenCalled();
    });

    it("never touches a co-borrower the dealer has not submitted", async () => {
        h.selects = [[{ submitted: null }]];
        await autoApproveLeadKyc("L1", on, windows(past));
        expect(coRows()).toHaveLength(0);
    });

    it("reports a co-borrower request instead of an approval", async () => {
        final.applyKycFinalDecision.mockResolvedValue({ ok: false, blockers: ["needs one"], coBorrowerRequested: true });
        const out = await autoApproveLeadKyc("L1", on, { caseDueAt: past, cardDueAt: {} });
        expect(out.result).toBe("co_borrower_requested");
    });
});

describe("a customer who needs a co-borrower", () => {
    const ready = { submitted: true, hasDetails: true, documentCount: 4, requestOpen: true };

    it("reads the gender DigiLocker and the Aadhaar photo give", () => {
        expect(["F", "FEMALE", "महिला"].map(normaliseGender)).toEqual(["female", "female", "female"]);
        expect(normaliseGender("M")).toBe("male");
        expect(normaliseGender(null)).toBeNull();
    });

    it("asks the dealer once, then waits for the submission", () => {
        expect(decideCoBorrowerGate(true, null).action).toBe("request");
        expect(decideCoBorrowerGate(true, { ...ready, submitted: false, requestOpen: false }).action).toBe("request");
        expect(decideCoBorrowerGate(true, { ...ready, submitted: false }).action).toBe("wait");
    });

    it("passes only with details and documents", () => {
        expect(decideCoBorrowerGate(true, { ...ready, hasDetails: false }).action).toBe("wait");
        expect(decideCoBorrowerGate(true, { ...ready, documentCount: 0 }).action).toBe("wait");
        expect(decideCoBorrowerGate(true, ready).action).toBe("pass");
        expect(decideCoBorrowerGate(false, null).action).toBe("pass");
    });
});
