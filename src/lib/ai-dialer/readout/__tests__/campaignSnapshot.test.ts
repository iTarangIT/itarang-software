import { describe, expect, it } from "vitest";

import {
    buildCampaignSnapshot,
    decideVerdict,
    factNumbers,
    onlyKnownFigures,
    parseInsights,
    retryStatus,
    snapshotFacts,
    snapshotHtml,
    snapshotLines,
    snapshotSubject,
    wantsSnapshot,
    windowStats,
    type SnapshotAttempt,
    type SnapshotCampaign,
    type WindowStats,
} from "../campaignSnapshot";

const NOW = new Date("2026-12-03T13:50:00.000Z"); // 19:20 IST
const H = 3_600_000;
const ago = (hours: number) => new Date(NOW.getTime() - hours * H).toISOString();

const campaign: SnapshotCampaign = {
    id: "c1",
    name: "Jaipur <dealers>",
    provider: "elevenlabs",
    status: "running",
    startedAt: "2026-12-01T04:00:00.000Z",
    completedAt: null,
    totalLeads: 100,
    maxRetries: 3,
};

function dials(hoursAgo: number, spec: Record<string, number>, extra: Partial<SnapshotAttempt> = {}): SnapshotAttempt[] {
    const out: SnapshotAttempt[] = [];
    for (const [status, n] of Object.entries(spec)) {
        for (let i = 0; i < n; i++) out.push({ status, at: ago(hoursAgo), rule: null, durationSecs: null, ...extra });
    }
    return out;
}

describe("windowStats", () => {
    it("files every dial in exactly one bucket and derives the rates", () => {
        const attempts = [
            ...dials(2, { completed: 2 }, { durationSecs: 60 }),
            ...dials(2, { completed: 1 }, { rule: "17", durationSecs: 30 }),
            ...dials(2, { hung_up: 1, voicemail: 1, busy: 2, rejected: 1, no_response: 3, failed: 1 }),
        ];
        const s = windowStats(attempts, [], NOW.getTime() - 24 * H, NOW.getTime());
        expect(s.attempted).toBe(12);
        expect(s.conversations + s.noTalk + s.machine + s.busy + s.noAnswer + s.failed).toBe(s.attempted);
        expect(s.connected).toBe(5);
        expect(s.busy).toBe(3);
        expect(s.pickupPct).toBe(42); // 5 / 12
        expect(s.responsePct).toBe(60); // 3 / 5
        expect(s.drops).toBe(2); // one hung up + one dropped conversation
        expect(s.dropPct).toBe(50); // 2 / (3 + 1)
        expect(s.avgConversationSecs).toBe(50);
    });

    it("respects the window edges and ignores unknown statuses", () => {
        const attempts = [...dials(1, { completed: 1 }), ...dials(30, { completed: 1 }), ...dials(1, { pending: 4 })];
        expect(windowStats(attempts, [], NOW.getTime() - 24 * H, NOW.getTime()).attempted).toBe(1);
        expect(windowStats(attempts, [], null, NOW.getTime()).attempted).toBe(2);
    });

    it("counts outcome leads once, by their latest outcome in the window", () => {
        const outcomes = [
            { leadId: "a", category: "not_interested", at: ago(5) },
            { leadId: "a", category: "interested", at: ago(3) },
            { leadId: "b", category: "callback_sales", at: ago(2) },
            { leadId: "c", category: "not_interested", at: ago(2) },
        ];
        const s = windowStats([], outcomes, null, NOW.getTime());
        expect(s.qualified).toBe(2);
        expect(s.interested).toBe(1);
        expect(s.notInterested).toBe(1);
        expect(s.pickupPct).toBeNull();
    });
});

describe("retryStatus", () => {
    it("splits leads into reached / booked / exhausted / not dialled", () => {
        const leads = [
            { status: "completed", attemptCount: 1, nextAttemptAt: null },
            { status: "busy", attemptCount: 1, nextAttemptAt: ago(-5) },
            { status: "no_response", attemptCount: 4, nextAttemptAt: null },
            { status: "pending", attemptCount: 0, nextAttemptAt: null },
        ];
        expect(retryStatus(leads, "running")).toEqual({ booked: 1, exhausted: 1, notDialled: 1, reached: 1 });
        // A finished campaign books nothing more.
        expect(retryStatus(leads, "completed").booked).toBe(0);
    });
});

function stats(over: Partial<WindowStats>): WindowStats {
    return {
        attempted: 100,
        connected: 40,
        conversations: 20,
        noTalk: 10,
        machine: 10,
        busy: 20,
        noAnswer: 30,
        failed: 10,
        drops: 5,
        pickupPct: 40,
        responsePct: 50,
        dropPct: 20,
        avgConversationSecs: 60,
        qualified: 3,
        interested: 2,
        notInterested: 5,
        ...over,
    };
}

describe("decideVerdict", () => {
    it("is improving when the key rates move the right way", () => {
        const v = decideVerdict(stats({ pickupPct: 48, dropPct: 12 }), stats({}), null, null);
        expect(v.verdict).toBe("improving");
        expect(v.reasons.join(" ")).toMatch(/Pickup rate up 8 pts/);
    });

    it("treats a higher drop rate as worse", () => {
        expect(decideVerdict(stats({ dropPct: 30 }), stats({}), null, null).verdict).toBe("declining");
    });

    it("is flat when nothing moves past its threshold", () => {
        expect(decideVerdict(stats({ pickupPct: 41 }), stats({}), null, null).verdict).toBe("flat");
    });

    it("refuses to call it on too few dials", () => {
        expect(decideVerdict(stats({ attempted: 5 }), stats({}), null, null).verdict).toBe("no_data");
    });
});

describe("wantsSnapshot", () => {
    const base = { status: "running", startedAt: ago(100), completedAt: null, lastDialAt: null };
    it("sends for a campaign that dialled today", () => expect(wantsSnapshot({ ...base, lastDialAt: ago(3) }, NOW)).toBe(true));
    it("skips a live campaign idle for a day", () => expect(wantsSnapshot({ ...base, lastDialAt: ago(30) }, NOW)).toBe(false));
    it("sends a last one for a campaign finished today", () =>
        expect(wantsSnapshot({ ...base, status: "completed", completedAt: ago(2), lastDialAt: ago(30) }, NOW)).toBe(true));
    it("sends for a live campaign started today", () => expect(wantsSnapshot({ ...base, startedAt: ago(1) }, NOW)).toBe(true));
});

describe("buildCampaignSnapshot", () => {
    const attempts = [...dials(3, { completed: 10, busy: 15, no_response: 10 }), ...dials(27, { completed: 5, busy: 20, no_response: 10 })];

    it("compares the last 24 h with the 24 h before and adds a total", () => {
        const s = buildCampaignSnapshot({ now: NOW, campaign, attempts, outcomes: [], leads: [], kpiLast: null, kpiPrev: null });
        expect(s.last.attempted).toBe(35);
        expect(s.prev.attempted).toBe(35);
        expect(s.total.attempted).toBe(70);
        expect(s.dayNumber).toBe(3);
        expect(s.final).toBe(false);
        expect(s.verdict).toBe("improving"); // pickup 29% vs 14%
    });

    it("marks the report final for a campaign that ended in the last 24 h", () => {
        const s = buildCampaignSnapshot({
            now: NOW,
            campaign: { ...campaign, status: "completed", completedAt: ago(4) },
            attempts,
            outcomes: [],
            leads: [],
            kpiLast: null,
            kpiPrev: null,
        });
        expect(s.final).toBe(true);
        expect(snapshotSubject(s)).toMatch(/\(final\)$/);
    });

    it("renders escaped HTML and a text fallback with every section", () => {
        const s = buildCampaignSnapshot({ now: NOW, campaign, attempts, outcomes: [], leads: [], kpiLast: null, kpiPrev: null });
        const meta = { version: "v9", changeTested: "a <b> test", campaignUrl: "https://crm.example/leads/campaigns/c1" };
        const insights = { headline: "Pickup doubled.", issues: ["Busy 15 of 35."], actions: ["Call the qualified leads back."] };
        const html = snapshotHtml(s, meta, insights);
        expect(html).toContain("Jaipur &lt;dealers&gt;");
        expect(html).toContain("a &lt;b&gt; test");
        expect(html).not.toContain("<dealers>");
        for (const part of ["Funnel", "Outcomes", "AI dialer KPIs", "Retry status", "Key issues", "Recommended actions"]) {
            expect(html).toContain(part);
        }
        const text = snapshotLines(s, meta, null).join("\n");
        expect(text).toContain("AI summary unavailable today.");
        expect(text).toContain("Pickup rate");
    });
});

describe("AI guardrails", () => {
    it("drops lines that quote a figure not in the facts", () => {
        const known = new Set(["30", "24", "35"]);
        expect(onlyKnownFigures(["Pickup fell from 30% to 24%.", "Pickup fell 6 pts.", "Revenue is 9000."], known)).toEqual([
            "Pickup fell from 30% to 24%.",
            "Pickup fell 6 pts.",
        ]);
    });

    it("parses the model's JSON and caps the lists", () => {
        const s = buildCampaignSnapshot({
            now: NOW,
            campaign,
            attempts: dials(3, { completed: 10, busy: 15 }),
            outcomes: [],
            leads: [],
            kpiLast: null,
            kpiPrev: null,
        });
        const known = factNumbers(snapshotFacts(s, { version: "", changeTested: "" }));
        expect(known.has("25")).toBe(true);
        const parsed = parseInsights(
            { headline: "25 dials today.", issues: ["a", "b", "c", "d", "e", "made-up 777"], actions: ["Call back."] },
            known,
        );
        expect(parsed?.headline).toBe("25 dials today.");
        expect(parsed?.issues).toEqual(["a", "b", "c", "d"]);
        expect(parseInsights(null, known)).toBeNull();
        expect(parseInsights({ headline: 42 }, known)).toBeNull();
    });
});
