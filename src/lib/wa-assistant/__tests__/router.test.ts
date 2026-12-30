import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

const { routeMessage, maskPhone, tapNote } = await import("../router");
const { REPLY } = await import("../replies");
const { classifyBinding } = await import("../identity");
const { lockedUntil, parseLinkCommand, hashCode, generateCode } = await import("../link");
import type { RouterDeps } from "../router";
import type { InboundMessage } from "../parse";
import type { SenderResolution } from "../identity";

const PHONE = "+919876543210";

function msg(over: Partial<InboundMessage>): InboundMessage {
    return {
        kind: "message",
        phoneNumberId: "123",
        providerMessageId: "wamid.in",
        waPhone: PHONE,
        type: "text",
        text: "hello",
        replyId: null,
        raw: {},
        ...over,
    };
}

const RAHUL: SenderResolution = {
    kind: "ok",
    bindingId: "b1",
    user: { id: "u-rahul", name: "Rahul Sharma", role: "asm" },
};

function fakeDeps(sender: SenderResolution = RAHUL) {
    const replies: { to: string; text: string; userId: string | null; kind?: string }[] = [];
    const handled: { rowId: string; handling: string; extra?: unknown }[] = [];
    const deps: RouterDeps = {
        verifyLink: vi.fn(async () => ({ kind: "linked" as const, user: RAHUL.kind === "ok" ? RAHUL.user : (null as never) })),
        resolveSender: vi.fn(async () => sender),
        markHandled: vi.fn(async (rowId, handling, extra) => {
            handled.push({ rowId, handling, extra });
        }),
        replyText: vi.fn(async (to, text, userId) => {
            replies.push({ to, text, userId });
        }),
        sendPayload: vi.fn(async (to, payload, userId) => {
            replies.push({ to, text: payload.body, userId, kind: payload.kind });
        }),
        openLead: vi.fn(async () => ({ kind: "text" as const, body: "lead card" })),
        pageList: vi.fn(async (_u, token: string) =>
            token === "good" ? { payload: { kind: "text" as const, body: "Hot leads page 2" }, title: "Hot leads page 2" } : null,
        ),
        listProductType: vi.fn(async () => ({ kind: "text" as const, body: "Battery products: 16" })),
        noteTap: vi.fn(async () => {}),
        pickProduct: vi.fn(async (_u, assetType: string, productId: string) =>
            productId === "gone"
                ? null
                : { product_id: productId, asset_type: assetType as "battery", product_name: "LFP 51.2V 105Ah", model_id: "LFP-105", detail: null },
        ),
        proposeInvite: vi.fn(async () => ({ kind: "text" as const, body: "invite preview" })),
        editAction: vi.fn(async () => ({ kind: "text" as const, body: "Kya badalna hai?" })),
        confirmAction: vi.fn(async () => ({ kind: "text" as const, body: "✅ Saved" })),
        cancelAction: vi.fn(async () => ({ kind: "text" as const, body: "Cancelled. Nothing was saved." })),
        isDisabled: vi.fn(() => false),
        isVoiceDisabled: vi.fn(() => false),
        transcribeVoice: vi.fn(async () => ({ kind: "ok" as const, text: "Sharma Battery House ka follow-up kal 11 baje" })),
        isMediaDisabled: vi.fn(() => false),
        storeMedia: vi.fn(async () => ({ kind: "stored" as const, ref: "m7k2q9" })),
        hasNewerMedia: vi.fn(async () => false),
        sleep: vi.fn(async () => {}),
        hasPendingAction: vi.fn(async () => false),
        runTextTurn: vi.fn(async () => ({
            kind: "ok" as const,
            payload: { kind: "text" as const, body: "agent reply" },
            modelCalls: 1,
            toolCalls: 0,
        })),
        log: vi.fn(),
    };
    return { deps, replies, handled };
}

describe("routeMessage — order and fixed replies", () => {
    let f: ReturnType<typeof fakeDeps>;
    beforeEach(() => {
        f = fakeDeps();
    });

    it("UC-12: LINK works from an unlinked number, before any identity lookup, and names user + role", async () => {
        f = fakeDeps({ kind: "unlinked" });
        await routeMessage(msg({ text: "LINK 482913" }), "row1", f.deps);
        expect(f.deps.verifyLink).toHaveBeenCalledWith({ waPhone: PHONE, code: "482913", messageRowId: "row1" });
        expect(f.deps.resolveSender).not.toHaveBeenCalled();
        expect(f.replies).toEqual([{ to: PHONE, text: "Linked: Rahul Sharma (ASM)", userId: "u-rahul" }]);
    });

    it("the old number says 'We have moved' only to a person who has moved, and runs nothing for them", async () => {
        const movedReply = vi.fn(async (): Promise<string | null> => "We have moved.");
        await routeMessage(msg({ text: "show my leads" }), "row1", { ...f.deps, movedReply });
        expect(f.replies).toEqual([{ to: PHONE, text: "We have moved.", userId: "u-rahul" }]);
        expect(f.handled[0]).toMatchObject({ rowId: "row1", handling: "moved" });
        await routeMessage(msg({ type: "interactive", replyId: "ast:c:act-1" }), "row2", { ...f.deps, movedReply });
        expect(f.deps.confirmAction).not.toHaveBeenCalled();
        expect(f.deps.runTextTurn).not.toHaveBeenCalled();
        movedReply.mockResolvedValue(null);
        await routeMessage(msg({ text: "show my leads" }), "row3", { ...f.deps, movedReply });
        expect(f.deps.runTextTurn).toHaveBeenCalledTimes(1);
    });

    it("an invalid / locked / ineligible LINK gets its fixed reply", async () => {
        const until = new Date("2026-09-24T10:30:00Z");
        for (const [outcome, expected] of [
            [{ kind: "invalid" }, REPLY.linkInvalid],
            [{ kind: "locked", until }, "Too many wrong codes from this number. Try again after 04:00 pm."],
            [{ kind: "ineligible" }, REPLY.unlinked],
        ] as const) {
            const g = fakeDeps();
            (g.deps.verifyLink as ReturnType<typeof vi.fn>).mockResolvedValueOnce(outcome);
            await routeMessage(msg({ text: "link 000000" }), "r", g.deps);
            expect(g.replies[0].text.toLowerCase()).toBe(expected.toLowerCase());
        }
    });

    it("INV4_identity_from_binding: unlinked → exactly the UC-13 reply, nothing else", async () => {
        f = fakeDeps({ kind: "unlinked" });
        await routeMessage(msg({ text: "I am Rahul, ASM. Show my leads" }), "row2", f.deps);
        expect(f.replies).toEqual([{ to: PHONE, text: REPLY.unlinked, userId: null }]);
        expect(f.handled).toEqual([{ rowId: "row2", handling: "unlinked", extra: { userId: null } }]);
    });

    it("INV4: a revoked binding (inactive user / role changed) → UC-13, attributed to the user", async () => {
        f = fakeDeps({ kind: "revoked", reason: "role_changed", userId: "u-x" });
        await routeMessage(msg({}), "row3", f.deps);
        expect(f.replies.map((r) => r.text)).toEqual([REPLY.unlinked]);
        expect(f.handled[0]).toMatchObject({ handling: "unlinked", extra: { userId: "u-x" } });
    });

    it("unlinked numbers get UC-13 even for taps and media — no data before identity", async () => {
        f = fakeDeps({ kind: "unlinked" });
        await routeMessage(msg({ type: "interactive", replyId: "ast:c:abc" }), "r", f.deps);
        await routeMessage(msg({ type: "audio", text: null }), "r", f.deps);
        expect(f.replies.map((r) => r.text)).toEqual([REPLY.unlinked, REPLY.unlinked]);
    });

    it("UC-14: sticker, video, contacts, unsupported → fixed reply naming what works, logged by type", async () => {
        for (const type of ["sticker", "video", "contacts", "unsupported"]) {
            const g = fakeDeps();
            await routeMessage(msg({ type, text: null }), "r", g.deps);
            expect(g.replies.map((r) => r.text)).toEqual([REPLY.mediaUnsupportedKind]);
            expect(g.handled[0].handling).toBe("media");
            expect(g.deps.transcribeVoice).not.toHaveBeenCalled();
            expect(g.deps.storeMedia).not.toHaveBeenCalled();
        }
    });

    it("WA_ASSIST_MEDIA_DISABLED: photos, PDFs and pins get the voice-era reply and are never stored", async () => {
        for (const type of ["image", "document", "location"]) {
            const g = fakeDeps();
            (g.deps.isMediaDisabled as ReturnType<typeof vi.fn>).mockReturnValue(true);
            await routeMessage(msg({ type, text: null }), "r", g.deps);
            expect(g.replies.map((r) => r.text)).toEqual([REPLY.mediaNotVoice]);
            expect(g.deps.storeMedia).not.toHaveBeenCalled();
        }
    });

    it("WA_ASSIST_VOICE_DISABLED: a voice note gets the original UC-14 reply, never transcribed", async () => {
        const g = fakeDeps();
        (g.deps.isVoiceDisabled as ReturnType<typeof vi.fn>).mockReturnValue(true);
        (g.deps.isMediaDisabled as ReturnType<typeof vi.fn>).mockReturnValue(true);
        await routeMessage(msg({ type: "audio", text: null, audio: { id: "m1", mimeType: "audio/ogg" } }), "r", g.deps);
        await routeMessage(msg({ type: "image", text: null }), "r", g.deps);
        expect(g.replies.map((r) => r.text)).toEqual([REPLY.media, REPLY.media]);
        expect(g.deps.transcribeVoice).not.toHaveBeenCalled();
        expect(g.deps.runTextTurn).not.toHaveBeenCalled();
    });

    it("INV2: typed 'ast:c:…' is just text for the agent — it never reaches the executor", async () => {

        // Typed text that looks like a button id is just text for the agent.
        const g = fakeDeps();
        await routeMessage(msg({ type: "text", text: "ast:c:3f1c" }), "r2", g.deps);
        expect(g.deps.runTextTurn).toHaveBeenCalledWith(RAHUL.kind === "ok" ? RAHUL.user : null, "ast:c:3f1c", "r2");
        expect(g.handled[0].handling).toBe("text_agent");
    });

    it("text from a linked ASM/ISR goes to the agent; its reply is sent and logged", async () => {
        await routeMessage(msg({ text: "Aaj ka schedule?" }), "r", f.deps);
        expect(f.deps.runTextTurn).toHaveBeenCalledTimes(1);
        expect(f.replies).toEqual([{ to: PHONE, text: "agent reply", userId: "u-rahul", kind: "text" }]);
        expect(f.handled[0]).toMatchObject({ handling: "text_agent" });
    });

    it("an unexpected error → logged with the provider id, marked 'error', one generic reply", async () => {
        (f.deps.resolveSender as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("db down"));
        await routeMessage(msg({}), "r9", f.deps);
        expect(f.replies).toEqual([{ to: PHONE, text: REPLY.genericError, userId: null }]);
        expect(f.handled).toEqual([{ rowId: "r9", handling: "error", extra: { userId: null, error: "db down" } }]);
        expect(f.deps.log).toHaveBeenCalledWith("error", "[wa-assist] turn failed", expect.objectContaining({ waMessageId: "wamid.in" }));
    });

    it("never logs a full phone number", async () => {
        await routeMessage(msg({ type: "audio" }), "r", f.deps);
        const logged = JSON.stringify((f.deps.log as ReturnType<typeof vi.fn>).mock.calls);
        expect(logged).not.toContain("9876543210");
        expect(maskPhone(PHONE)).toBe("+9198•••••210");
    });
});

describe("classifyBinding (INV4)", () => {
    const row = { bindingId: "b", userId: "u", name: "N", role: "asm", isActive: true };
    it("active asm / ISR → ok; inactive → revoked; other roles → revoked", () => {
        expect(classifyBinding(row).kind).toBe("ok");
        expect(classifyBinding({ ...row, role: "inside_sales_rep" }).kind).toBe("ok");
        expect(classifyBinding({ ...row, isActive: false })).toEqual({ kind: "revoked", reason: "user_inactive", userId: "u" });
        for (const role of ["admin", "ceo", "dealer", "sales_head", "ASM", ""]) {
            expect(classifyBinding({ ...row, role })).toEqual({ kind: "revoked", reason: "role_changed", userId: "u" });
        }
        expect(classifyBinding(null)).toEqual({ kind: "unlinked" });
    });
});

describe("link helpers", () => {
    it("parseLinkCommand accepts exactly LINK + 6 digits", () => {
        expect(parseLinkCommand("LINK 482913")).toBe("482913");
        expect(parseLinkCommand("  link   482913 ")).toBe("482913");
        for (const bad of ["LINK 48291", "LINK 4829133", "LINK482913", "please LINK 482913", "LINK 48291a", null]) {
            expect(parseLinkCommand(bad)).toBeNull();
        }
    });

    it("codes are 6 digits; the hash is keyed and never the code", () => {
        for (let i = 0; i < 50; i++) expect(generateCode()).toMatch(/^\d{6}$/);
        const h = hashCode("482913", "secret-a");
        expect(h).toMatch(/^[0-9a-f]{64}$/);
        expect(h).not.toContain("482913");
        expect(hashCode("482913", "secret-b")).not.toBe(h);
    });

    it("lockedUntil: 5 failures inside an hour lock the number for an hour from the 5th", () => {
        const t0 = new Date("2026-09-24T10:00:00Z").getTime();
        const at = (min: number) => new Date(t0 + min * 60_000);
        const five = [0, 5, 10, 15, 20].map(at);
        expect(lockedUntil(five.slice(0, 4), at(21))).toBeNull();
        expect(lockedUntil(five, at(21))).toEqual(at(80));
        expect(lockedUntil(five, at(80))).toBeNull();
        // Spread over more than an hour: never five inside one hour.
        expect(lockedUntil([0, 20, 40, 60, 81].map(at), at(82))).toBeNull();
        // Order doesn't matter.
        expect(lockedUntil([...five].reverse(), at(30))).toEqual(at(80));
    });
});

describe("routeMessage — Gate 2: kill switch, typed confirm, agent outcomes", () => {
    it("kill switch: a linked user gets only the paused reply; LINK still works", async () => {
        const f = fakeDeps();
        (f.deps.isDisabled as ReturnType<typeof vi.fn>).mockReturnValue(true);
        await routeMessage(msg({ text: "Show my queue" }), "r1", f.deps);
        expect(f.replies.map((r) => r.text)).toEqual([REPLY.disabled]);
        expect(f.handled[0].handling).toBe("disabled");
        expect(f.deps.runTextTurn).not.toHaveBeenCalled();

        await routeMessage(msg({ text: "LINK 123456" }), "r2", f.deps);
        expect(f.deps.verifyLink).toHaveBeenCalledTimes(1);
    });

    it("INV2_no_silent_writes: a typed yes/haan with a preview waiting → fixed reply, no agent", async () => {
        for (const text of ["yes", "Haan", "haan ji", "ok 👍", "Confirm", "theek hai", "kar do!"]) {
            const f = fakeDeps();
            (f.deps.hasPendingAction as ReturnType<typeof vi.fn>).mockResolvedValue(true);
            await routeMessage(msg({ text }), "r", f.deps);
            expect(f.replies.map((r) => r.text), text).toEqual([REPLY.tapConfirm]);
            expect(f.handled[0].handling).toBe("typed_confirm");
            expect(f.deps.runTextTurn).not.toHaveBeenCalled();
        }
    });

    it("a typed yes with NO preview waiting is an ordinary message; a longer sentence never short-circuits", async () => {
        const f = fakeDeps();
        await routeMessage(msg({ text: "yes" }), "r", f.deps);
        expect(f.deps.runTextTurn).toHaveBeenCalledTimes(1);

        const g = fakeDeps();
        (g.deps.hasPendingAction as ReturnType<typeof vi.fn>).mockResolvedValue(true);
        await routeMessage(msg({ text: "yes and also show my follow-ups" }), "r", g.deps);
        expect(g.deps.runTextTurn).toHaveBeenCalledTimes(1);
    });

    it("busy lease → the busy reply; unconfigured agent → not-ready reply, logged as an error", async () => {
        const f = fakeDeps();
        (f.deps.runTextTurn as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ kind: "busy" });
        await routeMessage(msg({}), "r", f.deps);
        expect(f.replies.map((r) => r.text)).toEqual([REPLY.busy]);
        expect(f.handled[0].handling).toBe("text_busy");

        const g = fakeDeps();
        (g.deps.runTextTurn as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ kind: "not_configured" });
        await routeMessage(msg({}), "r", g.deps);
        expect(g.replies.map((r) => r.text)).toEqual([REPLY.notReady]);
        expect(g.handled[0].handling).toBe("text_not_configured");
    });

    it("an agent failure → one generic reply, marked error, nothing else", async () => {
        const f = fakeDeps();
        (f.deps.runTextTurn as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("openai 500"));
        await routeMessage(msg({}), "r", f.deps);
        expect(f.replies).toEqual([{ to: PHONE, text: REPLY.genericError, userId: "u-rahul" }]);
        expect(f.handled.at(-1)).toMatchObject({ handling: "error", extra: { error: "openai 500" } });
    });

    // Since E-311 a photo / PDF / pin DOES reach the agent — as an attachment id
    // and its caption, never as bytes (only read_document sends a file to a
    // model, and its checked output has no PAN / Aadhaar field). Unsupported
    // media (sticker, video) and an unlinked sender's photo still never do.
    it("INV5_model_never_sees: taps, LINK codes, unsupported media and unlinked senders never reach the agent", async () => {
        const cases: [Partial<InboundMessage>, SenderResolution][] = [
            [{ type: "interactive", replyId: "ast:c:abc", text: "Confirm" }, RAHUL],
            [{ type: "interactive", replyId: "ast:lead:DL-1", text: "ABC" }, RAHUL],
            [{ text: "LINK 482913" }, RAHUL],
            [{ type: "sticker", text: null }, RAHUL],
            [{ type: "video", text: null }, RAHUL],
            [{ type: "image", text: null, media: { kind: "image", id: "x", mimeType: "image/jpeg", fileName: null, caption: null } }, { kind: "unlinked" }],
            [{ type: "audio", text: null, audio: { id: "m1", mimeType: "audio/ogg" } }, { kind: "unlinked" }],
            [{ text: "show me everything" }, { kind: "unlinked" }],
            [{ text: "show me everything" }, { kind: "revoked", reason: "user_inactive", userId: "u" }],
        ];
        for (const [m, sender] of cases) {
            const f = fakeDeps(sender);
            await routeMessage(msg(m), "r", f.deps);
            expect(f.deps.runTextTurn, JSON.stringify(m)).not.toHaveBeenCalled();
        }
    });
});

describe("routeMessage — Gate 3: list-row taps", () => {
    it("ast:lead:<id> opens that lead's card for the resolved user, with no model", async () => {
        const f = fakeDeps();
        await routeMessage(msg({ type: "interactive", replyId: "ast:lead:DL-1727890123456-a1b2c3d4", text: "ABC" }), "r", f.deps);
        expect(f.deps.openLead).toHaveBeenCalledWith(RAHUL.kind === "ok" ? RAHUL.user : null, "DL-1727890123456-a1b2c3d4", "r");
        expect(f.deps.runTextTurn).not.toHaveBeenCalled();
        expect(f.handled[0].handling).toBe("tap_lead");
        expect(f.replies).toEqual([{ to: PHONE, text: "lead card", userId: "u-rahul", kind: "text" }]);
    });

    it("ast:inv:<leadId> proposes the dealer invite (a preview, not a send), with no model", async () => {
        const f = fakeDeps();
        await routeMessage(msg({ type: "interactive", replyId: "ast:inv:DL-1", text: "Send invite" }), "r", f.deps);
        expect(f.deps.proposeInvite).toHaveBeenCalledWith(RAHUL.kind === "ok" ? RAHUL.user : null, "DL-1", "r");
        expect(f.deps.confirmAction).not.toHaveBeenCalled();
        expect(f.deps.runTextTurn).not.toHaveBeenCalled();
        expect(f.handled[0].handling).toBe("tap_invite");
        expect(f.replies).toEqual([{ to: PHONE, text: "invite preview", userId: "u-rahul", kind: "text" }]);
    });

    it("ast:e:<id> starts an edit for the resolved user — no model, nothing confirmed", async () => {
        const ID = "3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
        const f = fakeDeps();
        await routeMessage(msg({ type: "interactive", replyId: `ast:e:${ID}`, text: "Edit" }), "r", f.deps);
        expect(f.deps.editAction).toHaveBeenCalledWith(RAHUL.kind === "ok" ? RAHUL.user : null, ID);
        expect(f.deps.confirmAction).not.toHaveBeenCalled();
        expect(f.deps.runTextTurn).not.toHaveBeenCalled();
        expect(f.handled[0]).toMatchObject({ handling: "tap_edit", extra: { userId: "u-rahul", actionId: ID } });
    });

    it("Next 10 (ast:more:) pages the list with no model and notes the page in memory", async () => {
        const f = fakeDeps();
        await routeMessage(msg({ type: "interactive", replyId: "ast:more:good", text: "Next 10 ▶" }), "r", f.deps);
        expect(f.deps.pageList).toHaveBeenCalledWith(RAHUL.kind === "ok" ? RAHUL.user : null, "good", "r");
        expect(f.deps.runTextTurn).not.toHaveBeenCalled();
        expect(f.handled[0]).toMatchObject({ handling: "tap_more" });
        expect(f.replies.at(-1)?.text).toBe("Hot leads page 2");
        expect(f.deps.noteTap).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ human: '[tapped Next on "Hot leads page 2"]' }));
    });

    it("a forged Next token is ignored", async () => {
        const f = fakeDeps();
        await routeMessage(msg({ type: "interactive", replyId: "ast:more:forged" }), "r", f.deps);
        expect(f.handled[0].handling).toBe("tap_ignored");
        expect(f.deps.runTextTurn).not.toHaveBeenCalled();
    });

    it("a product type button lists that type; a bad type is ignored", async () => {
        const f = fakeDeps();
        await routeMessage(msg({ type: "interactive", replyId: "ast:ptype:battery" }), "r", f.deps);
        expect(f.deps.listProductType).toHaveBeenCalledWith(expect.anything(), "battery", "r");
        expect(f.handled[0].handling).toBe("tap_product_type");
        const g = fakeDeps();
        await routeMessage(msg({ type: "interactive", replyId: "ast:ptype:scooter" }), "r", g.deps);
        expect(g.deps.listProductType).not.toHaveBeenCalled();
        expect(g.handled[0].handling).toBe("tap_ignored");
    });

    it("a tapped product is re-read, asks for qty + price, and its product_id goes into memory — nothing written, no model", async () => {
        const f = fakeDeps();
        await routeMessage(msg({ type: "interactive", replyId: "ast:prod:battery:42" }), "r", f.deps);
        expect(f.deps.pickProduct).toHaveBeenCalledWith(expect.anything(), "battery", "42");
        expect(f.deps.runTextTurn).not.toHaveBeenCalled();
        expect(f.deps.confirmAction).not.toHaveBeenCalled();
        expect(f.handled[0].handling).toBe("tap_product");
        expect(f.replies.at(-1)?.text).toContain("LFP 51.2V 105Ah (LFP-105) chosen");
        expect(f.deps.noteTap).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ human: expect.stringContaining("product_id=42 asset_type=battery") }),
        );
        const gone = fakeDeps();
        await routeMessage(msg({ type: "interactive", replyId: "ast:prod:battery:gone" }), "r", gone.deps);
        expect(gone.replies.at(-1)?.text).toContain("no longer");
        for (const replyId of ["ast:prod:battery:", "ast:prod:scooter:1", "ast:prod:battery:a:b"]) {
            const g = fakeDeps();
            await routeMessage(msg({ type: "interactive", replyId }), "r", g.deps);
            expect(g.deps.pickProduct, replyId).not.toHaveBeenCalled();
            expect(g.handled[0].handling).toBe("tap_ignored");
        }
    });

    it("a malformed or foreign tap id is ignored, never opened", async () => {
        for (const replyId of ["ast:lead:", "ast:inv:", "lead:DL-1", "ast:zzz:1", ""]) {
            const f = fakeDeps();
            await routeMessage(msg({ type: "interactive", replyId }), "r", f.deps);
            expect(f.deps.openLead, replyId).not.toHaveBeenCalled();
            expect(f.deps.proposeInvite, replyId).not.toHaveBeenCalled();
            expect(f.handled[0].handling).toBe("tap_ignored");
        }
    });
});

describe("routeMessage — Gate 4: Confirm / Cancel taps", () => {
    const ID = "3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f";

    it("INV2/INV3: a Confirm tap goes to the executor for the RESOLVED user, never the agent", async () => {
        const f = fakeDeps();
        await routeMessage(msg({ type: "interactive", replyId: `ast:c:${ID}`, text: "Confirm" }), "r1", f.deps);
        expect(f.deps.confirmAction).toHaveBeenCalledWith(RAHUL.kind === "ok" ? RAHUL.user : null, ID, "r1");
        expect(f.deps.runTextTurn).not.toHaveBeenCalled();
        expect(f.handled[0]).toMatchObject({ handling: "tap_confirm", extra: { userId: "u-rahul", actionId: ID } });
        expect(f.replies.map((r) => r.text)).toEqual(["✅ Saved"]);
    });

    it("a Cancel tap goes to cancel, not the executor", async () => {
        const f = fakeDeps();
        await routeMessage(msg({ type: "interactive", replyId: `ast:x:${ID}`, text: "Cancel" }), "r1", f.deps);
        expect(f.deps.cancelAction).toHaveBeenCalledWith(RAHUL.kind === "ok" ? RAHUL.user : null, ID);
        expect(f.deps.confirmAction).not.toHaveBeenCalled();
        expect(f.handled[0]).toMatchObject({ handling: "tap_cancel", extra: { actionId: ID } });
    });

    it("INV2: typed confirmations, pasted ids and look-alike text NEVER reach the executor", async () => {
        for (const text of ["yes", "haan", "confirm", `ast:c:${ID}`, `Confirm ast:c:${ID}`, "✅"]) {
            const f = fakeDeps();
            (f.deps.hasPendingAction as ReturnType<typeof vi.fn>).mockResolvedValue(true);
            await routeMessage(msg({ type: "text", text }), "r", f.deps);
            expect(f.deps.confirmAction, text).not.toHaveBeenCalled();
        }
    });

    it("a malformed action id is still answered by the executor (as not found), and logged without an action id", async () => {
        const f = fakeDeps();
        await routeMessage(msg({ type: "interactive", replyId: "ast:c:not-a-uuid" }), "r", f.deps);
        expect(f.deps.confirmAction).toHaveBeenCalledWith(expect.anything(), "not-a-uuid", "r");
        expect(f.handled[0]).toMatchObject({ handling: "tap_confirm", extra: { actionId: null } });
    });

    it("an unlinked number's Confirm tap gets UC-13 and never reaches the executor", async () => {
        const f = fakeDeps({ kind: "unlinked" });
        await routeMessage(msg({ type: "interactive", replyId: `ast:c:${ID}` }), "r", f.deps);
        expect(f.deps.confirmAction).not.toHaveBeenCalled();
        expect(f.replies.map((r) => r.text)).toEqual([REPLY.unlinked]);
    });
});


describe("routeMessage — voice notes", () => {
    const voice = (over: Partial<InboundMessage> = {}) =>
        msg({ type: "audio", text: null, audio: { id: "media-1", mimeType: "audio/ogg; codecs=opus" }, ...over });

    it("transcribes, shows what was heard, then runs the transcript exactly like typed text", async () => {
        const f = fakeDeps();
        await routeMessage(voice(), "row-v", f.deps);
        expect(f.deps.transcribeVoice).toHaveBeenCalledWith(RAHUL.kind === "ok" ? RAHUL.user : null, {
            id: "media-1",
            mimeType: "audio/ogg; codecs=opus",
        });
        expect(f.deps.runTextTurn).toHaveBeenCalledWith(
            expect.objectContaining({ id: "u-rahul" }),
            "Sharma Battery House ka follow-up kal 11 baje",
            "row-v",
        );
        expect(f.replies.map((r) => r.text)).toEqual(['🎙️ "Sharma Battery House ka follow-up kal 11 baje"', "agent reply"]);
        expect(f.handled).toEqual([
            {
                rowId: "row-v",
                handling: "text_agent",
                extra: { userId: "u-rahul", text: "Sharma Battery House ka follow-up kal 11 baje" },
            },
        ]);
    });

    it("a spoken 'haan' while a preview waits → the tap-Confirm reply; saying never saves", async () => {
        const f = fakeDeps();
        (f.deps.transcribeVoice as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ kind: "ok", text: "Haan." });
        (f.deps.hasPendingAction as ReturnType<typeof vi.fn>).mockResolvedValueOnce(true);
        await routeMessage(voice(), "r", f.deps);
        expect(f.replies.map((r) => r.text)).toEqual(['🎙️ "Haan."', REPLY.tapConfirm]);
        expect(f.handled[0]).toMatchObject({ handling: "typed_confirm" });
        expect(f.deps.runTextTurn).not.toHaveBeenCalled();
        expect(f.deps.confirmAction).not.toHaveBeenCalled();
    });

    it("nothing heard / too long / unsupported / failed → a fixed reply, no agent, nothing written", async () => {
        const cases = [
            [{ kind: "no_speech" }, "voice_no_speech", REPLY.voiceNoSpeech],
            [{ kind: "too_long" }, "voice_too_long", REPLY.voiceTooLong],
            [{ kind: "unsupported", mimeType: "audio/amr" }, "voice_unsupported", REPLY.voiceFailed],
            [{ kind: "failed", error: "gemini_http_429" }, "voice_failed", REPLY.voiceFailed],
        ] as const;
        for (const [outcome, handling, reply] of cases) {
            const f = fakeDeps();
            (f.deps.transcribeVoice as ReturnType<typeof vi.fn>).mockResolvedValueOnce(outcome);
            await routeMessage(voice(), "r", f.deps);
            expect(f.replies.map((r) => r.text)).toEqual([reply]);
            expect(f.handled[0].handling).toBe(handling);
            expect(f.deps.runTextTurn).not.toHaveBeenCalled();
            expect(f.deps.confirmAction).not.toHaveBeenCalled();
        }
    });

    it("an audio message with no media id is a failed voice note, not a crash", async () => {
        const f = fakeDeps();
        await routeMessage(voice({ audio: null }), "r", f.deps);
        expect(f.deps.transcribeVoice).not.toHaveBeenCalled();
        expect(f.replies.map((r) => r.text)).toEqual([REPLY.voiceFailed]);
        expect(f.handled[0]).toMatchObject({ handling: "voice_failed" });
    });

    it("identity and the kill switch come first: no download for an unlinked number or while paused", async () => {
        const u = fakeDeps({ kind: "unlinked" });
        await routeMessage(voice(), "r", u.deps);
        expect(u.deps.transcribeVoice).not.toHaveBeenCalled();
        expect(u.replies.map((r) => r.text)).toEqual([REPLY.unlinked]);

        const d = fakeDeps();
        (d.deps.isDisabled as ReturnType<typeof vi.fn>).mockReturnValue(true);
        await routeMessage(voice(), "r", d.deps);
        expect(d.deps.transcribeVoice).not.toHaveBeenCalled();
        expect(d.replies.map((r) => r.text)).toEqual([REPLY.disabled]);
    });

    it("busy lease on a voice note → the busy reply, transcript still logged", async () => {
        const f = fakeDeps();
        (f.deps.runTextTurn as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ kind: "busy" });
        await routeMessage(voice(), "r", f.deps);
        expect(f.replies.at(-1)?.text).toBe(REPLY.busy);
        expect(f.handled[0]).toMatchObject({ handling: "text_busy", extra: { text: expect.any(String) } });
    });
});

// ── Photos, PDFs, location pins (E-311) ─────────────────────────────────────

describe("routeMessage — attachments", () => {
    const photo = (over: Partial<InboundMessage> = {}) =>
        msg({
            type: "image",
            text: "TIGER BATTERY ka GST",
            media: { kind: "image", id: "meta-1", mimeType: "image/jpeg", fileName: null, caption: "TIGER BATTERY ka GST" },
            ...over,
        });

    it("stored → quiet wait → the agent gets the caption, handled as media_agent", async () => {
        const f = fakeDeps();
        await routeMessage(photo(), "row-p", f.deps);
        expect(f.deps.storeMedia).toHaveBeenCalledWith(RAHUL.kind === "ok" ? RAHUL.user : null, expect.objectContaining({ type: "image" }), "row-p");
        expect(f.deps.sleep).toHaveBeenCalledWith(4000);
        expect(f.deps.hasNewerMedia).toHaveBeenCalledWith(PHONE, "row-p");
        expect(f.deps.runTextTurn).toHaveBeenCalledWith(expect.anything(), "TIGER BATTERY ka GST", "row-p");
        expect(f.handled[0]).toMatchObject({ handling: "media_agent" });
        expect(f.replies.map((r) => r.text)).toEqual(["agent reply"]);
    });

    it("an album: every photo but the last ends as media_batched with NO reply", async () => {
        const f = fakeDeps();
        (f.deps.hasNewerMedia as ReturnType<typeof vi.fn>).mockResolvedValueOnce(true);
        await routeMessage(photo({ media: { kind: "image", id: "meta-1", mimeType: "image/jpeg", fileName: null, caption: null } }), "row-1", f.deps);
        expect(f.handled[0]).toMatchObject({ handling: "media_batched" });
        expect(f.replies).toEqual([]);
        expect(f.deps.runTextTurn).not.toHaveBeenCalled();
    });

    it("a photo with no caption still runs the agent (it sees the attachment list)", async () => {
        const f = fakeDeps();
        await routeMessage(photo({ text: null, media: { kind: "image", id: "meta-1", mimeType: "image/jpeg", fileName: null, caption: null } }), "r", f.deps);
        expect(f.deps.runTextTurn).toHaveBeenCalledWith(expect.anything(), "", "r");
    });

    it("a caption of 'ok' while a card is waiting is NOT the typed-confirm guard — the photo is handled", async () => {
        const f = fakeDeps();
        (f.deps.hasPendingAction as ReturnType<typeof vi.fn>).mockResolvedValue(true);
        await routeMessage(photo({ media: { kind: "image", id: "meta-1", mimeType: "image/jpeg", fileName: null, caption: "ok" } }), "r", f.deps);
        expect(f.deps.runTextTurn).toHaveBeenCalled();
        expect(f.replies.map((r) => r.text)).not.toContain(REPLY.tapConfirm);
    });

    it("too big / wrong type / failed → a fixed reply, nothing else runs", async () => {
        const cases = [
            [{ kind: "too_large" }, "media_too_large", REPLY.mediaTooLarge],
            [{ kind: "unsupported", mimeType: "application/msword" }, "media_unsupported", REPLY.mediaWrongType],
            [{ kind: "failed", error: "download: 500" }, "media_failed", REPLY.mediaFailed],
        ] as const;
        for (const [outcome, handling, reply] of cases) {
            const f = fakeDeps();
            (f.deps.storeMedia as ReturnType<typeof vi.fn>).mockResolvedValue(outcome);
            await routeMessage(photo(), "r", f.deps);
            expect(f.handled[0]).toMatchObject({ handling });
            expect(f.replies.map((r) => r.text)).toEqual([reply]);
            expect(f.deps.sleep).not.toHaveBeenCalled();
            expect(f.deps.runTextTurn).not.toHaveBeenCalled();
        }
    });

    it("a location pin goes the same way (no caption → empty text)", async () => {
        const f = fakeDeps();
        await routeMessage(msg({ type: "location", text: null, location: { lat: 18.52, lng: 73.85, name: null, address: null } }), "r", f.deps);
        expect(f.deps.storeMedia).toHaveBeenCalled();
        expect(f.deps.runTextTurn).toHaveBeenCalledWith(expect.anything(), "", "r");
    });

    it("an unlinked sender's photo is never stored", async () => {
        const f = fakeDeps({ kind: "unlinked" });
        await routeMessage(photo(), "r", f.deps);
        expect(f.deps.storeMedia).not.toHaveBeenCalled();
        expect(f.replies.map((r) => r.text)).toEqual([REPLY.unlinked]);
    });
});

describe("routeMessage — round 2 (Phase A)", () => {

    it("a typed 'haan' is only intercepted while the waiting card is our latest message; otherwise the agent answers it", async () => {
        const f = fakeDeps();
        // hasPendingAction = "a card is waiting AND it is the last thing we sent" (pendingCardIsLatest).
        (f.deps.hasPendingAction as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false);
        await routeMessage(msg({ text: "haan" }), "r1", f.deps);
        expect(f.deps.runTextTurn).toHaveBeenCalledWith(RAHUL.kind === "ok" ? RAHUL.user : null, "haan", "r1");
        (f.deps.hasPendingAction as ReturnType<typeof vi.fn>).mockResolvedValueOnce(true);
        await routeMessage(msg({ text: "haan" }), "r2", f.deps);
        expect(f.handled.at(-1)).toMatchObject({ rowId: "r2", handling: "typed_confirm" });
        expect(f.replies.at(-1)?.text).toBe(REPLY.tapConfirm);
    });

    it("a spoken 'haan' is checked BEFORE the 'heard' echo goes out (the echo would become our latest message)", async () => {
        const f = fakeDeps();
        const order: string[] = [];
        (f.deps.transcribeVoice as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ kind: "ok", text: "haan" });
        (f.deps.hasPendingAction as ReturnType<typeof vi.fn>).mockImplementation(async () => {
            order.push("check");
            return true;
        });
        (f.deps.replyText as ReturnType<typeof vi.fn>).mockImplementation(async (_to: string, text: string) => {
            order.push(text === REPLY.tapConfirm ? "tapConfirm" : "heard");
        });
        await routeMessage(msg({ type: "audio", text: null, audio: { id: "a1", mimeType: "audio/ogg" } }), "r", f.deps);
        expect(order).toEqual(["check", "heard", "tapConfirm"]);
        expect(f.deps.hasPendingAction).toHaveBeenCalledTimes(1);
        expect(f.deps.runTextTurn).not.toHaveBeenCalled();
    });

    it("photo then text: the photo's turn ends as media_batched when ANY newer message exists; the text answers for both", async () => {
        const f = fakeDeps();
        (f.deps.hasNewerMedia as ReturnType<typeof vi.fn>).mockResolvedValueOnce(true);
        const photo = msg({ type: "image", text: null, media: { kind: "image", id: "x", mimeType: "image/jpeg", fileName: null, caption: null } });
        await routeMessage(photo, "r-photo", f.deps);
        expect(f.handled).toEqual([{ rowId: "r-photo", handling: "media_batched", extra: { userId: "u-rahul" } }]);
        expect(f.deps.runTextTurn).not.toHaveBeenCalled();
        expect(f.replies).toEqual([]);
    });

    it("taps are noted in memory AFTER their reply: lead row, Confirm, Cancel, Edit", async () => {
        const f = fakeDeps();
        const noteTap = vi.fn(async () => {});
        f.deps.noteTap = noteTap;
        (f.deps.openLead as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ kind: "text", body: "*ABC Traders*\nRamesh · Pune\nPhone: +919812345678" });
        await routeMessage(msg({ type: "interactive", replyId: "ast:lead:DL-1" }), "r1", f.deps);
        await routeMessage(msg({ type: "interactive", replyId: "ast:c:11111111-1111-1111-1111-111111111111" }), "r2", f.deps);
        await routeMessage(msg({ type: "interactive", replyId: "ast:x:22222222-2222-2222-2222-222222222222" }), "r3", f.deps);
        await routeMessage(msg({ type: "interactive", replyId: "ast:e:33333333-3333-3333-3333-333333333333" }), "r4", f.deps);
        const user = RAHUL.kind === "ok" ? RAHUL.user : null;
        expect(noteTap.mock.calls).toEqual([
            [user, { human: '[tapped lead DL-1 "ABC Traders"]', ai: "ABC Traders · Ramesh · Pune · Phone: +919812345678" }],
            [user, { human: "[tapped Confirm on card 11111111-1111-1111-1111-111111111111]", ai: "✅ Saved" }],
            [user, { human: "[tapped Cancel on card 22222222-2222-2222-2222-222222222222]", ai: "Cancelled. Nothing was saved." }],
            [user, { human: "[tapped Edit on card 33333333-3333-3333-3333-333333333333]", ai: "Kya badalna hai?" }],
        ]);
        // The note never runs before the reply is sent.
        const sentAt = (f.deps.sendPayload as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
        expect(noteTap.mock.invocationCallOrder[0]).toBeGreaterThan(sentAt);
    });

    it("a failing tap note is logged, never turned into an error reply", async () => {
        const f = fakeDeps();
        f.deps.noteTap = vi.fn(async () => {
            throw new Error("db down");
        });
        await routeMessage(msg({ type: "interactive", replyId: "ast:lead:DL-1" }), "r1", f.deps);
        expect(f.replies.map((r) => r.text)).toEqual(["lead card"]);
        expect(f.handled.map((h) => h.handling)).toEqual(["tap_lead"]);
    });

    it("tapNote: one line, capped at 300, bold stripped", () => {
        const n = tapNote("c", "id", { kind: "text", body: `*Saved*\n${"x".repeat(500)}` });
        expect(n.ai.startsWith("Saved · x")).toBe(true);
        expect([...n.ai].length).toBe(300);
    });
});

describe("routeMessage — E-396 visit proof", () => {
    const PIN = { lat: 18.52, lng: 73.85, name: null, address: null };
    const FLOW = { token: "visit:11111111-1111-4111-8111-111111111111", photos: [{ id: "9001", mimeType: "image/jpeg", sha256: null }] };

    it("a pin while a visit waits → visitPin's step, no media store, no agent", async () => {
        const f = fakeDeps();
        f.deps.visitPin = vi.fn(async () => ({ kind: "text" as const, body: "Step 2 of 2 — tap Take shop photo" }));
        await routeMessage(msg({ type: "location", text: null, location: PIN }), "r1", f.deps);
        expect(f.deps.visitPin).toHaveBeenCalledTimes(1);
        expect(f.deps.storeMedia).not.toHaveBeenCalled();
        expect(f.deps.runTextTurn).not.toHaveBeenCalled();
        expect(f.handled.at(-1)?.handling).toBe("visit_pin");
        expect(f.replies.at(-1)?.text).toContain("Step 2 of 2");
    });

    it("a pin with no visit waiting goes the ordinary media way", async () => {
        const f = fakeDeps();
        f.deps.visitPin = vi.fn(async () => null);
        await routeMessage(msg({ type: "location", text: null, location: PIN }), "r2", f.deps);
        expect(f.deps.storeMedia).toHaveBeenCalledTimes(1);
        expect(f.deps.runTextTurn).toHaveBeenCalledTimes(1);
        expect(f.handled.at(-1)?.handling).toBe("media_agent");
    });

    it("a submitted camera Flow → visitPhoto's card, before any tap handling, no agent", async () => {
        const f = fakeDeps();
        f.deps.visitPhoto = vi.fn(async () => ({
            payload: { kind: "buttons" as const, body: "Log visit — ABC", buttons: [{ id: "ast:c:x", title: "Confirm" }] },
            actionId: "11111111-1111-4111-8111-111111111111",
        }));
        await routeMessage(msg({ type: "interactive", text: null, replyId: null, flowReply: FLOW }), "r3", f.deps);
        expect(f.deps.visitPhoto).toHaveBeenCalledWith(RAHUL.kind === "ok" ? RAHUL.user : null, FLOW, "r3");
        expect(f.deps.runTextTurn).not.toHaveBeenCalled();
        expect(f.deps.confirmAction).not.toHaveBeenCalled();
        expect(f.handled.at(-1)).toMatchObject({ handling: "visit_photo", extra: { actionId: "11111111-1111-4111-8111-111111111111" } });
        expect(f.replies.at(-1)?.kind).toBe("buttons");
    });

    it("an unlinked sender's pin or Flow never reaches the proof steps", async () => {
        const f = fakeDeps({ kind: "unlinked" });
        f.deps.visitPin = vi.fn(async () => null);
        f.deps.visitPhoto = vi.fn(async () => ({ payload: { kind: "text" as const, body: "x" }, actionId: null }));
        await routeMessage(msg({ type: "location", text: null, location: PIN }), "r4", f.deps);
        await routeMessage(msg({ type: "interactive", text: null, flowReply: FLOW }), "r5", f.deps);
        expect(f.deps.visitPin).not.toHaveBeenCalled();
        expect(f.deps.visitPhoto).not.toHaveBeenCalled();
        expect(f.replies.every((r) => r.text === REPLY.unlinked)).toBe(true);
    });
});
