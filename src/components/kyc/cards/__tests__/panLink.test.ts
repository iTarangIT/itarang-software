import { describe, expect, it } from "vitest";
import { coBorrowerLink, panLinkState, panLinkText } from "../panLink";

const now = new Date("2026-12-30T10:00:00Z");
const live = { status: "link_sent", expiresAt: "2026-12-31T10:00:00Z" };
const placeholder = { status: "initiating", provider: "decentro" };

describe("panLinkState", () => {
  it("waits for the customer on a link that asks for the PAN", () => {
    expect(panLinkState(live, true, placeholder, now)).toBe("waiting");
    expect(panLinkState(live, true, null, now)).toBe("waiting");
  });
  it("says so when the link asks only for the Aadhaar", () => {
    expect(panLinkState(live, undefined, placeholder, now)).toBe("aadhaar_only");
    expect(panLinkState(live, false, placeholder, now)).toBe("aadhaar_only");
  });
  it("has nothing to wait for without a live link", () => {
    expect(panLinkState(null, undefined, placeholder, now)).toBe("none");
    expect(panLinkState({ ...live, expiresAt: "2026-12-29T10:00:00Z" }, true, placeholder, now)).toBe("none");
  });
  it("shows the DigiLocker result, passed or failed", () => {
    const done = { status: "document_fetched" };
    expect(panLinkState(done, true, { status: "in_progress", provider: "decentro" }, now)).toBe("reading");
    expect(panLinkState(done, true, { status: "success", provider: "decentro_digilocker" }, now)).toBe("from_digilocker");
    expect(panLinkState(done, true, { status: "failed", provider: "decentro_digilocker", failedReason: "Name mismatch" }, now)).toBe("from_digilocker");
  });
  it("says when DigiLocker had no PAN", () => {
    expect(panLinkState({ status: "document_fetched" }, true, { status: "pending", provider: "decentro_digilocker", failedReason: "no PAN" }, now)).toBe("not_in_digilocker");
  });
  it("does not ask again for a PAN already checked by number", () => {
    expect(panLinkState(live, undefined, { status: "success", provider: "decentro" }, now)).toBe("none");
  });
});

describe("coBorrowerLink", () => {
  const data = { digilocker_url: "https://x", initiated_at: "2026-12-30T09:00:00Z", with_pan: true };
  const state = (status: string, d: object | null) => {
    const l = coBorrowerLink(d ? { status, apiResponse: { data: d } } : null);
    return panLinkState(l.link, l.withPan, placeholder, now);
  };
  it("follows the co-borrower's own link", () => {
    expect(state("in_progress", data)).toBe("waiting");
    expect(state("in_progress", { ...data, with_pan: undefined })).toBe("aadhaar_only");
    expect(state("in_progress", { ...data, initiated_at: "2026-12-29T09:00:00Z" })).toBe("none");
    expect(state("in_progress", { ...data, consent_status: "denied" })).toBe("none");
    expect(state("success", data)).toBe("none");
    expect(state("initiating", null)).toBe("none");
  });
  it("names the right person", () => {
    expect(panLinkText("waiting", "co-borrower")).toContain("Waiting for the co-borrower");
    expect(panLinkText("waiting", "customer")).toContain("Waiting for the customer");
  });
});
