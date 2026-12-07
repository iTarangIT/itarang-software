// E-401 — the PJP tap handler: today's stop offers Check-in + Cancel only, a
// locked day refuses add / move / purpose with the lock line, a write tap ends
// in the tool's card (runToolDirect), and "other" asks for the words first.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

const hasPjp = vi.fn(async () => true);
const loadOwnStop = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => null);
const lastChange = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => null);
const confirmTomorrow = vi.fn<(...a: unknown[]) => Promise<void>>(async () => {});
const listWeek = vi.fn<(...a: unknown[]) => Promise<unknown>>();
vi.mock("@/lib/pjp/pjpStore", () => ({ hasPjp, loadOwnStop, lastChange, confirmTomorrow, listWeek }));
// E-403 — the review loop + visit report.
const hasPjpReview = vi.fn(async () => true);
const submitWeek = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({ plan: { id: "p-1", period_start: "2026-09-21", owner_user_id: "asm-1" }, stops: 3, days: 2 }));
vi.mock("@/lib/pjp/pjpReview", () => ({ hasPjpReview, submitWeek }));
const notifyWeekSubmitted = vi.fn(async () => undefined);
vi.mock("@/lib/pjp/pjpNotify", () => ({ notifyWeekSubmitted }));

const runToolDirect = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({
    kind: "preview",
    action_id: "act-1",
    preview: { title: "Cancel stop — Rk Agency", lines: [{ label: "Reason", value: "Dukaan band" }], resets_idle_clock: false, warning: null, needs_second_confirm: false, crm_url: "https://crm/asm/pjp" },
}));
vi.mock("@/lib/assistant/turn", () => ({ runToolDirect }));
vi.mock("@/lib/assistant/config", async (orig) => ({
    ...(await orig<typeof import("@/lib/assistant/config")>()),
    writesEnabledFor: () => true,
    crmBaseUrl: () => "https://crm",
}));

const { handlePjpTap, openPjp } = await import("../pjpTaps");
const { LOCK_MESSAGE } = await import("@/lib/pjp/pjpRules");
import type { AssistantUser } from "@/lib/assistant/types";

const ASM: AssistantUser = { id: "asm-1", name: "Rahul", role: "asm" };
// Thu 24 Sep 2026, 17:30 IST → today 2026-09-24.
const NOW = new Date("2026-09-24T12:00:00Z");
const TODAY = "2026-09-24";
const TOMORROW = "2026-09-25";
const STOP_ID = "22222222-2222-4222-8222-222222222222";
const stop = (over: Record<string, unknown> = {}) => ({
    id: STOP_ID, plan_id: "p-1", planned_date: TODAY, account_id: "acc-1", dealer_lead_id: null, dealer_name: "Rk Agency",
    purpose: "battery_sale", remark: null, sequence: 1, plan_status: "planned", visit_id: null, visit_capture_id: null,
    outcome_json: null, skip_reason: null, moved_to_stop_id: null, from_stop_id: null, source: "crm", created_by: "asm-1",
    edited_by: null, edited_at: null, completed_at: null, created_at: "2026-09-21T04:00:00Z", owner_user_id: "asm-1", ...over,
});
const week = (stops: ReturnType<typeof stop>[] = []) => ({
    week_start: "2026-09-21", week_end: "2026-09-26", today: TODAY, plan: stops.length ? { id: "p-1", status: "active" } : null,
    days: ["2026-09-21", "2026-09-22", "2026-09-23", TODAY, TOMORROW, "2026-09-26"].map((date) => ({
        date, lock: date < TODAY ? "past" : date === TODAY ? "today" : "open", off: null, stops: stops.filter((s) => s.planned_date === date),
    })),
    summary: { planned: stops.length, verified: 0, partial: 0, rescheduled: 0, not_visited: 0, off_plan: 0, pending: stops.length, adherence_pct: null },
});

beforeEach(() => {
    vi.clearAllMocks();
    hasPjp.mockResolvedValue(true);
    loadOwnStop.mockResolvedValue(null);
    lastChange.mockResolvedValue(null);
    listWeek.mockResolvedValue(week());
});

describe("E-403 taps — visit report and week submit", () => {
    it("vr on a verified stop asks for the voice note / words and leaves the note the agent needs; a planned stop → check in first", async () => {
        loadOwnStop.mockResolvedValue(stop({ plan_status: "verified" }));
        const r = await handlePjpTap(ASM, `vr:${STOP_ID}`, "m1", NOW);
        expect(r?.payload.kind).toBe("text");
        expect(r?.payload.body).toContain("voice note");
        expect(r?.note?.human).toContain(`visit report awaited for PJP stop ${STOP_ID}`);
        expect(r?.note?.ai).toContain(`record_pjp_visit_report stop_id=${STOP_ID}`);
        loadOwnStop.mockResolvedValue(stop());
        expect((await handlePjpTap(ASM, `vr:${STOP_ID}`, "m1", NOW))?.payload.body).toContain("pehle check-in");
        expect((await handlePjpTap(ASM, "vr:nope", "m1", NOW))?.payload.body).toContain("ab plan mein nahi");
    });
    it("submit:<date> sends that week for review, tells the manager, and reports the counts; E-403 missing → the off line", async () => {
        const r = await handlePjpTap(ASM, `submit:${TODAY}`, "m1", NOW);
        expect(submitWeek).toHaveBeenCalledWith("asm-1", "2026-09-21", { id: "asm-1", source: "whatsapp" }, NOW);
        expect(notifyWeekSubmitted).toHaveBeenCalledWith(expect.objectContaining({ id: "p-1" }), { stops: 3, days: 2 }, { id: "asm-1", name: "Rahul" });
        expect(r?.payload.body).toContain("review ke liye bhej diya");
        expect(r?.payload.body).toContain("3 stops");
        hasPjpReview.mockResolvedValueOnce(false);
        expect((await handlePjpTap(ASM, `submit:${TODAY}`, "m1", NOW))?.payload.body).toContain("on nahi hai");
        expect(submitWeek).toHaveBeenCalledTimes(1);
    });
    it("submitWeek's refusal becomes the reply, not a crash", async () => {
        submitWeek.mockRejectedValueOnce(new Error("Pehle kam se kam ek stop add karo."));
        expect((await handlePjpTap(ASM, `submit:${TODAY}`, "m1", NOW))?.payload.body).toBe("Pehle kam se kam ek stop add karo.");
    });
    it("the typed 'PJP submit' goes through openPjp to the same submit; plain 'PJP' still shows the week", async () => {
        const r = await openPjp(ASM, "m1", NOW, "PJP submit");
        expect(submitWeek).toHaveBeenCalledTimes(1);
        expect(r.payload.body).toContain("review ke liye bhej diya");
        const w = await openPjp(ASM, "m1", NOW, "PJP");
        expect(submitWeek).toHaveBeenCalledTimes(1);
        expect(w.payload.kind).not.toBe("text");
    });
});

describe("handlePjpTap", () => {
    it("not a PJP token → null; a non-ASM → a fixed line; migration missing → the off line", async () => {
        expect(await handlePjpTap(ASM, "bogus:1", "r", NOW)).toBeNull();
        const isr = await handlePjpTap({ ...ASM, role: "inside_sales_rep" }, "week", "r", NOW);
        expect(isr?.payload.body).toContain("sirf ASM");
        hasPjp.mockResolvedValue(false);
        expect((await handlePjpTap(ASM, "week", "r", NOW))?.payload.body).toContain("PJP abhi");
    });

    it("stop:<id> on today → Check-in + Cancel only, with the last change; someone else's stop → gone", async () => {
        loadOwnStop.mockResolvedValue(stop());
        lastChange.mockResolvedValue({ id: "a", action: "pjp_stop_add", performed_by: "asm-1", performed_by_name: "Rahul", source: "crm", old_data: null, new_data: {}, created_at: "2026-09-23T13:35:00Z" });
        const r = await handlePjpTap(ASM, `stop:${STOP_ID}`, "r", NOW);
        expect(r?.payload.kind).toBe("buttons");
        if (r?.payload.kind !== "buttons") return;
        expect(r.payload.buttons.map((b) => b.id)).toEqual([`ast:pjp:ci:${STOP_ID}`, `ast:pjp:drop:${STOP_ID}`]);
        expect(r.payload.body).toContain(LOCK_MESSAGE);
        expect(r.payload.body).toContain("Last changed: Rahul · CRM · 2026-09-23 13:35");
        expect(r.note?.human).toContain(STOP_ID);
        expect(loadOwnStop).toHaveBeenCalledWith(STOP_ID, "asm-1");

        loadOwnStop.mockResolvedValue(null);
        expect((await handlePjpTap(ASM, `stop:${STOP_ID}`, "r", NOW))?.payload.body).toContain("ab plan mein nahi");
    });

    it("stop:<id> on an open day → Cancel / Move / Purpose; mv: lists the other open days; pp: lists the purposes", async () => {
        loadOwnStop.mockResolvedValue(stop({ planned_date: TOMORROW }));
        listWeek.mockResolvedValue(week([stop({ planned_date: TOMORROW })]));
        const card = await handlePjpTap(ASM, `stop:${STOP_ID}`, "r", NOW);
        expect(card?.payload.kind === "buttons" && card.payload.buttons.map((b) => b.id.split(":")[2])).toEqual(["drop", "mv", "pp"]);
        const mv = await handlePjpTap(ASM, `mv:${STOP_ID}`, "r", NOW);
        expect(mv?.payload.kind === "list" && mv.payload.rows.map((x) => x.id)).toEqual([`ast:pjp:mvd:${STOP_ID}:2026-09-26`]);
        const pp = await handlePjpTap(ASM, `pp:${STOP_ID}`, "r", NOW);
        expect(pp?.payload.kind === "list" && pp.payload.rows.length).toBe(8);
        expect(pp?.payload.kind === "list" && pp.payload.rows[0].id).toBe(`ast:pjp:ppv:${STOP_ID}:onboarding`);
    });

    it("the lock: mv / pp on today's stop and off on today answer the lock line, no tool call; add on today asks the dealer (5 Dec)", async () => {
        loadOwnStop.mockResolvedValue(stop());
        for (const token of [`mv:${STOP_ID}`, `pp:${STOP_ID}`, `off:${TODAY}`]) {
            const r = await handlePjpTap(ASM, token, "r", NOW);
            expect(r?.payload, token).toEqual({ kind: "text", body: LOCK_MESSAGE });
        }
        const add = await handlePjpTap(ASM, `add:${TODAY}`, "r", NOW);
        expect(add?.payload.kind === "text" && add.payload.body).toContain("kaunsa dealer");
        const past = await handlePjpTap(ASM, "add:2026-09-23", "r", NOW);
        expect(past?.payload).toEqual({ kind: "text", body: "Yeh din beet gaya – add nahi ho sakta." });
        expect(runToolDirect).not.toHaveBeenCalled();
    });

    it("drop:<id> → the reason list; dr:<id>:<reason> → drop_pjp_stop's card; 'other' asks for the words first", async () => {
        loadOwnStop.mockResolvedValue(stop());
        const list = await handlePjpTap(ASM, `drop:${STOP_ID}`, "r", NOW);
        expect(list?.payload.kind === "list" && list.payload.rows.map((x) => x.id.split(":")[4])).toEqual([
            "dukaan_band", "time_nahi_mila", "dealer_unavailable", "kal_jaunga", "visit_kiya_tha", "other",
        ]);
        const card = await handlePjpTap(ASM, `dr:${STOP_ID}:dukaan_band`, "row-9", NOW);
        expect(runToolDirect).toHaveBeenCalledWith(ASM, "drop_pjp_stop", { stop_id: STOP_ID, reason: "dukaan_band" }, { messageId: "row-9" });
        expect(card?.payload.kind).toBe("buttons");
        expect(card?.payload.kind === "buttons" && card.payload.buttons.map((b) => b.id)).toEqual(["ast:c:act-1", "ast:e:act-1", "ast:x:act-1"]);
        expect(card?.note?.human).toContain("drop pjp stop");

        runToolDirect.mockClear();
        const other = await handlePjpTap(ASM, `eod:${STOP_ID}:other`, "r", NOW);
        expect(other?.payload.body).toContain("kya hua");
        expect(other?.note?.ai).toContain("reason=other");
        expect(runToolDirect).not.toHaveBeenCalled();
    });

    it("ok:<date> confirms tomorrow (audit only); ci:<id> fetches the check-in link and remembers the stop", async () => {
        const ok = await handlePjpTap(ASM, `ok:${TOMORROW}`, "r", NOW);
        expect(confirmTomorrow).toHaveBeenCalledWith("asm-1", TOMORROW, { id: "asm-1", source: "whatsapp" });
        expect(ok?.payload.body).toContain("confirm");

        loadOwnStop.mockResolvedValue(stop());
        runToolDirect.mockResolvedValueOnce({ kind: "link", title: "Check-in — Rk Agency", url: "https://crm/visits/capture?account=acc-1&next=/asm/pjp", note: "GPS + photo", stop_id: STOP_ID });
        const ci = await handlePjpTap(ASM, `ci:${STOP_ID}`, "r", NOW);
        expect(runToolDirect).toHaveBeenCalledWith(ASM, "pjp_checkin_link", { stop_id: STOP_ID }, { messageId: "r" });
        expect(ci?.payload.body).toContain("https://crm/visits/capture");
        expect(ci?.note?.human).toContain(`[check-in stop ${STOP_ID}`);
        expect(ci?.note?.human).toContain(`stop_id=${STOP_ID}`);
    });

    it("suggest → get_pjp_suggestions for this week on Mon/Tue, next week later; write / leave leave a note for the agent", async () => {
        runToolDirect.mockResolvedValueOnce({ kind: "pjp_suggestions", week_start: "2026-09-28", label: "28 Sep – 3 Oct", total: 0, rows: [], crm_url: "https://crm/asm/pjp" });
        const s = await handlePjpTap(ASM, "suggest", "r", NOW); // Thursday → next week
        expect(runToolDirect).toHaveBeenCalledWith(ASM, "get_pjp_suggestions", { week: "next" }, { messageId: "r" });
        expect(s?.payload.body).toContain("koi suggestion nahi");
        const w = await handlePjpTap(ASM, "write", "r", NOW);
        expect(w?.payload.body).toContain("Mon – ");
        expect(w?.note?.ai).toContain("save_pjp_week");
        const l = await handlePjpTap(ASM, "leave", "r", NOW);
        expect(l?.note?.ai).toContain("set_pjp_day_off");
    });

    it("openPjp: the week card (the three ways in when there is no plan) with a memory note", async () => {
        const r = await openPjp(ASM, "r", NOW);
        expect(r.payload.kind).toBe("buttons");
        expect(r.payload.kind === "buttons" && r.payload.buttons.map((b) => b.id)).toEqual(["ast:pjp:suggest", "ast:pjp:write", "ast:pjp:leave"]);
        expect(r.note?.human).toContain("typed PJP");
        listWeek.mockResolvedValue(week([stop({ planned_date: TOMORROW })]));
        const withPlan = await openPjp(ASM, "r", NOW);
        expect(withPlan.payload.kind).toBe("list");
        expect(withPlan.payload.body).toContain("Active");
    });
});
