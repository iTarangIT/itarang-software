// 22 Dec 2026 — the Sales Head's co-borrower and document requests have their
// own templates; until Meta approves them the generic lead_action is sent.
import { afterEach, describe, expect, it } from "vitest";

import { assertParamCount, preferTemplate, quickReplyPayloads, resolveTemplate, WA_TEMPLATES } from "../templates";

const fallback = { template: "lead_action" as const, params: ["Ravi", "IT-1", "a co-borrower is required"] };
const saved = process.env.WA_TEMPLATES_APPROVED;
afterEach(() => {
  if (saved === undefined) delete process.env.WA_TEMPLATES_APPROVED;
  else process.env.WA_TEMPLATES_APPROVED = saved;
  delete process.env.WA_COBORROWER_REQUEST_TEMPLATE;
});

describe("co-borrower and document request templates", () => {
  it("are registered with four body parameters, in English", () => {
    expect(WA_TEMPLATES.coborrower_request).toMatchObject({ name: "itarang_coborrower_request", lang: "en" });
    expect(WA_TEMPLATES.docs_request).toMatchObject({ name: "itarang_documents_request", lang: "en" });
    expect(() => assertParamCount("coborrower_request", ["a", "b", "c", "d"])).not.toThrow();
    expect(() => assertParamCount("docs_request", ["a", "b", "c"])).toThrow(/expects 4/);
  });

  it("fall back to lead_action until approved", () => {
    process.env.WA_TEMPLATES_APPROVED = "lead_action";
    expect(resolveTemplate("coborrower_request")).toBeNull();
    expect(preferTemplate("coborrower_request", ["Ravi", "Sita", "IT-1", "income"], fallback)).toBe(fallback);
  });

  it("send one payload per template button, none for a template without buttons", () => {
    expect(quickReplyPayloads("coborrower_request", ["cb_start:L1", "cb_later:L1"])).toEqual(["cb_start:L1", "cb_later:L1"]);
    expect(quickReplyPayloads("docs_request", ["dr_send:L1"])).toEqual(["dr_send:L1"]);
    expect(() => quickReplyPayloads("docs_request", undefined)).toThrow(/1 quick-reply/);
    expect(quickReplyPayloads("lead_action", undefined)).toBeUndefined();
    process.env.WA_TEMPLATES_APPROVED = "coborrower_request";
    expect(preferTemplate("coborrower_request", ["a", "b", "c", "d"], fallback, ["cb_start:L1", "cb_later:L1"]).buttons).toHaveLength(2);
    process.env.WA_TEMPLATES_APPROVED = "";
    expect(preferTemplate("coborrower_request", ["a", "b", "c", "d"], fallback, ["cb_start:L1", "cb_later:L1"])).toBe(fallback);
  });

  it("use their own template once approved (or named in the override)", () => {
    process.env.WA_TEMPLATES_APPROVED = "lead_action,docs_request";
    expect(preferTemplate("docs_request", ["Ravi", "Sita", "IT-1", "PAN"], fallback)).toEqual({
      template: "docs_request",
      params: ["Ravi", "Sita", "IT-1", "PAN"],
    });
    process.env.WA_TEMPLATES_APPROVED = "";
    process.env.WA_COBORROWER_REQUEST_TEMPLATE = "sandbox_cob";
    expect(resolveTemplate("coborrower_request")?.name).toBe("sandbox_cob");
  });
});
