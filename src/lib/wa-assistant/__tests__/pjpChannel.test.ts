// E-401 — the PJP channel pieces: template quick-reply taps parse as taps,
// the router answers PJP taps and the typed "PJP" without the model,
// sendTemplate speaks Meta's template shape, a push picks interactive /
// template / skip, and the cards respect WhatsApp's limits.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

const { parseWebhook } = await import("../parse");
const { routeMessage, isPjpEntry } = await import("../router");
const { WaAssistClient, WaLimitError } = await import("../client");
const { parsePjpTemplates } = await import("../env");
const { pushTo, templatePayload, tally } = await import("@/lib/pjp/pjpPush");
const { renderPjpDay, renderPjpStopCard, renderPjpWeek, todayCard, tomorrowCard, weekPromptCard, eodCard, templateParam, renderMoveDays } = await import("../renderPjp");
const { parsePjpToken } = await import("../pjpTaps");
const { LOCK_MESSAGE, PAST_MESSAGE } = await import("@/lib/pjp/pjpRules");
import type { RouterDeps } from "../router";
import type { InboundMessage } from "../parse";
import type { SenderResolution } from "../identity";
import type { PjpDaySummary, PjpStopSummary } from "@/lib/assistant/types";

const PHONE = "+919876543210";
const payload = (value: Record<string, unknown>) =>
    JSON.stringify({
        object: "whatsapp_business_account",
        entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "123456789012345" }, ...value } }] }],
    });

describe("parse: a template quick-reply tap", () => {
    it("type 'button' becomes an interactive reply whose replyId is the payload", () => {
        const r = parseWebhook(payload({
            messages: [
                { id: "a", from: "919876543210", type: "button", button: { payload: "ast:pjp:ok:2026-12-09", text: "Theek hai 👍" } },
                { id: "b", from: "919876543210", type: "text", text: { body: "ast:pjp:ok:2026-12-09" } },
            ],
        }));
        if (!r.ok) throw new Error(r.error);
        expect(r.events.map((e) => e.kind === "message" && [e.type, e.replyId, e.text])).toEqual([
            ["interactive", "ast:pjp:ok:2026-12-09", "Theek hai 👍"],
            ["text", null, "ast:pjp:ok:2026-12-09"],
        ]);
    });
});

// ── router ──────────────────────────────────────────────────────────────────

function msg(over: Partial<InboundMessage>): InboundMessage {
    return { kind: "message", phoneNumberId: "123", providerMessageId: "wamid.in", waPhone: PHONE, type: "text", text: "hello", replyId: null, raw: {}, ...over };
}
const RAHUL: SenderResolution = { kind: "ok", bindingId: "b1", user: { id: "u-rahul", name: "Rahul Sharma", role: "asm" } };

function fakeDeps(withPjp = true) {
    const replies: { text: string; kind: string }[] = [];
    const handled: { rowId: string; handling: string }[] = [];
    const deps: RouterDeps = {
        verifyLink: vi.fn(async () => ({ kind: "invalid" as const })),
        resolveSender: vi.fn(async () => RAHUL),
        markHandled: vi.fn(async (rowId, handling) => {
            handled.push({ rowId, handling });
        }),
        replyText: vi.fn(async (_to, text) => {
            replies.push({ text, kind: "text" });
        }),
        sendPayload: vi.fn(async (_to, p) => {
            replies.push({ text: p.body, kind: p.kind });
        }),
        openLead: vi.fn(async () => ({ kind: "text" as const, body: "lead card" })),
        pageList: vi.fn(async () => null),
        listProductType: vi.fn(async () => ({ kind: "text" as const, body: "x" })),
        noteTap: vi.fn(async () => {}),
        pickProduct: vi.fn(async () => null),
        proposeInvite: vi.fn(async () => ({ kind: "text" as const, body: "invite" })),
        editAction: vi.fn(async () => ({ kind: "text" as const, body: "edit" })),
        confirmAction: vi.fn(async () => ({ kind: "text" as const, body: "✅ Saved" })),
        cancelAction: vi.fn(async () => ({ kind: "text" as const, body: "Cancelled." })),
        isDisabled: vi.fn(() => false),
        isVoiceDisabled: vi.fn(() => false),
        transcribeVoice: vi.fn(async () => ({ kind: "ok" as const, text: "x" })),
        isMediaDisabled: vi.fn(() => false),
        storeMedia: vi.fn(async () => ({ kind: "stored" as const, ref: "m7k2q9" })),
        hasNewerMedia: vi.fn(async () => false),
        sleep: vi.fn(async () => {}),
        hasPendingAction: vi.fn(async () => false),
        runTextTurn: vi.fn(async () => ({ kind: "ok" as const, payload: { kind: "text" as const, body: "agent reply" }, modelCalls: 1, toolCalls: 0 })),
        log: vi.fn(),
        ...(withPjp
            ? {
                  pjpTap: vi.fn(async (_u, token: string) =>
                      token.startsWith("ok:") ? { payload: { kind: "text" as const, body: "👍 confirm" }, note: { human: "[confirmed]", ai: "Confirmed." } } : null,
                  ),
                  pjpOpen: vi.fn(async () => ({ payload: { kind: "list" as const, body: "week", button: "Din kholo", rows: [{ id: "ast:pjp:dm:2026-12-07", title: "Mon 7 Dec" }] }, note: { human: "[typed PJP]", ai: "week" } })),
              }
            : {}),
    };
    return { deps, replies, handled };
}

describe("router: PJP taps and the typed entry", () => {
    let f: ReturnType<typeof fakeDeps>;
    beforeEach(() => {
        f = fakeDeps();
    });

    it("ast:pjp:ok:<date> → pjpTap, handled tap_pjp, the card sent, the note remembered — no model", async () => {
        await routeMessage(msg({ type: "interactive", replyId: "ast:pjp:ok:2026-12-09", text: "Theek hai 👍" }), "r1", f.deps);
        expect(f.deps.pjpTap).toHaveBeenCalledWith(RAHUL.kind === "ok" && RAHUL.user, "ok:2026-12-09", "r1");
        expect(f.handled).toEqual([{ rowId: "r1", handling: "tap_pjp" }]);
        expect(f.replies).toEqual([{ text: "👍 confirm", kind: "text" }]);
        expect(f.deps.noteTap).toHaveBeenCalledWith(expect.anything(), { human: "[confirmed]", ai: "Confirmed." });
        expect(f.deps.runTextTurn).not.toHaveBeenCalled();
        expect(f.deps.confirmAction).not.toHaveBeenCalled();
    });

    it("a PJP token the handler does not know → tap_ignored, nothing sent", async () => {
        await routeMessage(msg({ type: "interactive", replyId: "ast:pjp:bogus:1" }), "r2", f.deps);
        expect(f.handled).toEqual([{ rowId: "r2", handling: "tap_ignored" }]);
        expect(f.replies).toEqual([]);
    });

    it("a host without pjpTap ignores PJP taps (no crash)", async () => {
        const g = fakeDeps(false);
        await routeMessage(msg({ type: "interactive", replyId: "ast:pjp:ok:2026-12-09" }), "r3", g.deps);
        expect(g.handled[0].handling).toBe("tap_ignored");
        await routeMessage(msg({ text: "PJP" }), "r4", g.deps);
        expect(g.deps.runTextTurn).toHaveBeenCalled();
    });

    it("'PJP' / 'mera plan' on their own → pjpOpen (pjp_text), no model; a day-wise plan goes to the agent", async () => {
        for (const text of ["PJP", "pjp", " Mera plan ", "aaj ka plan?", "week plan!"]) {
            expect(isPjpEntry(text), text).toBe(true);
        }
        for (const text of ["Mon – Rk Agency, Infinity", "PJP mein Rk add karo", "plan for tomorrow", ""]) {
            expect(isPjpEntry(text), text).toBe(false);
        }
        await routeMessage(msg({ text: "PJP" }), "r5", f.deps);
        // E-403: the typed text rides along so "PJP submit" can be told apart from "PJP".
        expect(f.deps.pjpOpen).toHaveBeenCalledWith(RAHUL.kind === "ok" && RAHUL.user, "r5", expect.any(String));
        expect(f.handled).toEqual([{ rowId: "r5", handling: "pjp_text" }]);
        expect(f.replies).toEqual([{ text: "week", kind: "list" }]);
        expect(f.deps.noteTap).toHaveBeenCalledWith(expect.anything(), { human: "[typed PJP]", ai: "week" });
        expect(f.deps.runTextTurn).not.toHaveBeenCalled();

        await routeMessage(msg({ text: "Mon – Rk Agency, Infinity; Tue – Avadh" }), "r6", f.deps);
        expect(f.deps.runTextTurn).toHaveBeenCalledTimes(1);
        expect(f.handled.at(-1)!.handling).toBe("text_agent");
    });

    it("Confirm / Cancel on a PJP preview stay the ordinary ast:c: / ast:x: path", async () => {
        await routeMessage(msg({ type: "interactive", replyId: "ast:c:act-1" }), "r7", f.deps);
        expect(f.deps.confirmAction).toHaveBeenCalled();
        expect(f.deps.pjpTap).not.toHaveBeenCalled();
    });
});

// ── client.sendTemplate ─────────────────────────────────────────────────────

function fakeFetch(responses: { status: number; json?: unknown }[]) {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    let i = 0;
    const fn = vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, body: JSON.parse(String(init.body)) });
        const r = responses[Math.min(i++, responses.length - 1)];
        return { ok: r.status < 300, status: r.status, json: async () => r.json } as Response;
    });
    return { fn, calls };
}
const clientEnv = { WA_ASSIST_PHONE_NUMBER_ID: "123456789012345", WA_ASSIST_ACCESS_TOKEN: "EAAG-test-token-abcdefghij", WA_ASSIST_GRAPH_VERSION: "v21.0" };
const noSleep = { sleep: async () => {}, random: () => 0.5 };

describe("WaAssistClient.sendTemplate", () => {
    it("body parameters in order, quick-reply payloads per index, newlines stripped from parameters", async () => {
        const { fn, calls } = fakeFetch([{ status: 200, json: { messages: [{ id: "wamid.T" }] } }]);
        const c = new WaAssistClient(clientEnv, { fetchImpl: fn as unknown as typeof fetch, ...noSleep });
        const r = await c.sendTemplate(PHONE, {
            name: "pjp_tomorrow",
            language: "en",
            bodyParams: ["Tue 9 Dec", "Rk Agency,\nInfinity   Motors", "2"],
            buttons: [{ index: 0, payload: "ast:pjp:ok:2026-12-09" }, { index: 1, payload: "ast:pjp:add:2026-12-09" }],
        });
        expect(r).toEqual({ ok: true, wamid: "wamid.T" });
        expect(calls[0].body).toEqual({
            messaging_product: "whatsapp",
            to: "919876543210",
            type: "template",
            template: {
                name: "pjp_tomorrow",
                language: { code: "en" },
                components: [
                    { type: "body", parameters: [{ type: "text", text: "Tue 9 Dec" }, { type: "text", text: "Rk Agency, Infinity Motors" }, { type: "text", text: "2" }] },
                    { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: "ast:pjp:ok:2026-12-09" }] },
                    { type: "button", sub_type: "quick_reply", index: "1", parameters: [{ type: "payload", payload: "ast:pjp:add:2026-12-09" }] },
                ],
            },
        });
    });

    it("more than 3 buttons, a bad template name or a long payload throw before any call", async () => {
        const { fn } = fakeFetch([{ status: 200, json: { messages: [{ id: "w" }] } }]);
        const c = new WaAssistClient(clientEnv, { fetchImpl: fn as unknown as typeof fetch, ...noSleep });
        const buttons = [0, 1, 2, 3].map((i) => ({ index: i, payload: `ast:pjp:ci:${i}` }));
        await expect(c.sendTemplate(PHONE, { name: "pjp_today", language: "en", bodyParams: [], buttons })).rejects.toThrow(WaLimitError);
        await expect(c.sendTemplate(PHONE, { name: "PJP Today", language: "en", bodyParams: [] })).rejects.toThrow(WaLimitError);
        await expect(c.sendTemplate(PHONE, { name: "pjp_today", language: "en", bodyParams: [], buttons: [{ index: 0, payload: "x".repeat(257) }] })).rejects.toThrow(WaLimitError);
        expect(fn).not.toHaveBeenCalled();
    });
});

// ── env + push ──────────────────────────────────────────────────────────────

describe("WA_ASSIST_PJP_TEMPLATES + pushTo", () => {
    it("parses kind=name[:lang]; unknown kinds and junk are ignored; language defaults to en", () => {
        expect(parsePjpTemplates("week_prompt=pjp_week_prompt:en, today=pjp_today ,eod=pjp_eod:en_US,foo=bar,nonsense")).toEqual({
            week_prompt: { name: "pjp_week_prompt", language: "en" },
            today: { name: "pjp_today", language: "en" },
            eod: { name: "pjp_eod", language: "en_US" },
        });
        expect(parsePjpTemplates(undefined)).toEqual({});
    });

    const stop: PjpStopSummary = {
        stop_id: "22222222-2222-4222-8222-222222222222", date: "2026-12-09", dealer_name: "Rk Agency", purpose: "battery_sale", purpose_label: "Battery sale",
        status: "planned", status_label: "Planned", remark: null, skip_reason: null, account_id: "acc-1", lead_id: null,
    };
    const card = tomorrowCard("2026-12-09", [stop]);
    const target = { user_id: "u-1", name: "Rahul Sharma", wa_phone: PHONE };

    it("inside the 24-hour window the interactive card goes as is", async () => {
        const send = vi.fn(async () => ({ ok: true }));
        const out = await pushTo(target, "tomorrow", card, { within24h: async () => true, send, templates: {} });
        expect(out).toBe("sent");
        expect(send).toHaveBeenCalledWith(PHONE, card.payload, "u-1");
        expect(card.payload.kind).toBe("buttons");
    });

    it("outside the window: the template with the same button payloads, or skipped when none is configured", async () => {
        const send = vi.fn(async () => ({ ok: true }));
        expect(await pushTo(target, "tomorrow", card, { within24h: async () => false, send, templates: {} })).toBe("skipped_no_template");
        expect(send).not.toHaveBeenCalled();
        const t = { name: "pjp_tomorrow", language: "en" };
        expect(await pushTo(target, "tomorrow", card, { within24h: async () => false, send, templates: { tomorrow: t } })).toBe("sent_template");
        const sent = send.mock.calls[0] as unknown as [string, ReturnType<typeof templatePayload>, string];
        expect(sent[1]).toMatchObject({
            kind: "template",
            name: "pjp_tomorrow",
            bodyParams: ["Wed 9 Dec", "Rk Agency", "1"],
            buttons: [{ index: 0, payload: "ast:pjp:ok:2026-12-09" }, { index: 1, payload: "ast:pjp:add:2026-12-09" }, { index: 2, payload: "ast:pjp:dm:2026-12-09" }],
        });
        expect(await pushTo({ ...target, wa_phone: null }, "tomorrow", card, { within24h: async () => true, send, templates: {} })).toBe("skipped_no_phone");
        expect(await pushTo(target, "tomorrow", card, { within24h: async () => true, send: async () => ({ ok: false, error: "x" }), templates: {} })).toBe("failed");
        expect(tally(["sent", "sent_template", "failed", "sent"])).toEqual({ sent: 2, sent_template: 1, failed: 1, skipped_no_template: 0, skipped_no_phone: 0 });
    });
});

// ── cards ───────────────────────────────────────────────────────────────────

const mk = (i: number, over: Partial<PjpStopSummary> = {}): PjpStopSummary => ({
    stop_id: `${i}2222222-2222-4222-8222-222222222222`.slice(0, 36), date: "2026-12-09", dealer_name: `Dealer number ${i} with a very long shop name`, purpose: "battery_sale",
    purpose_label: "Battery sale", status: "planned", status_label: "Planned", remark: null, skip_reason: null, account_id: `a-${i}`, lead_id: null, ...over,
});
const day = (lock: PjpDaySummary["lock"], stops: PjpStopSummary[], off: string | null = null): PjpDaySummary => ({ date: "2026-12-09", label: "Tue 9 Dec", lock, off, stops });

describe("renderPjp — within WhatsApp's limits", () => {
    it("a day with 14 stops is a list of at most 10 rows with titles ≤ 24 and descriptions ≤ 72", () => {
        const p = renderPjpDay(day("open", Array.from({ length: 14 }, (_, i) => mk(i))));
        expect(p.kind).toBe("list");
        if (p.kind !== "list") return;
        expect(p.rows.length).toBe(10);
        for (const r of p.rows) {
            expect([...r.title].length).toBeLessThanOrEqual(24);
            expect([...(r.description ?? "")].length).toBeLessThanOrEqual(72);
            expect(r.id).toMatch(/^ast:pjp:stop:/);
        }
        expect(p.body.length).toBeLessThanOrEqual(1024);
        expect(p.followUp?.kind).toBe("buttons");
    });

    it("today's day card says check-in / cancel and still offers + Add stop (5 Dec); a past day the past line", () => {
        const today = renderPjpDay(day("today", [mk(1)]));
        expect(today.body).toContain("check-in ya cancel");
        expect(today.body).toContain("naya stop add");
        expect(today.kind === "list" && today.followUp?.kind === "buttons" && today.followUp.buttons.map((b) => b.id)).toEqual(["ast:pjp:add:2026-12-09", "ast:pjp:week"]);
        const todayEmpty = renderPjpDay(day("today", []));
        expect(todayEmpty.kind === "buttons" && todayEmpty.buttons.map((b) => b.id)).toEqual(["ast:pjp:add:2026-12-09", "ast:pjp:week"]);
        const past = renderPjpDay(day("past", [mk(1, { status: "verified", status_label: "Verified" })]));
        expect(past.body).toContain(PAST_MESSAGE);
        const empty = renderPjpDay(day("open", []));
        expect(empty.kind).toBe("buttons");
        expect(empty.kind === "buttons" && empty.buttons.map((b) => b.id)).toEqual(["ast:pjp:add:2026-12-09", "ast:pjp:off:2026-12-09", "ast:pjp:week"]);
    });

    it("the stop card: today → Check-in + Cancel only; an open day → Cancel / Move / Purpose; titles ≤ 20", () => {
        const today = renderPjpStopCard(mk(1), "today", { by: "Rahul", source: "whatsapp", at: "2026-12-08 19:05" });
        expect(today.kind).toBe("buttons");
        if (today.kind !== "buttons") return;
        expect(today.buttons.map((b) => b.id.split(":")[2])).toEqual(["ci", "drop"]);
        expect(today.body).toContain(LOCK_MESSAGE);
        expect(today.body).toContain("Last changed: Rahul · WhatsApp");
        const open = renderPjpStopCard(mk(1), "open", null);
        expect(open.kind === "buttons" && open.buttons.map((b) => b.id.split(":")[2])).toEqual(["drop", "mv", "pp"]);
        for (const b of [...today.buttons, ...(open.kind === "buttons" ? open.buttons : [])]) expect([...b.title].length).toBeLessThanOrEqual(20);
        const done = renderPjpStopCard(mk(1, { status: "verified", status_label: "Verified" }), "today", null);
        // E-403: a visited stop offers the visit report (voice note) first, the short outcome second.
        expect(done.kind === "buttons" && done.buttons.map((b) => b.id.split(":")[2])).toEqual(["vr", "out", "dm"]);
        if (done.kind === "buttons") for (const b of done.buttons) expect([...b.title].length).toBeLessThanOrEqual(20);
        expect(renderPjpStopCard(mk(1, { status: "not_visited", status_label: "Not visited" }), "past", null).kind).toBe("text");
    });

    it("move offers only open, non-Off days other than the stop's own", () => {
        const days: PjpDaySummary[] = [
            { ...day("past", []), date: "2026-12-07", label: "Mon 7 Dec" },
            { ...day("today", []), date: "2026-12-08", label: "Tue 8 Dec" },
            { ...day("open", []), date: "2026-12-09", label: "Wed 9 Dec" },
            { ...day("open", [], "leave"), date: "2026-12-10", label: "Thu 10 Dec" },
            { ...day("open", []), date: "2026-12-11", label: "Fri 11 Dec" },
        ];
        const p = renderMoveDays(mk(1), days);
        expect(p.kind === "list" && p.rows.map((r) => r.id)).toEqual([`ast:pjp:mvd:${mk(1).stop_id}:2026-12-11`]);
    });

    it("the week card: no plan → the three ways in; a plan → a list of the days", () => {
        const base = { kind: "pjp_week" as const, week_start: "2026-12-07", week_end: "2026-12-12", label: "7–12 Dec", today: "2026-12-08", focus_day: null, crm_url: "https://crm/asm/pjp",
            summary: { planned: 0, verified: 0, partial: 0, rescheduled: 0, not_visited: 0, off_plan: 0, pending: 0, adherence_pct: null },
            days: [day("open", [])] };
        const none = renderPjpWeek({ ...base, plan_status: null });
        expect(none.kind === "buttons" && none.buttons.map((b) => b.id)).toEqual(["ast:pjp:suggest", "ast:pjp:write", "ast:pjp:leave"]);
        const active = renderPjpWeek({ ...base, plan_status: "active", days: [day("open", [mk(1)])] });
        expect(active.kind === "list" && active.rows[0].id).toBe("ast:pjp:dm:2026-12-09");
    });

    it("push cards: ≤ 3 buttons, today with 4 stops falls back to a list, template params have no newlines", () => {
        const w = weekPromptCard("Rahul", "7–12 Dec", { pending: 2, due: 3 });
        expect(w.payload.kind === "buttons" && w.payload.buttons.length).toBe(3);
        expect(w.template).toEqual({ bodyParams: ["7–12 Dec", "2", "3"], buttons: ["ast:pjp:suggest", "ast:pjp:write", "ast:pjp:leave"] });
        const three = todayCard("2026-12-09", [mk(1), mk(2), mk(3)]);
        expect(three.payload.kind === "buttons" && three.payload.buttons.map((b) => b.id.split(":")[2])).toEqual(["ci", "ci", "ci"]);
        const four = todayCard("2026-12-09", [mk(1), mk(2), mk(3), mk(4)]);
        expect(four.payload.kind).toBe("list");
        expect(four.template.buttons.length).toBe(3);
        const e = eodCard(mk(1));
        expect(e.payload.kind === "buttons" && e.payload.buttons.map((b) => b.id.split(":").slice(2, 3)[0])).toEqual(["eod", "eod", "eod"]);
        expect(e.template.buttons[0]).toMatch(/:dukaan_band$/);
        expect(templateParam("a\nb\t c    d")).toBe("a b c d");
        const empty = tomorrowCard("2026-12-09", []);
        expect(empty.payload.kind === "buttons" && empty.payload.buttons.map((b) => b.id)).toEqual(["ast:pjp:add:2026-12-09", "ast:pjp:off:2026-12-09", "ast:pjp:week"]);
    });

    it("the tap grammar: verb[:id[:arg]] — unknown verbs are not ours", () => {
        expect(parsePjpToken("ok:2026-12-09")).toEqual({ verb: "ok", id: "2026-12-09", arg: null });
        expect(parsePjpToken("dr:abc:other")).toEqual({ verb: "dr", id: "abc", arg: "other" });
        expect(parsePjpToken("week")).toEqual({ verb: "week", id: null, arg: null });
        expect(parsePjpToken("bogus:1")).toBeNull();
    });
});
