import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

// db: claim_lead's pool lookup is the only direct query.
const poolRows: Record<string, unknown>[] = [];
const execute = vi.fn<(q: SQL) => Promise<Record<string, unknown>[]>>(async () => poolRows);
vi.mock("@/lib/db", () => ({ db: { execute } }));
const findLeadInScope = vi.fn();
const findClaimState = vi.fn();
// 24 Nov: the visit business-type rule reads the lead; by default it is already typed.
vi.mock("@/lib/leads/visitBusinessType", async (orig) => ({
    ...(await orig<typeof import("@/lib/leads/visitBusinessType")>()),
    currentLeadType: vi.fn(async () => ({ business_type: "battery_sale", segments: ["3W batteries"] })),
    applyVisitBusinessType: vi.fn(async () => undefined),
}));
vi.mock("../scope", async (orig) => ({ ...(await orig<typeof import("../scope")>()), findLeadInScope, findClaimState }));
const createPending = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({ id: "act-1", expiresAt: new Date() }));
vi.mock("../actions", async (orig) => ({ ...(await orig<typeof import("../actions")>()), createPending }));
const logLeadTouchpoint = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({ touchpointId: "tp-1", historyId: "h-1" }));
vi.mock("@/lib/inside-sales/logTouchpoint", async (orig) => ({ ...(await orig<typeof import("@/lib/inside-sales/logTouchpoint")>()), logLeadTouchpoint }));
const markLeadLost = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => {});
vi.mock("@/lib/leads/markLost", async (orig) => ({ ...(await orig<typeof import("@/lib/leads/markLost")>()), markLeadLost }));
const setInterestLevel = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({ changed: true }));
vi.mock("@/lib/leads/interestLevel", () => ({ setInterestLevel }));
const recordVisit = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({ visitId: "v-1", scheduledVisitId: "v-2" }));
const scheduleVisit = vi.fn();
vi.mock("@/lib/asm/recordVisit", () => ({ recordVisit, scheduleVisit }));
const applyVisitStatus = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({ historyId: "h-1", status: "Under_Discussion" }));
vi.mock("@/lib/asm/visitStatus", () => ({ applyVisitStatus }));
const claimLead = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({ ok: true }));
vi.mock("@/lib/inside-sales/claimLead", () => ({ claimLead }));
// The visit route's notice (12 Oct) — sent after commit by log_visit too.
const notifyLeadPerson = vi.fn<(...a: unknown[]) => Promise<void>>(async () => {});
// ID 179: the visit route's recipients — the owner at the transfer and the presser.
const transferWatchers = vi.fn<(...a: unknown[]) => Promise<string[]>>(async () => ["isr-9"]);
vi.mock("@/lib/leads/newOwnerNotice", async (orig) => ({
    ...(await orig<typeof import("@/lib/leads/newOwnerNotice")>()),
    notifyLeadPerson,
    transferWatchers,
}));

const { toolsFor } = await import("../registry");
const { APPLIERS } = await import("../appliers");
const { ActionRejected } = await import("../applierSpec");
const { statusLabel } = await import("../format");
import { WRITE_TOOL_NAMES, type AssistantUser, type Preview, type ToolContext } from "../types";

const ISR: AssistantUser = { id: "isr-1", name: "Priya", role: "inside_sales_rep" };
const ASM: AssistantUser = { id: "asm-1", name: "Rahul", role: "asm" };
// Thu 24 Sep 2026, 17:30 IST.
const NOW = new Date("2026-09-24T12:00:00Z");
const ctx = (user: AssistantUser): ToolContext => ({ user, messageId: "11111111-1111-4111-8111-111111111111", now: NOW, writesEnabled: true });
const lead = (over: Record<string, unknown> = {}) => ({
    id: "DL-1042", shop_name: "ABC Traders", dealer_name: "Ramesh", current_owner_id: "asm-1", asm_id: "asm-1",
    lead_status: "Under_Discussion", interest_level: "warm", next_follow_up_at: null,
    updated_at: new Date("2026-09-24T10:00:00Z"), owned: true, ...over,
});

const tool = (user: AssistantUser, name: string) => toolsFor(user.role, true).find((t) => t.name === name)!;
const run = async (user: AssistantUser, name: string, input: Record<string, unknown>) => {
    const t = tool(user, name);
    return t.run(ctx(user), t.schema.parse(input));
};
const stored = () =>
    createPending.mock.calls.at(-1)![0] as { plan: Record<string, unknown>; preview: Preview; tool: string; before: Record<string, unknown>; leadVersion: Date | null };
const sqlText = (q: SQL) => new PgDialect().sqlToQuery(q).sql;

beforeEach(() => {
    vi.clearAllMocks();
    poolRows.length = 0;
    findLeadInScope.mockResolvedValue(lead());
});

// ── log_visit ───────────────────────────────────────────────────────────────

const UC01 = {
    lead_id: "DL-1042", visit_status: "visited", outcome: "productive", interest: "hot",
    remarks: "owner Ramesh, needs 10 batteries at X", next_action: "next_visit", next_visit_date: "2026-09-25",
};

describe("log_visit proposals (UC-01)", () => {
    it("is an ASM tool only", () => {
        expect(tool(ISR, "log_visit")).toBeUndefined();
        expect(tool(ASM, "log_visit")).toBeDefined();
    });

    it("UC-01: visited · productive, interest hot, next visit Friday — ONE pending action, the BRD preview", async () => {
        const r = await run(ASM, "log_visit", UC01);
        expect(r.kind).toBe("preview");
        expect(createPending).toHaveBeenCalledTimes(1);
        const a = stored();
        expect(a.tool).toBe("log_visit");
        expect(a.leadVersion).toEqual(new Date("2026-09-24T10:00:00Z"));
        expect(a.plan).toEqual({
            lead_id: "DL-1042", visit_status: "visited", visit_outcome: "productive", visit_date: "2026-09-24",
            remarks: "owner Ramesh, needs 10 batteries at X", next_action: "next_visit", next_visit_date: "2026-09-25",
            // Already Under_Discussion, and the ASM stated the interest: nothing auto.
            interest: "hot", status_to: null, lost: null, auto: { status: false, interest: false }, photos: [], gps: null, proof: null,
            business_type: null, segments: [], // the lead is already typed (mock): nothing to write
            pjp_stop_id: null, // E-401: no PJP stop named (the Check-in tap sets it)
        });
        expect(a.preview).toMatchObject({ title: "Log visit — ABC Traders", resets_idle_clock: true, warning: null, needs_second_confirm: false });
        expect(a.preview.lines).toEqual([
            { label: "Visit", value: "visited · productive" },
            { label: "Status", value: "no change" },
            { label: "Temperature", value: "warm → hot" },
            { label: "Next visit", value: "Fri 25 Sep (goes to your Today's visits tab)" },
            { label: "Remarks", value: "owner Ramesh, needs 10 batteries at X" },
        ]);
        expect(a.before).toEqual({ lead_status: "Under_Discussion", interest_level: "warm", asm_id: "asm-1" });
    });

    it("an earlier visit day is dated as said and shown; the next visit must still be after it", async () => {
        await run(ASM, "log_visit", { ...UC01, visit_date: "2026-09-23" });
        expect(stored().plan).toMatchObject({ visit_date: "2026-09-23" });
        expect(stored().preview.lines[0]).toEqual({ label: "Visit", value: "visited · productive (Wed 23 Sep)" });
    });

    it("§9.3 row 7 (ID 75): commercials progressed never sets a commercials stage", async () => {
        const base = { ...UC01, outcome: "commercials_progressed", interest: undefined };
        expect((await run(ASM, "log_visit", base)).kind).toBe("preview");
        expect((await run(ASM, "log_visit", { ...base, status: "Commercials_Finalised" })).kind).toBe("question");
    });

    it("§9.3 row 8: dealer uninterested → Lost with the reason; notes are the remarks", async () => {
        await run(ASM, "log_visit", {
            ...UC01, outcome: "dealer_uninterested", status: "Lost", lost_reason: "not_interested",
            next_action: "lost", next_visit_date: undefined, interest: undefined,
        });
        expect(stored().plan).toMatchObject({
            lost: { reason: "not_interested", notes: "owner Ramesh, needs 10 batteries at X" }, next_action: "lost", next_visit_date: null,
        });
        expect(stored().preview.lines).toContainEqual({ label: "Status", value: "Under discussion → Lost (not interested)" });
    });

    it("INV6 + date and next-step sanity: every doubtful case is a question and creates NOTHING", async () => {
        const cases: Record<string, unknown>[] = [
            { outcome: "scheduling_issue", status: "Lost", lost_reason: "other" }, // a scheduling issue can't close the lead
            { outcome: "dealer_uninterested" }, // keep open or Lost?
            { outcome: "dealer_uninterested", status: "Lost" }, // why?
            { outcome: "dealer_uninterested", status: "Lost", lost_reason: "price_high", next_action: "lost", next_visit_date: undefined }, // not a visit reason
            { outcome: "productive", status: "Commercials_Explained" }, // productive = no change only
            { outcome: "dealer_uninterested", status: "Lost", lost_reason: "not_interested" }, // Lost but a next visit
            { next_action: "lost", next_visit_date: undefined }, // lost next step, lead not Lost
            { next_visit_date: "2026-09-24" }, // same day as the visit: recordVisit would not schedule it
            { next_visit_date: "2026-09-20" }, // past
            { next_visit_date: "2027-03-01" }, // > 90 days
            { visit_date: "2026-09-26" }, // a visit in the future
            { visit_date: "2026-01-01" }, // > 90 days ago
            { visit_status: "no_show", outcome: undefined, status: "Lost", lost_reason: "not_interested" }, // no visit, no status
            { visit_status: "postponed", outcome: undefined, next_visit_date: "2026-09-24" }, // must be after today
        ];
        for (const c of cases) {
            const r = await run(ASM, "log_visit", { ...UC01, ...c });
            expect(r.kind, JSON.stringify(c)).toBe("question");
        }
        expect(createPending).not.toHaveBeenCalled();
    });

    it("a visit that didn't happen carries no outcome and no date, like the screen sends it", async () => {
        await run(ASM, "log_visit", { ...UC01, visit_status: "no_show", outcome: "dealer_not_present", interest: undefined });
        expect(stored().plan).toMatchObject({ visit_status: "no_show", visit_outcome: null, visit_date: null, next_visit_date: "2026-09-25" });
        expect(stored().preview.lines[0]).toEqual({ label: "Visit", value: "no show" });
    });

    it("UC-11: next step 'convert' is declined with the lead's link; nothing proposed", async () => {
        const r = await run(ASM, "log_visit", { ...UC01, next_action: "convert", next_visit_date: undefined });
        expect(r).toMatchObject({ kind: "declined", crm_url: expect.stringContaining("/asm/lead/DL-1042") });
        expect(createPending).not.toHaveBeenCalled();
    });

    it("warns when the next visit won't reach the Today tab; escalate says where to raise it", async () => {
        findLeadInScope.mockResolvedValue(lead({ asm_id: null }));
        await run(ASM, "log_visit", UC01);
        expect(stored().preview.warning).toMatch(/won't show in your Today's visits tab/);
        findLeadInScope.mockResolvedValue(lead());
        await run(ASM, "log_visit", { ...UC01, next_action: "escalate", next_visit_date: undefined });
        // escalate_lead exists for the ASM: the card says to ask for it, not to go to the screen.
        expect(stored().preview.warning).toMatch(/ask me to escalate this lead/);
    });

    it("not owned / out of scope / pilot off: no pending action", async () => {
        findLeadInScope.mockResolvedValue(lead({ owned: false, current_owner_id: "asm-2" }));
        expect((await run(ASM, "log_visit", UC01)).kind).toBe("declined");
        findLeadInScope.mockResolvedValue(null);
        expect(await run(ASM, "log_visit", UC01)).toEqual({ kind: "not_found" });
        const t = tool(ASM, "log_visit");
        expect((await t.run({ ...ctx(ASM), writesEnabled: false }, t.schema.parse(UC01))).kind).toBe("declined");
        expect(createPending).not.toHaveBeenCalled();
    });
});

// ── mark_lost ───────────────────────────────────────────────────────────────

describe("mark_lost proposals", () => {
    it("from → Lost with the reason; a status change resets the idle clock", async () => {
        const r = await run(ISR, "mark_lost", { lead_id: "DL-1042", lost_reason: "not_interested", notes: "bought elsewhere" });
        expect(r.kind).toBe("preview");
        expect(stored().plan).toEqual({ lead_id: "DL-1042", reason: "not_interested", notes: "bought elsewhere", competitor_name: null });
        expect(stored().preview).toMatchObject({ title: "Mark Lost — ABC Traders", resets_idle_clock: true, needs_second_confirm: false, warning: null });
        expect(stored().preview.lines).toEqual([
            { label: "Status", value: "Under discussion → Lost (not interested)" },
            { label: "Notes", value: "bought elsewhere" },
        ]);
    });

    it("the four high-impact reasons are flagged for a second confirm, with the consequence", async () => {
        for (const reason of ["business_closed", "duplicate_lead", "rejected_by_us_credit", "rejected_by_us_geography"]) {
            await run(ISR, "mark_lost", { lead_id: "DL-1042", lost_reason: reason });
            expect(stored().preview.needs_second_confirm, reason).toBe(true);
            expect(stored().preview.warning, reason).toMatch(/High-impact/);
        }
    });

    it("'other' needs notes (a question); onboarding_dropout is not a reason a rep can pick", async () => {
        expect((await run(ISR, "mark_lost", { lead_id: "DL-1042", lost_reason: "other" })).kind).toBe("question");
        expect((await run(ISR, "mark_lost", { lead_id: "DL-1042", lost_reason: "other", notes: "   " })).kind).toBe("question");
        expect(tool(ISR, "mark_lost").schema.safeParse({ lead_id: "DL-1042", lost_reason: "onboarding_dropout" }).success).toBe(false);
        expect(createPending).not.toHaveBeenCalled();
    });

    it("already Lost / Converted / not owned / out of scope: declined or not_found, nothing proposed", async () => {
        findLeadInScope.mockResolvedValue(lead({ lead_status: "Lost" }));
        expect(await run(ISR, "mark_lost", { lead_id: "DL-1042", lost_reason: "price_high" })).toMatchObject({ kind: "declined" });
        findLeadInScope.mockResolvedValue(lead({ lead_status: "Converted" }));
        expect(await run(ISR, "mark_lost", { lead_id: "DL-1042", lost_reason: "price_high" })).toMatchObject({ kind: "declined" });
        findLeadInScope.mockResolvedValue(lead({ owned: false, current_owner_id: "isr-2" }));
        expect((await run(ISR, "mark_lost", { lead_id: "DL-1042", lost_reason: "price_high" })).kind).toBe("declined");
        findLeadInScope.mockResolvedValue(null);
        expect(await run(ISR, "mark_lost", { lead_id: "DL-1042", lost_reason: "price_high" })).toEqual({ kind: "not_found" });
        expect(createPending).not.toHaveBeenCalled();
    });
});

// ── claim_lead ──────────────────────────────────────────────────────────────

const poolLead = (over: Record<string, unknown> = {}) => ({
    id: "DL-7", shop_name: "Sharma Battery House", dealer_name: "Sharma", city: "Pune", lead_status: "New_Unassigned",
    interest_level: null, updated_at: "2026-09-24T09:00:00Z", total: 1, ...over,
});

describe("claim_lead proposals (UC-05)", () => {
    it("UC-05: an exact phone resolved in the POOL → one preview (owner you, Assigned Not Contacted)", async () => {
        poolRows.push(poolLead());
        const r = await run(ISR, "claim_lead", { phone: "+91 98123 45678" });
        expect(r.kind).toBe("preview");
        expect(stored().plan).toEqual({ lead_id: "DL-7" });
        expect(stored().leadVersion).toEqual(new Date("2026-09-24T09:00:00Z"));
        expect(stored().preview.title).toBe("Claim — Sharma Battery House");
        expect(stored().preview.lines).toContainEqual({ label: "Status", value: `${statusLabel("New_Unassigned")} → ${statusLabel("Assigned_Not_Contacted")}` });
        expect(stored().preview.lines).toContainEqual({ label: "Owner", value: "you" });
        // The lookup is the claim pool, never the whole scope.
        const q = sqlText(execute.mock.calls[0]![0]);
        expect(q).toContain("dl.current_owner_id IS NULL");
        // ID 45: exact last-10-digit match, never a name search over the pool.
        expect(q).not.toMatch(/ILIKE/);
        expect(q).toMatch(/jsonb_array_elements_text/);
        expect(new PgDialect().sqlToQuery(execute.mock.calls[0]![0]).params).toContain('["9812345678"]');
    });

    it("an ASM may claim in any territory (ID 45); the preview makes them the field ASM", async () => {
        poolRows.push(poolLead({ lead_status: null }));
        await run(ASM, "claim_lead", { lead_id: "DL-7" });
        const q = sqlText(execute.mock.calls[0]![0]);
        expect(q).toContain("dl.current_owner_id IS NULL");
        expect(stored().preview.lines).toContainEqual({ label: "Status", value: `${statusLabel("New_Unassigned")} → ${statusLabel("Assigned_Not_Contacted")}` });
        expect(stored().preview.lines).toContainEqual({ label: "Field ASM", value: "you (visits go to your Today's visits tab)" });
    });

    it("ID 45: outside the ASM's territory → a warning on the card; a released lead keeps its stage (S3)", async () => {
        poolRows.push(poolLead({ lead_status: "Under_Discussion" }));
        const territory = (ok: boolean) =>
            execute.mockImplementation(async (q: SQL) => (/asm_territories/.test(sqlText(q)) ? [{ ok }] : poolRows));
        territory(false);
        await run(ASM, "claim_lead", { lead_id: "DL-7" });
        expect(stored().preview.warning).toMatch(/outside your territory/);
        // The writer lifts only a New / unstatused lead (isForward): no move on the card either.
        expect(stored().preview.lines).toContainEqual({ label: "Status", value: `no change (${statusLabel("Under_Discussion")})` });
        territory(true);
        await run(ASM, "claim_lead", { lead_id: "DL-7" });
        expect(stored().preview.warning).toBeNull();
        // An ISR's claim is never territory-checked.
        territory(false);
        await run(ISR, "claim_lead", { lead_id: "DL-7" });
        expect(stored().preview.warning).toBeNull();
        execute.mockImplementation(async () => poolRows);
    });

    it("a comma list matching two leads → candidates, never a pick; no match → not_found; a name is not a phone", async () => {
        poolRows.push(poolLead({ total: 2 }), poolLead({ id: "DL-8", shop_name: "Sharma Battery House 2", total: 2 }));
        const r = await run(ISR, "claim_lead", { phone: "9812345678, 9876543210" });
        expect(r.kind).toBe("candidates");
        if (r.kind === "candidates") expect(r.rows.map((x) => x.id)).toEqual(["DL-7", "DL-8"]);
        poolRows.length = 0;
        expect(await run(ISR, "claim_lead", { phone: "9000000000" })).toEqual({ kind: "not_found" });
        // ID 45: a name is not resolved in the pool — the tool asks for the number, no query runs.
        execute.mockClear();
        expect(tool(ISR, "claim_lead").schema.safeParse({ name: "Sharma" }).success).toBe(false);
        expect((await run(ISR, "claim_lead", { phone: "Sharma Battery House" })).kind).toBe("question");
        expect(execute).not.toHaveBeenCalled();
        expect(createPending).not.toHaveBeenCalled();
    });

    it("an id outside the pool: off the user's tabs = not_found; on them = the reason only (no territory block, ID 45)", async () => {
        findClaimState.mockResolvedValue(null);
        expect(await run(ASM, "claim_lead", { lead_id: "DL-9" })).toEqual({ kind: "not_found" });
        // A pool-tab lead (e.g. ASM territory): the reason, but no CRM link — not in the read scope.
        findClaimState.mockResolvedValue({ owned: false, has_owner: false, readable: false });
        expect(await run(ASM, "claim_lead", { lead_id: "DL-9" })).toEqual({ kind: "declined", reason: "This lead can't be claimed.", crm_url: null });
        findClaimState.mockResolvedValue({ owned: false, has_owner: true, readable: true });
        expect(await run(ISR, "claim_lead", { lead_id: "DL-9" })).toMatchObject({ kind: "declined", reason: expect.stringMatching(/already has an owner/), crm_url: expect.any(String) });
        findClaimState.mockResolvedValue({ owned: true, has_owner: true, readable: true });
        expect(await run(ISR, "claim_lead", { lead_id: "DL-9" })).toMatchObject({ kind: "declined", reason: "You already own this lead." });
        // The explanation never goes through the read scope's lead details.
        expect(findLeadInScope).not.toHaveBeenCalled();
        expect(createPending).not.toHaveBeenCalled();
    });

    it("needs a lead id or a phone; pilot off → declined before any lookup", async () => {
        expect(tool(ISR, "claim_lead").schema.safeParse({}).success).toBe(false);
        const t = tool(ISR, "claim_lead");
        expect((await t.run({ ...ctx(ISR), writesEnabled: false }, t.schema.parse({ phone: "9812345678" }))).kind).toBe("declined");
        expect(execute).not.toHaveBeenCalled();
    });
});

// ── Appliers ────────────────────────────────────────────────────────────────

describe("gate 5 appliers (run inside the executor's transaction)", () => {
    const txExecute = vi.fn(async () => [{ id: "DL-7" }]);
    const TX = { fake: "tx", execute: txExecute };
    const apply = (t: "log_visit" | "mark_lost" | "claim_lead", user: AssistantUser, plan: unknown, step: 1 | 2 = 1) =>
        APPLIERS[t].apply({ tx: TX as never, user, step }, APPLIERS[t].schema.parse(plan));
    const visitPlan = {
        lead_id: "DL-1042", visit_status: "visited", visit_outcome: "productive", visit_date: "2026-09-24",
        remarks: "owner Ramesh", next_action: "next_visit", next_visit_date: "2026-09-25",
        interest: "hot", status_to: null, lost: null,
    };

    it("every write tool has an applier", () => {
        for (const t of WRITE_TOOL_NAMES) expect(APPLIERS[t], t).toBeDefined();
    });

    it("UC-01: visit (+ scheduled next visit) and interest on the SAME tx; the IST visit day is passed explicitly", async () => {
        const after = await apply("log_visit", ASM, visitPlan);
        expect(recordVisit).toHaveBeenCalledWith(
            {
                leadId: "DL-1042", asmId: "asm-1", visit_status: "visited", visit_outcome: "productive",
                actual_visit_date: "2026-09-24", visit_remarks: "owner Ramesh", next_action: "next_visit", next_visit_date: "2026-09-25",
                pjpStopId: null,
            },
            { tx: TX },
        );
        expect(setInterestLevel).toHaveBeenCalledWith(expect.objectContaining({ leadId: "DL-1042", level: "hot" }), { tx: TX });
        expect(logLeadTouchpoint).not.toHaveBeenCalled();
        expect(markLeadLost).not.toHaveBeenCalled();
        // ID 77: a done visit always runs the visit-status writer (it ends Awaiting field visit).
        expect(applyVisitStatus).toHaveBeenCalledWith(TX, expect.objectContaining({ leadId: "DL-1042", requested: null }));
        expect(after).toMatchObject({ visit_id: "v-1", scheduled_visit_id: "v-2", status_history_id: "h-1" });
        // After commit: the same notice the visit route sends, to whoever transferred the lead.
        expect(notifyLeadPerson).not.toHaveBeenCalled();
        await after.afterCommit!();
        expect(transferWatchers).toHaveBeenCalledWith("DL-1042");
        expect(notifyLeadPerson).toHaveBeenCalledWith({
            userId: "isr-9", actorId: "asm-1", leadId: "DL-1042", type: "lead.visit_update", title: "Field visit done",
            message: "{by} visited {lead} — outcome: productive. owner Ramesh",
        });
        // ID 179: a manager pressed Transfer — the rep who owned the lead is told too.
        transferWatchers.mockResolvedValueOnce(["isr-9", "sh-1"]);
        notifyLeadPerson.mockClear();
        await after.afterCommit!();
        expect(notifyLeadPerson.mock.calls.map((c) => (c[0] as { userId: string }).userId)).toEqual(["isr-9", "sh-1"]);
        // A visit that didn't happen sends nothing (the route notifies visited / scheduled only).
        const missed = await apply("log_visit", ASM, { ...visitPlan, visit_status: "no_show", visit_outcome: null, visit_date: null, interest: null });
        expect(missed.afterCommit).toBeUndefined();
    });

    it("status change and Lost go on the same tx, AFTER the visit; high-impact only at step 2", async () => {
        // ID 80: the card's status_to is a preview, never an instruction — the
        // applier hands the visit OUTCOME to the shared rule and asks for nothing.
        await apply("log_visit", ASM, { ...visitPlan, interest: null, status_to: "Commercials_Finalised" });
        expect(applyVisitStatus).toHaveBeenCalledWith(TX, expect.objectContaining({ requested: null, outcome: "productive", interest: null }));
        vi.clearAllMocks();
        const lost = { ...visitPlan, next_action: "lost", next_visit_date: null, lost: { reason: "not_interested", notes: "x" } };
        await apply("log_visit", ASM, lost);
        expect(recordVisit.mock.invocationCallOrder[0]).toBeLessThan(markLeadLost.mock.invocationCallOrder[0]!);
        expect(markLeadLost).toHaveBeenCalledWith(expect.objectContaining({ reason: "not_interested", confirmedHighImpact: false }), { tx: TX });
        expect(APPLIERS.log_visit.needsSecondConfirm(APPLIERS.log_visit.schema.parse(lost))).toBe(false);
    });

    it("a visit plan can't be applied by an ISR; a tampered plan (convert) is refused by the schema", async () => {
        await expect(apply("log_visit", ISR, visitPlan)).rejects.toThrow(/role/);
        expect(() => APPLIERS.log_visit.schema.parse({ ...visitPlan, next_action: "convert" })).toThrow();
        expect(recordVisit).not.toHaveBeenCalled();
    });

    it("mark_lost: markLeadLost on the tx; confirmedHighImpact ONLY at step 2", async () => {
        const plan = { lead_id: "DL-1042", reason: "duplicate_lead", notes: null };
        expect(APPLIERS.mark_lost.needsSecondConfirm(APPLIERS.mark_lost.schema.parse(plan))).toBe(true);
        expect(APPLIERS.mark_lost.secondConfirmWarning(APPLIERS.mark_lost.schema.parse(plan))).toMatch(/Tap Confirm again/);
        await apply("mark_lost", ISR, plan, 2);
        expect(markLeadLost).toHaveBeenCalledWith(
            { leadId: "DL-1042", actor: { id: "isr-1", role: "inside_sales_rep" }, reason: "duplicate_lead", notes: null, competitorName: null, confirmedHighImpact: true },
            { tx: TX },
        );
        expect(() => APPLIERS.mark_lost.schema.parse({ ...plan, reason: "onboarding_dropout" })).toThrow();
    });

    it("claim_lead: pool re-check on the locked row (tx), then claimLead on the tx with the role", async () => {
        expect(APPLIERS.claim_lead.ownership).toBe("claim");
        expect(await APPLIERS.claim_lead.assertClaimable(TX as never, "DL-7", ASM)).toBe(true);
        expect(sqlText((txExecute.mock.calls as unknown as [SQL][])[0]![0])).toContain("dl.current_owner_id IS NULL");
        txExecute.mockResolvedValueOnce([]);
        expect(await APPLIERS.claim_lead.assertClaimable(TX as never, "DL-7", ASM)).toBe(false);

        await apply("claim_lead", ASM, { lead_id: "DL-7" });
        expect(claimLead).toHaveBeenCalledWith("DL-7", "asm-1", { tx: TX, actorRole: "asm" });
        claimLead.mockResolvedValueOnce({ ok: false, reason: "already_owned" });
        await expect(apply("claim_lead", ISR, { lead_id: "DL-7" })).rejects.toBeInstanceOf(ActionRejected);
    });
});

// ── 24 Nov tree: Type of business (one) + Segment (one or more for a battery sale) ──

describe("log_visit — type of business and segment are required", () => {
    const vbt = () => import("@/lib/leads/visitBusinessType");
    const untyped = { business_type: null, segments: [] };

    it("asks for the type when the lead has none and the ASM gave none; nothing is proposed", async () => {
        const { currentLeadType } = await vbt();
        vi.mocked(currentLeadType).mockResolvedValueOnce(untyped);
        const r = await run(ASM, "log_visit", UC01);
        expect(r).toMatchObject({ kind: "question" });
        expect((r as { question: string }).question).toMatch(/type of business\? \(Battery Sale, Buyback, Scrap, Other\)/);
        expect(createPending).not.toHaveBeenCalled();
    });

    it("a battery sale with no segment anywhere asks for the segment", async () => {
        const { currentLeadType } = await vbt();
        vi.mocked(currentLeadType).mockResolvedValueOnce(untyped);
        const r = await run(ASM, "log_visit", { ...UC01, business_type: "battery_sale" });
        expect((r as { question: string }).question).toMatch(/3W batteries, 2W batteries, Solar, Inverter, BESS, ESS/);
        expect(createPending).not.toHaveBeenCalled();
    });

    it("buyback needs no segment", async () => {
        const { currentLeadType } = await vbt();
        vi.mocked(currentLeadType).mockResolvedValueOnce(untyped);
        const r = await run(ASM, "log_visit", { ...UC01, business_type: "buyback" });
        expect(r.kind).toBe("preview");
        expect(stored().plan).toMatchObject({ business_type: "buyback", segments: [] });
    });

    it("type + segments said in chat go on the plan and the card (spellings normalised)", async () => {
        const { currentLeadType } = await vbt();
        vi.mocked(currentLeadType).mockResolvedValueOnce(untyped);
        const r = await run(ASM, "log_visit", { ...UC01, business_type: "battery_sale", segments: ["3W", "solar", "nonsense"] });
        expect(r.kind).toBe("preview");
        expect(stored().plan).toMatchObject({ business_type: "battery_sale", segments: ["3W batteries", "Solar"] });
        expect(stored().preview.lines).toContainEqual({ label: "Business", value: "Battery Sale" });
        expect(stored().preview.lines).toContainEqual({ label: "Segment", value: "3W batteries, Solar" });
    });

    it("a lead already typed and segmented writes nothing", async () => {
        await run(ASM, "log_visit", UC01);
        expect(stored().plan).toMatchObject({ business_type: null, segments: [] });
        expect(stored().preview.lines.some((l) => l.label === "Business" || l.label === "Segment")).toBe(false);
    });

    it("the applier checks + writes type and segments in the visit's transaction, BEFORE the visit", async () => {
        const { applyVisitBusinessType } = await vbt();
        const TX = { tag: "tx" };
        const plan = APPLIERS.log_visit.schema.parse({
            lead_id: "DL-1042", visit_status: "visited", visit_outcome: "productive", visit_date: "2026-09-24",
            remarks: "owner Ramesh", next_action: "next_visit", next_visit_date: "2026-09-25",
            interest: null, status_to: null, lost: null, business_type: "battery_sale", segments: ["ESS"],
        });
        await APPLIERS.log_visit.apply({ tx: TX as never, user: ASM, step: 1 }, plan);
        expect(applyVisitBusinessType).toHaveBeenCalledWith(TX, "DL-1042", { business_type: "battery_sale", segments: ["ESS"] });
        expect(vi.mocked(applyVisitBusinessType).mock.invocationCallOrder[0]).toBeLessThan(recordVisit.mock.invocationCallOrder[0]!);
        // A plan stored before 24 Nov has neither field: null / [].
        const old = APPLIERS.log_visit.schema.parse({
            ...(plan as Record<string, unknown>), business_type: undefined, segments: undefined,
        }) as { business_type: string | null; segments: string[] };
        expect(old).toMatchObject({ business_type: null, segments: [] });
    });
});
