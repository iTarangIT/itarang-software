// E-401 — the PJP write tools: the lock is answered BEFORE a card exists, a
// claim is announced in the preview, a cancel works on today, nothing moves
// onto or off today, and a locked day inside a week plan is skipped with a
// note. The store is mocked; the rules (pjpRules) run for real.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

const createPending = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({ id: "act-1", expiresAt: new Date() }));
vi.mock("../actions", async (orig) => ({ ...(await orig<typeof import("../actions")>()), createPending }));

const hasPjp = vi.fn(async () => true);
const loadOwnStop = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => null);
const resolveDealer = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => null);
const getPlan = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => null);
const duplicateOn = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => null);
const addStop = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({ id: "s-new", planned_date: "2026-09-25" }));
const dropStop = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({ deleted: false, stop: { plan_status: "not_visited" }, copy: null }));
vi.mock("@/lib/pjp/pjpStore", () => ({
    hasPjp,
    loadOwnStop,
    resolveDealer,
    getPlan,
    duplicateOn,
    addStop,
    dropStop,
    moveStop: vi.fn(),
    setPurpose: vi.fn(),
    setDayOff: vi.fn(),
    recordOutcome: vi.fn(),
    saveWeekIn: vi.fn(),
}));
// E-403 — the visit report store (the extractor runs for real: no key → the words are kept as they came).
const hasPjpReview = vi.fn(async () => true);
const saveVisitReport = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({ id: "22222222-2222-4222-8222-222222222222", plan_status: "verified" }));
vi.mock("@/lib/pjp/pjpReview", () => ({ hasPjpReview, saveVisitReport }));

const { toolsFor } = await import("../registry");
const { APPLIERS } = await import("../appliers");
const { LOCK_MESSAGE, PAST_MESSAGE, PjpLockedError } = await import("@/lib/pjp/pjpRules");
import type { AssistantUser, Preview, ToolContext } from "../types";

const ASM: AssistantUser = { id: "asm-1", name: "Rahul", role: "asm" };
// Thu 24 Sep 2026, 17:30 IST → today = 2026-09-24, tomorrow Fri 25, Sat 26.
const NOW = new Date("2026-09-24T12:00:00Z");
const TODAY = "2026-09-24";
const TOMORROW = "2026-09-25";
const ctx = (writesEnabled = true): ToolContext => ({ user: ASM, messageId: "11111111-1111-4111-8111-111111111111", now: NOW, writesEnabled });

const tool = (name: string) => toolsFor("asm", true).find((t) => t.name === name)!;
const run = async (name: string, input: Record<string, unknown>, c = ctx()) => {
    const t = tool(name);
    return t.run(c, t.schema.parse(input));
};
const stored = () => createPending.mock.calls.at(-1)![0] as { plan: Record<string, unknown>; preview: Preview; leadId: unknown; tool: string };

const STOP_ID = "22222222-2222-4222-8222-222222222222";
const stop = (over: Record<string, unknown> = {}) => ({
    id: STOP_ID, plan_id: "p-1", planned_date: TODAY, account_id: "acc-1", dealer_lead_id: null, dealer_name: "Rk Agency",
    purpose: "battery_sale", remark: null, sequence: 1, plan_status: "planned", visit_id: null, visit_capture_id: null,
    outcome_json: null, skip_reason: null, moved_to_stop_id: null, from_stop_id: null, source: "crm", created_by: "asm-1",
    edited_by: null, edited_at: null, completed_at: null, created_at: "2026-09-21T04:00:00Z", owner_user_id: "asm-1", ...over,
});
const account = { kind: "account", account_id: "acc-1", dealer_lead_id: null, name: "Rk Agency", city: "Pune" };
const unowned = { kind: "unowned_lead", account_id: null, dealer_lead_id: "DL-77", name: "Shree Balaji", city: "Nashik" };

beforeEach(() => {
    vi.clearAllMocks();
    hasPjp.mockResolvedValue(true);
    loadOwnStop.mockResolvedValue(null);
    resolveDealer.mockResolvedValue(account);
    getPlan.mockResolvedValue(null);
    duplicateOn.mockResolvedValue(null);
});

describe("record_pjp_visit_report — E-403, the voice note / words after a stop", () => {
    const text = "Dealer se mila, 2 battery order liya, payment Friday ko. GST copy pending hai.";
    it("a stop still planned → declined: check in first; a cancelled one → declined", async () => {
        loadOwnStop.mockResolvedValue(stop());
        expect(await run("record_pjp_visit_report", { stop_id: STOP_ID, text })).toMatchObject({ kind: "declined", reason: expect.stringContaining("check-in") });
        loadOwnStop.mockResolvedValue(stop({ plan_status: "not_visited" }));
        expect(await run("record_pjp_visit_report", { stop_id: STOP_ID, text })).toMatchObject({ kind: "declined" });
        expect(createPending).not.toHaveBeenCalled();
    });
    it("E-403 not applied → unavailable, no card", async () => {
        hasPjpReview.mockResolvedValueOnce(false);
        loadOwnStop.mockResolvedValue(stop({ plan_status: "verified" }));
        expect(await run("record_pjp_visit_report", { stop_id: STOP_ID, text })).toMatchObject({ kind: "unavailable" });
        expect(createPending).not.toHaveBeenCalled();
    });
    it("a verified stop → the preview card with the words kept verbatim, source voice, the purpose question answered", async () => {
        loadOwnStop.mockResolvedValue(stop({ plan_status: "verified" }));
        const r = await run("record_pjp_visit_report", { stop_id: STOP_ID, text, source: "voice", achieved: "partial" });
        expect(r.kind).toBe("preview");
        const s = stored();
        expect(s.tool).toBe("record_pjp_visit_report");
        expect(s.leadId).toBeNull();
        const plan = s.plan as { stop_id: string; report: Record<string, unknown> };
        expect(plan.stop_id).toBe(STOP_ID);
        expect(plan.report).toMatchObject({ transcript: text, source: "voice", channel: "whatsapp", achieved: "partial" });
        // No Gemini key in tests → the words themselves are the summary.
        expect(plan.report.summary).toBe(text);
        expect(plan.report.extracted_by).toBe("none");
        expect(s.preview.title).toBe("Visit report — Rk Agency");
        expect(s.preview.lines).toEqual(expect.arrayContaining([{ label: "Order / quotation issued", value: "Partly done" }, { label: "Summary", value: text }]));
    });
    it("the applier stores the finished report through saveVisitReport as the WhatsApp actor; a non-ASM is refused", async () => {
        const raw = {
            stop_id: STOP_ID,
            report: { transcript: text, summary: text, discussed: [], completed: ["Order"], pending: ["GST copy"], next_step: null, achieved: null, source: "voice", channel: "whatsapp", recorded_at: "2026-09-24T12:00:00.000Z", extracted_by: "none" },
        };
        const plan = APPLIERS.record_pjp_visit_report.schema.parse(raw);
        const out = await APPLIERS.record_pjp_visit_report.apply({ tx: {} as never, user: ASM, step: 1 }, plan);
        expect(out).toMatchObject({ stop_id: STOP_ID, summary: text });
        expect(saveVisitReport).toHaveBeenCalledWith({}, STOP_ID, "asm-1", raw.report, { id: "asm-1", source: "whatsapp" });
        await expect(APPLIERS.record_pjp_visit_report.apply({ tx: {} as never, user: { ...ASM, role: "inside_sales_rep" }, step: 1 }, plan)).rejects.toThrow(/role/);
    });
});

describe("gates", () => {
    it("writes off → WRITES_OFF before any lookup; migration missing → unavailable", async () => {
        expect((await run("add_pjp_stop", { date: TOMORROW, account_id: "acc-1", purpose: "battery_sale" }, ctx(false))).kind).toBe("declined");
        expect(resolveDealer).not.toHaveBeenCalled();
        hasPjp.mockResolvedValue(false);
        expect((await run("add_pjp_stop", { date: TOMORROW, account_id: "acc-1", purpose: "battery_sale" })).kind).toBe("unavailable");
        expect(createPending).not.toHaveBeenCalled();
    });

    it("the PJP tools are ASM-only", () => {
        const isr = toolsFor("inside_sales_rep", true).map((t) => t.name);
        expect(isr.filter((n) => n.includes("pjp") || n === "find_dealer" || n === "get_last_visit")).toEqual([]);
        expect(toolsFor("asm", true).map((t) => t.name)).toEqual(expect.arrayContaining(["add_pjp_stop", "save_pjp_week", "drop_pjp_stop", "move_pjp_stop", "get_pjp", "pjp_checkin_link"]));
    });
});

describe("add_pjp_stop", () => {
    it("today is open for adding (5 Dec: a closed shop → another one): a card, like any other day", async () => {
        const r = await run("add_pjp_stop", { date: TODAY, account_id: "acc-1", purpose: "battery_sale" });
        expect(r.kind).toBe("preview");
        expect(createPending).toHaveBeenCalledTimes(1);
        expect(stored().plan).toMatchObject({ planned_date: TODAY, account_id: "acc-1" });
        expect(stored().preview.no_expiry).toBe(true);
    });

    it("a past day and a Sunday are declined too", async () => {
        expect((await run("add_pjp_stop", { date: "2026-09-23", account_id: "acc-1", purpose: "battery_sale" })).kind).toBe("declined");
        expect((await run("add_pjp_stop", { date: "2026-09-27", account_id: "acc-1", purpose: "battery_sale" })).kind).toBe("declined");
        expect(createPending).not.toHaveBeenCalled();
    });

    it("tomorrow, own dealer account → one pending card with day / dealer / purpose, no lead bound", async () => {
        const r = await run("add_pjp_stop", { date: TOMORROW, account_id: "acc-1", purpose: "battery_sale", remark: "10 batteries" });
        expect(r.kind).toBe("preview");
        expect(createPending).toHaveBeenCalledTimes(1);
        const a = stored();
        expect(a.tool).toBe("add_pjp_stop");
        expect(a.leadId).toBeNull();
        expect(a.plan).toEqual({
            planned_date: TOMORROW, account_id: "acc-1", dealer_lead_id: null, claim_lead_id: null, dealer_name: "Rk Agency",
            purpose: "battery_sale", remark: "10 batteries", force: false,
        });
        expect(a.preview.lines).toEqual([
            { label: "Day", value: "Fri 25 Sep" },
            { label: "Dealer", value: "Rk Agency, Pune" },
            { label: "Purpose", value: "Battery sale" },
            { label: "Remark", value: "10 batteries" },
        ]);
        expect(a.preview).toMatchObject({ resets_idle_clock: false, warning: null });
        expect(a.preview.crm_url).toContain("/asm/pjp");
    });

    it("an unowned territory lead: asks first; with claim:true the card warns that the lead will be claimed", async () => {
        resolveDealer.mockResolvedValue(unowned);
        const ask = await run("add_pjp_stop", { date: TOMORROW, lead_id: "DL-77", purpose: "onboarding" });
        expect(ask.kind).toBe("question");
        expect(ask.kind === "question" && ask.question).toContain("Aapke naam karke");
        expect(createPending).not.toHaveBeenCalled();

        const r = await run("add_pjp_stop", { date: TOMORROW, lead_id: "DL-77", purpose: "onboarding", claim: true });
        expect(r.kind).toBe("preview");
        const a = stored();
        expect(a.plan).toMatchObject({ claim_lead_id: "DL-77", dealer_lead_id: null, dealer_name: "Shree Balaji" });
        expect(a.preview.warning).toContain("aapke naam ho jayegi");
        expect(a.preview.lines[1]).toEqual({ label: "Dealer", value: "Shree Balaji, Nashik (abhi kisi ke paas nahi – aapke naam ho jayegi)" });
    });

    it("no id yet → asks for find_dealer; 'other' without a remark → asks; same dealer same day → asks unless force", async () => {
        expect((await run("add_pjp_stop", { date: TOMORROW, dealer_name: "Rk", purpose: "battery_sale" })).kind).toBe("question");
        expect((await run("add_pjp_stop", { date: TOMORROW, account_id: "acc-1", purpose: "other" })).kind).toBe("question");
        getPlan.mockResolvedValue({ id: "p-1", days_off: [] });
        duplicateOn.mockResolvedValue({ id: "s-9", purpose: "payment" });
        const dup = await run("add_pjp_stop", { date: TOMORROW, account_id: "acc-1", purpose: "battery_sale" });
        expect(dup.kind).toBe("question");
        expect(createPending).not.toHaveBeenCalled();
        expect((await run("add_pjp_stop", { date: TOMORROW, account_id: "acc-1", purpose: "battery_sale", force: true })).kind).toBe("preview");
    });

    it("an Off day is declined", async () => {
        getPlan.mockResolvedValue({ id: "p-1", days_off: [{ date: TOMORROW, reason: "leave" }] });
        const r = await run("add_pjp_stop", { date: TOMORROW, account_id: "acc-1", purpose: "battery_sale" });
        expect(r).toMatchObject({ kind: "declined" });
        expect(r.kind === "declined" && r.reason).toContain("Off");
    });

    it("applier: the store's lock / conflict becomes the rep's own sentence (ActionRejected refused)", async () => {
        const plan = stored_plan();
        addStop.mockRejectedValueOnce(new PjpLockedError(LOCK_MESSAGE));
        await expect(APPLIERS.add_pjp_stop.apply({ tx: {} as never, user: ASM, step: 1 }, APPLIERS.add_pjp_stop.schema.parse(plan))).rejects.toMatchObject({
            reason: "refused",
            detail: LOCK_MESSAGE,
        });
        const out = await APPLIERS.add_pjp_stop.apply({ tx: {} as never, user: ASM, step: 1 }, APPLIERS.add_pjp_stop.schema.parse({ ...plan, claim_lead_id: "DL-77", dealer_lead_id: null }));
        expect(out).toMatchObject({ stop_id: "s-new", claimed: true });
        expect(addStop).toHaveBeenLastCalledWith({}, expect.objectContaining({ ownerId: "asm-1", claim_lead_id: "DL-77" }), { id: "asm-1", source: "whatsapp" });
    });
});

const stored_plan = () => ({
    planned_date: TOMORROW, account_id: "acc-1", dealer_lead_id: null, claim_lead_id: null, dealer_name: "Rk Agency",
    purpose: "battery_sale", remark: null, force: false,
});

describe("drop_pjp_stop — the one change allowed on today", () => {
    it("today's planned stop → a card with the reason and what it does", async () => {
        loadOwnStop.mockResolvedValue(stop());
        const r = await run("drop_pjp_stop", { stop_id: STOP_ID, reason: "dukaan_band" });
        expect(r.kind).toBe("preview");
        const a = stored();
        expect(a.plan).toEqual({ stop_id: STOP_ID, reason: "dukaan_band", remark: null });
        expect(a.preview.lines.map((l) => l.label)).toEqual(["Day", "Purpose", "Reason", "Effect"]);
        expect(a.preview.lines[3].value).toContain("Not visited");
    });

    it("kal_jaunga on today says the copy goes to the next working day, skipping an Off day", async () => {
        loadOwnStop.mockResolvedValue(stop());
        getPlan.mockResolvedValue({ id: "p-1", days_off: [{ date: TOMORROW, reason: "leave" }] });
        await run("drop_pjp_stop", { stop_id: STOP_ID, reason: "kal_jaunga" });
        expect(stored().preview.lines[3].value).toContain("Sat 26 Sep");
    });

    it("someone else's stop does not exist; a verified stop and a past day are declined; 'other' needs a remark", async () => {
        expect((await run("drop_pjp_stop", { stop_id: STOP_ID, reason: "dukaan_band" })).kind).toBe("not_found");
        loadOwnStop.mockResolvedValue(stop({ plan_status: "verified" }));
        expect((await run("drop_pjp_stop", { stop_id: STOP_ID, reason: "dukaan_band" })).kind).toBe("declined");
        loadOwnStop.mockResolvedValue(stop({ planned_date: "2026-09-23" }));
        expect((await run("drop_pjp_stop", { stop_id: STOP_ID, reason: "dukaan_band" })).kind).toBe("declined");
        loadOwnStop.mockResolvedValue(stop());
        expect((await run("drop_pjp_stop", { stop_id: STOP_ID, reason: "other" })).kind).toBe("question");
        expect(createPending).not.toHaveBeenCalled();
    });
});

describe("move_pjp_stop", () => {
    it("a today stop cannot leave today; nothing moves onto today", async () => {
        loadOwnStop.mockResolvedValue(stop());
        expect(await run("move_pjp_stop", { stop_id: STOP_ID, to_date: TOMORROW })).toMatchObject({ kind: "declined", reason: LOCK_MESSAGE });
        loadOwnStop.mockResolvedValue(stop({ planned_date: TOMORROW }));
        expect(await run("move_pjp_stop", { stop_id: STOP_ID, to_date: TODAY })).toMatchObject({ kind: "declined", reason: LOCK_MESSAGE });
        expect(createPending).not.toHaveBeenCalled();
    });

    it("open day → open day of the same week is a card; another week is declined", async () => {
        loadOwnStop.mockResolvedValue(stop({ planned_date: TOMORROW }));
        expect((await run("move_pjp_stop", { stop_id: STOP_ID, to_date: "2026-09-26" })).kind).toBe("preview");
        expect(stored().plan).toEqual({ stop_id: STOP_ID, to_date: "2026-09-26" });
        expect((await run("move_pjp_stop", { stop_id: STOP_ID, to_date: "2026-09-29" })).kind).toBe("declined");
    });
});

describe("set_pjp_purpose / set_pjp_day_off", () => {
    it("purpose change on today is declined; on an open day it is a card", async () => {
        loadOwnStop.mockResolvedValue(stop());
        expect(await run("set_pjp_purpose", { stop_id: STOP_ID, purpose: "payment" })).toMatchObject({ kind: "declined", reason: LOCK_MESSAGE });
        loadOwnStop.mockResolvedValue(stop({ planned_date: TOMORROW }));
        expect((await run("set_pjp_purpose", { stop_id: STOP_ID, purpose: "payment" })).kind).toBe("preview");
    });

    it("today Off is declined; tomorrow Off is a card; already Off / already working → declined", async () => {
        expect(await run("set_pjp_day_off", { date: TODAY, reason: "leave" })).toMatchObject({ kind: "declined", reason: LOCK_MESSAGE });
        expect((await run("set_pjp_day_off", { date: TOMORROW, reason: "leave" })).kind).toBe("preview");
        expect(stored().plan).toEqual({ date: TOMORROW, reason: "leave" });
        expect((await run("set_pjp_day_off", { date: TOMORROW, reason: null })).kind).toBe("declined");
        getPlan.mockResolvedValue({ id: "p-1", days_off: [{ date: TOMORROW, reason: "leave" }] });
        expect((await run("set_pjp_day_off", { date: TOMORROW, reason: "travel" })).kind).toBe("declined");
        expect((await run("set_pjp_day_off", { date: TOMORROW, reason: null })).kind).toBe("preview");
    });
});

describe("save_pjp_week — one card for the whole week", () => {
    it("a stop on a past day is skipped with the past line in the warning; today (5 Dec) and the rest go in, grouped by day", async () => {
        const r = await run("save_pjp_week", {
            stops: [
                { date: "2026-09-23", account_id: "acc-1", purpose: "battery_sale" },
                { date: TODAY, account_id: "acc-1", purpose: "battery_sale" },
                { date: TOMORROW, account_id: "acc-1", purpose: "payment" },
                { date: "2026-09-26", account_id: "acc-1", purpose: "service" },
            ],
            days_off: [{ date: TODAY, reason: "leave" }],
        });
        expect(r.kind).toBe("preview");
        const a = stored();
        // Today cannot be marked Off (the day has begun), so that Off is dropped too.
        expect(a.plan).toMatchObject({ week_start: "2026-09-21", days_off: [] });
        expect((a.plan.stops as unknown[]).length).toBe(3);
        expect(a.preview.lines).toEqual([
            { label: "Thu 24 Sep", value: "Rk Agency (Battery sale)" },
            { label: "Fri 25 Sep", value: "Rk Agency (Payment)" },
            { label: "Sat 26 Sep", value: "Rk Agency (Service)" },
        ]);
        expect(a.preview.warning).toContain(PAST_MESSAGE);
        expect(a.preview.warning).toContain(LOCK_MESSAGE); // the Off on today
        expect(a.preview.title).toBe("PJP 21–26 Sep — 3 stops");
        expect(a.preview.no_expiry).toBe(true);
    });

    it("only locked stops → declined, no card; an unresolved name → a question listing it", async () => {
        expect((await run("save_pjp_week", { stops: [{ date: "2026-09-23", account_id: "acc-1", purpose: "battery_sale" }] })).kind).toBe("declined");
        expect(createPending).not.toHaveBeenCalled();
        const q = await run("save_pjp_week", { stops: [{ date: TOMORROW, dealer_name: "Shree Balaji", purpose: "onboarding" }] });
        expect(q.kind).toBe("question");
        expect(q.kind === "question" && q.question).toContain("Shree Balaji");
    });

    it("unowned leads inside the week need claim:true and are named in the warning", async () => {
        resolveDealer.mockResolvedValue(unowned);
        expect((await run("save_pjp_week", { stops: [{ date: TOMORROW, lead_id: "DL-77", purpose: "onboarding" }] })).kind).toBe("question");
        const r = await run("save_pjp_week", { stops: [{ date: TOMORROW, lead_id: "DL-77", purpose: "onboarding", claim: true }] });
        expect(r.kind).toBe("preview");
        expect(stored().preview.warning).toBe("Aapke naam ho jayegi: Shree Balaji.");
        expect((stored().plan.stops as Array<{ claim_lead_id: string | null }>)[0].claim_lead_id).toBe("DL-77");
    });
});
