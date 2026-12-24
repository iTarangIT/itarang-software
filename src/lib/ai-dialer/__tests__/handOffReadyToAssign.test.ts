import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

// 24 Dec 2026: an unowned lead the AI dialer qualified is NOT given to an ISR or
// ASM by the system. It waits in Ready to assign and the Sales Head assigns it.

const dialect = new PgDialect();
const statements: string[] = [];
let ownerId: string | null = null;
let ownerIds: string[] = [];
const execute = vi.fn(async (q: SQL) => {
    const text = dialect.sqlToQuery(q).sql;
    statements.push(text);
    if (text.includes("information_schema.columns")) return [{ n: 6 }];
    if (text.includes("FROM dealer_leads dl")) return [{ owner_id: ownerId, owner_name: null, owner_role: null, lead_status: null, name: "Shree Motors" }];
    if (text.includes("UPDATE app_settings")) return [{ cursor: "0" }];
    if (text.includes("FROM app_settings")) return ownerIds.length ? [{ value: { owner_ids: ownerIds }, updated_at: null }] : [];
    return [];
});
vi.mock("@/lib/db", () => ({ db: { execute } }));
const emit = vi.fn(async () => undefined);
vi.mock("@/lib/notifications/emit", () => ({ emit }));
vi.mock("@/lib/leads/newOwnerNotice", () => ({ leadHrefFor: () => "/x" }));
const markSalesReady = vi.fn(async () => true);
vi.mock("@/lib/leads/salesReady", () => ({ markSalesReady, awaitingAssignment: vi.fn() }));
const assignLeadOwner = vi.fn(async () => ({ assigned: true }));
vi.mock("@/lib/leads/assignOwner", () => ({
    assignLeadOwner,
    resolveAssignTarget: async (id: string) => ({ ok: true, target: { id, name: "Nidhi", role: "inside_sales_rep" } }),
}));
vi.mock("../territoryRouting", () => ({
    routeToTerritoryAsm: async () => ({ target: null, rule: null, place: null, territoryId: null, logId: null, skipped: "off" }),
    logRoute: async () => undefined,
    discardRoute: async () => undefined,
}));

const { handOffToOwner } = await import("../callbackLoop");
const handOff = () =>
    handOffToOwner({
        leadId: "DL-1",
        callbackId: "cb-1",
        kind: "qualified",
        dueAt: new Date("2026-12-25T05:30:00Z"),
        brief: { openQuestions: [], productLines: [] } as never,
        notify: false,
    });

beforeEach(() => {
    statements.length = 0;
    ownerId = null;
    ownerIds = [];
    assignLeadOwner.mockClear();
    markSalesReady.mockClear();
});

describe("handOffToOwner on an unowned lead", () => {
    it("nothing set up: nobody is assigned, the lead is sales-ready and the brief is kept", async () => {
        expect(await handOff()).toBeNull();
        expect(assignLeadOwner).not.toHaveBeenCalled();
        expect(markSalesReady).toHaveBeenCalledWith(expect.anything(), { leadId: "DL-1", reason: "ai_qualified", actorId: null });
        const kept = statements.find((s) => s.includes("UPDATE lead_callbacks"));
        expect(kept).toMatch(/brief = /);
        expect(kept).not.toMatch(/assigned_user_id/);
        expect(statements.some((s) => s.includes("FROM users u"))).toBe(false);
    });

    it("a callback owners list that was filled in on purpose still assigns", async () => {
        ownerIds = ["isr-1"];
        expect(await handOff()).toBe("isr-1");
        expect(assignLeadOwner).toHaveBeenCalledTimes(1);
    });

    it("a lead with an owner stays with them", async () => {
        ownerId = "isr-9";
        expect(await handOff()).toBe("isr-9");
        expect(assignLeadOwner).not.toHaveBeenCalled();
    });
});
