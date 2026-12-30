import { beforeEach, describe, expect, it, vi } from "vitest";

/** Stand-in database: selects answer from a queue, writes are recorded. */
const h = vi.hoisted(() => ({ selects: [] as unknown[][], claims: [] as unknown[][], writes: [] as Record<string, unknown>[] }));
vi.mock("@/lib/db", () => {
  const read = () => {
    const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve(h.selects.shift() ?? []).then(ok) };
    for (const m of ["from", "where", "orderBy", "limit"]) q[m] = () => q;
    return q;
  };
  const write = () => {
    const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve([]).then(ok) };
    q.set = q.values = (v: Record<string, unknown>) => (h.writes.push(v), q);
    q.where = q.onConflictDoNothing = () => q;
    q.returning = () => Promise.resolve(h.claims.shift() ?? []);
    return q;
  };
  return { db: { select: read, update: write, insert: write } };
});
const d = vi.hoisted(() => ({ digilockerInitiateSession: vi.fn(), digilockerIssuedFiles: vi.fn(), digilockerPanData: vi.fn(), digilockerGetEaadhaar: vi.fn(), validateDocument: vi.fn() }));
vi.mock("@/lib/decentro", () => d);
vi.mock("@/lib/sms", () => ({}));

const { executeCoBorrowerDigilockerInit, executeCoBorrowerDigilockerStatus, takeCoBorrowerPanFromDigilocker } = await import("../coborrower-verification");

const cb = { id: "CB1", full_name: "Asha Devi", phone: "9000000000", dob: "1990-01-05" };
const session = { decentro_txn_id: "T1", with_pan: true, consent_given_at: new Date(Date.now() - 60_000).toISOString(), aadhaarData: { name: "Asha Devi" } };
const aadhaarRow = { id: "A1", status: "success", api_response: { data: session } };
const panRow = { id: "P1", status: "initiating", api_provider: "decentro", admin_action: null, updated_at: new Date(Date.now() - 3_600_000) };

beforeEach(() => {
  h.selects = [];
  h.claims = [];
  h.writes = [];
  Object.values(d).forEach((f) => f.mockReset());
});

describe("co-borrower DigiLocker link", () => {
  const ok = { status: "SUCCESS", decentroTxnId: "T1", data: { authorizationUrl: "https://digi" } };
  const init = () => executeCoBorrowerDigilockerInit("L1", { redirect_url: "https://crm/cb" });
  const storedWithPan = () => (h.writes[0].api_response as { data: { with_pan: unknown } }).data.with_pan;

  it("asks for the Aadhaar and the PAN", async () => {
    h.selects = [[cb], [{ id: "A1" }]];
    d.digilockerInitiateSession.mockResolvedValue(ok);
    expect((await init()).success).toBe(true);
    expect(d.digilockerInitiateSession.mock.calls[0][0].documents).toEqual(["ADHAR", "PANCR"]);
    expect(storedWithPan()).toBe(true);
  });

  it("still sends an Aadhaar link when the PAN is refused", async () => {
    h.selects = [[cb], [{ id: "A1" }]];
    d.digilockerInitiateSession.mockResolvedValueOnce({ status: "FAILURE" }).mockResolvedValueOnce(ok);
    expect((await init()).success).toBe(true);
    expect(d.digilockerInitiateSession.mock.calls[1][0].documents).toBeUndefined();
    expect(storedWithPan()).toBe(false);
  });
});

describe("co-borrower PAN from DigiLocker", () => {
  const files = { data: [{ doctype: "PANCR", uri: "in.gov.pan-PANCR-ABCDE1234F" }] };

  it("verifies the PAN without the paid number check", async () => {
    h.selects = [[aadhaarRow], [panRow], [cb], [{ id: "P1" }]];
    h.claims = [[{ id: "P1" }]];
    d.digilockerIssuedFiles.mockResolvedValue(files);
    d.digilockerPanData.mockResolvedValue({ status: "SUCCESS", data: { data: { idNumber: "ABCDE1234F", userName: "Asha Devi", userDateOfBirth: "05-01-1990", documentStatus: "Active" } } });
    expect(await takeCoBorrowerPanFromDigilocker("L1")).toBe(true);
    expect(d.validateDocument).not.toHaveBeenCalled();
    const saved = h.writes.find((w) => w.status === "success") as { api_provider: string; api_response: { message: string; data: { crossMatchFields: Array<{ field: string; pass: boolean }> } } };
    expect(saved.api_provider).toBe("decentro_digilocker");
    expect(saved.api_response.message).toBe("PAN verified. Name: Asha Devi");
    expect(saved.api_response.data.crossMatchFields.find((f) => f.field === "DOB")?.pass).toBe(true);
  });

  it("says so when DigiLocker has no PAN, and pays for nothing", async () => {
    h.selects = [[aadhaarRow], [panRow]];
    h.claims = [[{ id: "P1" }]];
    d.digilockerIssuedFiles.mockResolvedValue({ data: [] });
    expect(await takeCoBorrowerPanFromDigilocker("L1")).toBe(false);
    expect(d.validateDocument).not.toHaveBeenCalled();
    expect(h.writes.at(-1)).toMatchObject({ status: "pending", api_provider: "decentro_digilocker" });
  });

  it("leaves it to whoever claimed it first", async () => {
    h.selects = [[aadhaarRow], [panRow]];
    h.claims = [[]];
    expect(await takeCoBorrowerPanFromDigilocker("L1")).toBe(false);
    expect(d.digilockerIssuedFiles).not.toHaveBeenCalled();
  });
});

describe("co-borrower Aadhaar status", () => {
  it("answers from the row once fetched", async () => {
    h.selects = [[cb], [{ id: "A1", api_request: {}, api_response: { data: session } }]];
    const r = await executeCoBorrowerDigilockerStatus("L1", "A1");
    expect(r).toMatchObject({ success: true, data: { documentFetched: true } });
    expect(d.digilockerGetEaadhaar).not.toHaveBeenCalled();
  });

  it("does not wipe an Aadhaar the other caller just saved", async () => {
    h.selects = [
      [cb],
      [{ id: "A1", api_request: {}, api_response: { data: { ...session, aadhaarData: undefined } } }],
      [{ api_response: { data: session } }],
    ];
    d.digilockerGetEaadhaar.mockResolvedValue({ status: "FAILURE" });
    const r = await executeCoBorrowerDigilockerStatus("L1", "A1");
    expect(r).toMatchObject({ data: { documentFetched: true } });
    expect(h.writes).toEqual([]);
  });
});
