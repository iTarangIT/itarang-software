import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 2 Jan 2027 — a staff number tapped "Add now" on a co-borrower request, chose
 * the relation, and got the staff menu. The operator hub runs a file's steps only
 * while ctx.flow is "customer", and a staff number that is ALSO the file's dealer
 * never got it.
 */
const h = vi.hoisted(() => ({
  ctx: {} as Record<string, unknown>,
  rows: [] as unknown[][],
  waDealer: null as null | Record<string, unknown>,
  replies: [] as string[],
}));

vi.mock("@/lib/db/index", () => {
  const query = () => {
    const rows = h.rows.shift() ?? [];
    const q: Record<string, unknown> = {};
    for (const k of ["from", "where", "limit", "innerJoin", "orderBy"]) q[k] = () => q;
    q.then = (ok: (r: unknown[]) => unknown, no?: (e: unknown) => unknown) => Promise.resolve(rows).then(ok, no);
    return q;
  };
  return { db: { select: query } };
});
vi.mock("../customer-lead", () => ({
  normalizeMobile: (v: string) => v.replace(/\D/g, "").slice(-10),
  resolveDealerFinanceEnabled: async () => true,
  resolveHouseDealer: async () => null,
}));
vi.mock("../dealer-identity", () => ({ resolveWhatsAppDealer: async () => h.waDealer }));
vi.mock("../salesperson-identity", () => ({ resolveSalesperson: async () => null, resolveDealerForSalesperson: async () => null }));
vi.mock("../lead-events", () => ({ actorOf: () => ({}), recordLeadFlowEvent: async () => {} }));
vi.mock("../session-store", () => ({
  mergeContext: async (_s: unknown, fn: (c: Record<string, unknown>) => void) => fn(h.ctx),
  reply: async (_s: unknown, body: string) => void h.replies.push(body),
}));

import { handleLeadAction, registerLeadAction } from "../leadActionReply";

const LEAD = "LEAD-20270102-0001";
const STAFF = "919800000001";
const started = vi.fn(async () => {});
const tap = (kind: string) =>
  handleLeadAction(
    { id: "s1", session_kind: kind, pending_prompt: null } as never,
    { type: "interactive", text: `cb_start:${LEAD}`, waPhone: STAFF } as never,
  );
const lead = (mobile: string) => ({ id: LEAD, dealer_id: "ACC-1", uploader_id: "u1", salesperson_id: null, mobile, phone: null, owner_contact: null });

beforeEach(() => {
  h.ctx = {};
  h.rows = [];
  h.waDealer = null;
  h.replies = [];
  started.mockClear();
  registerLeadAction("cb_start", started);
});

describe("Add co-borrower from a staff chat keeps the chat on the file", () => {
  it("staff number that is also the file's dealer", async () => {
    h.waDealer = { dealerCode: "ACC-1", dealerUserId: "u1", dealerName: "D", financeEnabled: true };
    h.rows = [[lead("9700000000")]];
    await tap("operator_hub");
    expect(started).toHaveBeenCalledOnce();
    expect(h.ctx).toMatchObject({ flow: "customer", lead: { leadId: LEAD } });
  });

  it("staff number that sent the file in", async () => {
    h.rows = [[lead("9700000000")], [{ dealer_id: "ACC-1", uploader_id: "u1" }], [{ phone: STAFF, userId: null }]];
    await tap("operator_hub");
    expect(started).toHaveBeenCalledOnce();
    expect(h.ctx.flow).toBe("customer");
  });

  it("staff number with no link to the file is still refused", async () => {
    h.rows = [[lead("9700000000")], [{ dealer_id: "ACC-1", uploader_id: "u1" }], [{ phone: "919811111111", userId: null }]];
    await tap("operator_hub");
    expect(started).not.toHaveBeenCalled();
    expect(h.ctx).toEqual({});
    expect(h.replies[0]).toMatch(/no longer valid/);
  });

  it("an ordinary dealer chat stays in the dealer console", async () => {
    h.waDealer = { dealerCode: "ACC-1", dealerUserId: "u1", dealerName: "D", financeEnabled: true };
    h.rows = [[lead("9700000000")]];
    await tap("dealer");
    expect(started).toHaveBeenCalledOnce();
    expect(h.ctx.flow).toBeUndefined();
  });
});
