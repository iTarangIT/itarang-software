// Who may reach the AI on the Onboarding number. The database is faked: what
// matters is that every condition is needed and that any failure means "off".
import { beforeEach, describe, expect, it, vi } from "vitest";

const st = { table: true, enabled: true as boolean | undefined, env: true, disabled: false, trontek: null as unknown, sender: {} as unknown, boom: false };
vi.mock("@/lib/db", () => {
  const chain: Record<string, unknown> = {};
  for (const k of ["select", "from", "where", "innerJoin"]) chain[k] = () => chain;
  chain.limit = async () => {
    if (st.boom) throw new Error("db down");
    return st.enabled === undefined ? [] : [{ enabled: st.enabled, id: "op", waPhone: "919800000001" }];
  };
  chain.execute = async () => [{ ok: st.table }];
  return { db: chain };
});
vi.mock("@/lib/trontek/whatsappTeam", () => ({ trontekOperator: async () => st.trontek }));
vi.mock("@/lib/wa-assistant/env", () => ({ readWaAssistEnv: () => ({ ok: st.env }) }));
vi.mock("@/lib/assistant/config", () => ({ assistantConfig: () => ({ disabled: st.disabled }) }));
const resolveSender = vi.fn(async (...phone: string[]) => (phone.length ? st.sender : null));
vi.mock("@/lib/wa-assistant/identity", () => ({ resolveSender }));

const op = { id: "op", waPhone: "919800000001" };
const user = { id: "u1", name: "A", role: "asm" };
const access = async () => {
  vi.resetModules();
  return (await import("../access")).staffAiAccess(op);
};

beforeEach(() => {
  Object.assign(st, { table: true, enabled: true, env: true, disabled: false, trontek: null, sender: { kind: "ok", user, bindingId: "b" }, boom: false });
  resolveSender.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("staffAiAccess", () => {
  it("on: switched on and linked to an active ASM / ISR; looked up with the +", async () => {
    expect(await access()).toEqual({ kind: "on", user });
    expect(resolveSender).toHaveBeenCalledWith("+919800000001");
  });
  it("needs_link: switched on, but not linked, or the login was switched off", async () => {
    st.sender = { kind: "unlinked" };
    expect(await access()).toEqual({ kind: "needs_link" });
    st.sender = { kind: "revoked", reason: "user_inactive", userId: "u1" };
    expect(await access()).toEqual({ kind: "needs_link" });
  });
  it.each([
    ["no switch row", { enabled: undefined }],
    ["switch off", { enabled: false }],
    ["migration not applied", { table: false }],
    ["a Trontek salesperson", { trontek: { executiveId: "x" } }],
    ["Assistant not configured", { env: false }],
    ["Assistant paused", { disabled: true }],
    ["database error", { boom: true }],
  ])("off: %s", async (_n, patch) => {
    Object.assign(st, patch);
    expect(await access()).toEqual({ kind: "off" });
  });
});
