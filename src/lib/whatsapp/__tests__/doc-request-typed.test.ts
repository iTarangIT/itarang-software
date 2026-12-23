import { beforeEach, describe, expect, it, vi } from "vitest";

// The chat of 23 Dec 2026: references typed for a "Reference Details" request
// were turned away. Database, storage and WhatsApp are faked; the handler is real.
const h = vi.hoisted(() => ({
  open: [] as Array<Record<string, unknown>>,
  updates: [] as Array<Record<string, unknown>>,
  replies: [] as string[],
  dr: {} as Record<string, unknown>,
  state: "",
  handler: null as null | ((s: unknown, e: unknown) => Promise<void>),
}));

vi.mock("@/lib/db/index", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: async () => h.open,
          limit: async () => [{ ref: "#IT-TEST-1" }],
        }),
      }),
    }),
    update: () => ({
      set: (v: Record<string, unknown>) => ({
        where: async () => {
          h.updates.push(v);
        },
      }),
    }),
  },
}));
vi.mock("@/lib/storage/uploaderStamp", () => ({ stampUploader: vi.fn(), whatsappUploaderId: vi.fn() }));
vi.mock("@/lib/kyc/kycWhatsAppLog", () => ({ recordWhatsAppKycStep: vi.fn() }));
vi.mock("@/lib/nbfc/doc-requests", () => ({ recomputeWrapperStatus: vi.fn() }));
vi.mock("../index", () => ({
  getAdapter: () => ({ downloadMedia: async () => ({ buffer: Buffer.from("x"), mimeType: "image/jpeg" }) }),
}));
vi.mock("../leadActionReply", () => ({ registerLeadAction: vi.fn() }));
vi.mock("../lead-push", () => ({ pushToLeadAndInitiator: vi.fn() }));
vi.mock("../templates", () => ({ preferTemplate: vi.fn() }));
vi.mock("../lead-states", () => ({
  registerLeadState: (_: string, fn: typeof h.handler) => {
    h.handler = fn;
  },
}));
vi.mock("../storage", () => ({
  saveMedia: async (p: { keyPrefix: string; buffer: Buffer }) => ({
    fileUrl: `/api/files/documents/${p.keyPrefix}/x`,
    pdf: p.buffer.subarray(0, 4).toString(),
  }),
}));
vi.mock("../session-store", () => ({
  patchLeadSub: async (_: string, __: string, p: Record<string, unknown>) => Object.assign(h.dr, p),
  setSession: async (_: string, p: { current_state: string }) => {
    h.state = p.current_state;
  },
  reply: async (_: unknown, body: string) => {
    h.replies.push(body);
  },
}));

await import("../doc-request-flow");

const say = async (text: string, type = "text") => {
  await h.handler!({ id: "s", context: { lead: { leadId: "L1", dr: { ...h.dr } } } }, { type, text, mediaProviderId: type === "image" ? "m" : undefined });
  return h.replies.at(-1)!;
};
const ASK = "Requested by Some Finance: Reference 1 — Name, Mobile Number, Relationship";
const TYPED = "9000000001 : Wife Asha / 9000000002: Ravi (Friend)";

beforeEach(() => {
  h.open = [
    { id: "R1", doc_label: "Reference Details", doc_key: "reference_details", reason: ASK },
    { id: "R2", doc_label: "Field Investigation", doc_key: "field_investigation", reason: "battery image missing" },
  ];
  h.updates = [];
  h.replies = [];
  h.dr = {};
  h.state = "DC_DOCREQ_WAIT";
});

describe("typed answer to a document request", () => {
  it("typed references are echoed, then saved on Submit, and the next prompt says what is needed", async () => {
    expect(await say(TYPED)).toContain(TYPED);
    expect(h.updates).toHaveLength(0);
    const after = await say("docs_text_submit", "interactive");
    expect(h.updates[0]).toMatchObject({ description: TYPED, upload_status: "uploaded" });
    expect(h.updates[0].file_url).toContain("/docreq-text");
    expect(after).toContain("Field Investigation");
    expect(after).toContain("battery image missing");
    expect(h.dr.typed).toBeNull();
  });

  it("two messages are joined; a missing number is asked for", async () => {
    await say("Asha wife");
    expect(await say("docs_text_submit", "interactive")).toMatch(/10-digit/);
    await say("9000000001");
    await say("docs_done", "interactive");
    expect(h.updates[0].description).toBe("Asha wife\n9000000001");
  });

  it("a greeting shows what is needed and is never saved", async () => {
    const r = await say("hi");
    expect(r).toContain("Reference 1 — Name, Mobile Number, Relationship");
    expect(r).not.toContain("Requested by");
    expect(h.dr.typed).toBeUndefined();
  });

  it("a photo does not wipe typed words that are not submitted", async () => {
    await say(TYPED);
    expect(await say("", "image")).toContain("not submitted yet");
    expect(h.updates).toHaveLength(0);
  });

  it("a photo alone still answers the request; Done with nothing typed still leaves", async () => {
    await say("", "image");
    expect(h.updates[0]).not.toHaveProperty("description");
    await say("docs_done", "interactive");
    expect(h.state).toBe("DC_MENU");
  });

  it("an item that needs a file does not take typed words", async () => {
    h.open = [h.open[1]];
    expect(await say("9000000001 Asha")).toContain("clear photo or a PDF");
    expect(h.dr.typed).toBeUndefined();
  });
});
