import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 2 Jan 2027 — a staff number that is also an approved dealer. A button on a file
 * of its own dealership opens that step in the dealer console, and the NEXT
 * message stays there instead of showing the staff menu.
 */
type Sess = { id: string; wa_phone: string; session_kind: string; current_state: string; context: Record<string, unknown>; pending_prompt: null };
const h = vi.hoisted(() => ({
  s: {} as Record<string, unknown>,
  leadDealer: "ACC-1",
  own: null as null | Record<string, unknown>,
  /** State the tapped button's step leaves the chat in; null = opens nothing. */
  opens: null as string | null,
  handled: [] as string[],
  console: [] as Array<{ text?: string; dealerCode: string }>,
  customer: [] as string[],
  menus: 0,
}));
const S = () => h.s as unknown as Sess;

vi.mock("@/lib/db/index", () => {
  const q: Record<string, unknown> = {};
  for (const k of ["from", "where", "limit", "innerJoin", "orderBy"]) q[k] = () => q;
  q.then = (ok: (r: unknown[]) => unknown, no?: (e: unknown) => unknown) => Promise.resolve([{ dealerId: h.leadDealer }]).then(ok, no);
  return { db: { select: () => q } };
});
vi.mock("@/lib/onboarding/linkToLead", () => ({}));
vi.mock("@/lib/notifications/events", () => ({}));
vi.mock("../orchestrator", () => ({
  runConsoleTurn: async (_s: unknown, e: { text?: string }, d: { dealerCode: string }) => void h.console.push({ text: e.text, dealerCode: d.dealerCode }),
  runCustomerTurn: async (_s: unknown, e: { text?: string }) => void h.customer.push(e.text ?? ""),
  saveLadderPosition: async () => {},
}));
vi.mock("../customer-lead", () => ({ normalizeMobile: (v: string) => v.slice(-10) }));
vi.mock("../operator-leads", () => ({ MY_LEAD_IDS_CAP: 50, MY_LEADS_PAGE_SIZE: 8 }));
vi.mock("@/lib/leads/dealerByMobile", () => ({}));
vi.mock("@/lib/leads/dealer-assignment", () => ({ parseDealerFixRowId: () => null }));
vi.mock("@/lib/leads/pushToDealer", () => ({ OPERATOR_DEALER_SKIP_ID: "skip" }));
vi.mock("@/lib/trontek/direct", () => ({}));
vi.mock("@/lib/trontek/whatsappTeam", () => ({ trontekOperator: async () => null }));
vi.mock("@/lib/trontek/executiveOptions", () => ({}));
vi.mock("../dealer-identity", () => ({ resolveWhatsAppDealer: async () => h.own }));
vi.mock("../index", () => ({ getAdapter: () => ({}) }));
vi.mock("../operator-identity", () => ({ toWaPhone: (v: string) => v }));
vi.mock("../outbound", () => ({ onInboundResetNudges: async () => {}, replayParkedPrompt: async () => false }));
vi.mock("@/lib/staff-ai/access", () => ({ staffAiAccess: async () => ({ kind: "off" }) }));
vi.mock("../leadActionReply", () => ({
  INITIATOR_ACTIONS: new Set(["cb_start", "cb_later", "of_view", "of_pick", "ps_start", "dr_send", "xd_start"]),
  handleLeadAction: async (_s: unknown, e: { text: string }) => {
    h.handled.push(e.text);
    S().context = { ...S().context, flow: "customer", lead: { leadId: e.text.split(":")[1] } };
    if (h.opens) S().current_state = h.opens;
    return true;
  },
}));
vi.mock("../session-store", () => ({
  loadSession: async () => structuredClone(h.s),
  mergeContext: async (_s: unknown, fn: (c: Record<string, unknown>) => void) => fn(S().context),
  setSession: async (_id: string, p: Record<string, unknown>) => void Object.assign(h.s, p),
  reply: async () => {},
  replyList: async () => void (h.menus += 1),
}));

import { runOperatorTurn } from "../operator-orchestrator";

const B = "LEAD-20270102-000B";
const send = (type: string, text?: string) =>
  runOperatorTurn(structuredClone(h.s) as never, { type, text, waPhone: "919800000001", providerMessageId: "w" } as never, {
    id: "op1", displayName: "Staff", userId: null,
  } as never);

beforeEach(() => {
  h.s = { id: "s1", wa_phone: "919800000001", session_kind: "operator_hub", current_state: "OP_MENU", context: { op: { operatorId: "op1" } }, pending_prompt: null };
  h.leadDealer = "ACC-1";
  h.own = { dealerCode: "ACC-1", dealerUserId: "u1", dealerName: "D", financeEnabled: true };
  h.opens = null;
  h.handled = [];
  h.console = [];
  h.customer = [];
  h.menus = 0;
});

describe("a staff number that is also the file's dealer", () => {
  it.each([
    ["cb_start", "DC_CB_FIELD"],
    ["s4_start", "DC_S4_PICK"],
    ["s4_again", "DC_S4_PICK"],
    ["dp_start", "DC_DP_PRODUCT"],
    ["sn_ack", "DC_DP_PRODUCT"],
    ["ofp_plan", "DC_OF_PLAN_PRICE"],
  ])("%s opens the step, and the next answer stays in it as that dealer", async (action, state) => {
    h.opens = state;
    await send("interactive", `${action}:${B}`);
    expect(h.handled).toHaveLength(1);
    await send("text", "9811122233");
    expect(h.console).toEqual([{ text: "9811122233", dealerCode: "ACC-1" }]);
    expect(h.menus).toBe(0);
  });

  it("Payment received is answered, and the staff menu is still there", async () => {
    await send("interactive", `pay_ok:${B}`);
    expect(h.handled).toHaveLength(1);
    await send("text", "menu");
    expect(h.console).toEqual([]);
    expect(h.menus).toBe(1);
  });

  it("Payment received on one file does not move a KYC running on another", async () => {
    S().current_state = "DC_LEAD_DOCS";
    S().context = { op: { operatorId: "op1" }, flow: "customer", lead: { leadId: "LEAD-A" } };
    await send("interactive", `pay_ok:${B}`);
    expect(S().context).toMatchObject({ flow: "customer", lead: { leadId: "LEAD-A" } });
    await send("image");
    expect(h.customer).toHaveLength(1);
  });

  it("menu leaves the step for the staff menu", async () => {
    h.opens = "DC_S4_PICK";
    await send("interactive", `s4_start:${B}`);
    await send("text", "menu");
    expect(h.menus).toBe(1);
    expect(h.console).toEqual([]);
  });
});

describe("a staff number that is not the file's dealer", () => {
  it("cannot choose the lender or confirm a payment", async () => {
    h.leadDealer = "ACC-2";
    await send("interactive", `s4_start:${B}`);
    await send("interactive", `pay_ok:${B}`);
    h.own = null;
    await send("interactive", `dp_start:${B}`);
    expect(h.handled).toEqual([]);
  });

  it("still adds the co-borrower of a file they sent in, outside the dealer console", async () => {
    h.own = null;
    h.opens = "DC_CB_FIELD";
    await send("interactive", `cb_start:${B}`);
    await send("text", "9811122233");
    expect(h.customer).toEqual(["9811122233"]);
  });
});
