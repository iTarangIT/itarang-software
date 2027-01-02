/** The gate where it acts: the release to the dealer, the reviewer's Approve, and the plan itself. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";

const h = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  identity: { aadhaar: true, pan: false },
  notifyDecision: vi.fn(),
  notifyNeedsDecision: vi.fn(),
  casLost: false,
}));

vi.mock("@/lib/db", async () => {
  const chain = (rows: unknown[]) => {
    const p: Record<string, unknown> = {};
    for (const m of ["where", "orderBy", "limit", "innerJoin", "leftJoin", "for", "groupBy"]) p[m] = () => p;
    p.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve(rows).then(ok, no);
    p.catch = (no: (e: unknown) => unknown) => Promise.resolve(rows).catch(no);
    return p;
  };
  const db: Record<string, unknown> = {
    select: () => ({ from: (t: never) => chain(h.tables[getTableName(t)] ?? []) }),
    update: (t: never) => ({
      set: (v: Record<string, unknown>) => ({
        where: () => {
          const rows = h.tables[getTableName(t)] ?? [];
          if (!h.casLost) for (const r of rows) Object.assign(r, v);
          return Object.assign(Promise.resolve(undefined), { returning: async () => (h.casLost ? [] : rows.map((r) => ({ id: r.id }))) });
        },
      }),
    }),
    insert: () => ({ values: () => Object.assign(Promise.resolve(), { onConflictDoNothing: async () => {}, returning: async () => [] }) }),
  };
  db.transaction = async (fn: (tx: unknown) => unknown) => fn(db);
  return { db };
});
vi.mock("../identity", () => ({ identityOfLead: async () => h.identity, identityOfLeads: async () => new Map() }));
vi.mock("../notify", () => ({ notifyDecision: h.notifyDecision, notifyNeedsDecision: h.notifyNeedsDecision, notifyFileSubmitted: vi.fn(), notifyWalletShort: vi.fn() }));
vi.mock("../settings", async () => {
  const r = await vi.importActual<typeof import("../rules")>("../rules");
  return { ...r, effectivePrices: async () => r.mergePrices(r.DEFAULT_OTHER_FINANCE_PRICES, null), getDealerConfig: async () => ({ enabled: true }) };
});
vi.mock("@/lib/kyc/customer-doc-config", () => ({ getCustomerDocConfig: async () => ({}), askedDocs: () => [], customerDocLabelFor: (k: string) => k }));
vi.mock("@/lib/kyc/kycEventLog", () => ({ recordKycEvent: async () => {} }));

import { advanceFile } from "../files";
import { decideFile } from "../decision";
import { savePlan } from "../plan";

const plan = () => h.tables.other_finance_plans[0];
beforeEach(() => {
  h.tables = {
    other_finance_plans: [{ id: "p1", lead_id: "L1", dealer_code: "D1", file_no: "OF-1", status: "needs_decision", required_checks: ["aadhaar", "credit_report"], plan_entered_at: null }],
    other_finance_verifications: [{ id: "v1", plan_id: "p1", decision: null, credit_score: 700, credit_report_status: "done" }],
  };
  h.identity = { aadhaar: true, pan: false };
  h.casLost = false;
  h.notifyDecision.mockClear();
  h.notifyNeedsDecision.mockClear();
});

describe("release to the dealer", () => {
  it("waits, and tells nobody to enter a plan or decide, while the PAN is not verified", async () => {
    const r = await advanceFile("p1", { trigger: "poll" });
    expect(plan().status).toBe("needs_decision");
    expect(r.message).toContain("PAN");
    expect(h.notifyDecision).not.toHaveBeenCalled();
    expect(h.notifyNeedsDecision).not.toHaveBeenCalled();
  });
  it("goes out, with the message, once both are verified", async () => {
    h.identity = { aadhaar: true, pan: true };
    await advanceFile("p1", { trigger: "document" });
    expect(plan().status).toBe("approved");
    expect(h.notifyDecision).toHaveBeenCalledTimes(1);
  });
});

describe("reviewer and plan", () => {
  it("Approve is refused until both are verified; Reject is not", async () => {
    await expect(decideFile("p1", { decision: "approved", by: "u1" })).rejects.toThrow(/PAN is not verified/);
    await expect(decideFile("p1", { decision: "rejected", reason: "fraud", by: "u1" })).resolves.toBeTruthy();
  });
  it("two callers at once release the file and send the message only once", async () => {
    h.identity = { aadhaar: true, pan: true };
    h.casLost = true;
    await expect(decideFile("p1", { decision: "approved", by: null })).rejects.toThrow(/a moment ago/);
    expect(h.notifyDecision).not.toHaveBeenCalled();
  });
  it("a file approved earlier without its PAN cannot save a plan", async () => {
    plan().status = "approved";
    await expect(savePlan("p1", {} as never, null, "whatsapp")).rejects.toThrow(/PAN is not verified/);
  });
});
