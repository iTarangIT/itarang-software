import { describe, expect, it } from "vitest";
import { linkMessage, MAX_LINKS_PER_DAY, newLinkBlocked } from "../link-rules";

const now = new Date("2026-12-31T10:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

describe("newLinkBlocked", () => {
  it("lets the dealer replace an open link", () => {
    expect(newLinkBlocked([ago(5 * 60_000)], { status: "link_sent", updated_at: ago(5 * 60_000) }, now)).toBeNull();
    expect(newLinkBlocked([], null, now)).toBeNull();
  });
  it("waits a minute between two links", () => {
    expect(newLinkBlocked([ago(30_000)], null, now)).toMatch(/wait a minute/);
  });
  it("does not throw away a result that is being read", () => {
    expect(newLinkBlocked([], { status: "consent_given", updated_at: ago(30_000) }, now)).toMatch(/being read/);
    expect(newLinkBlocked([], { status: "consent_given", updated_at: ago(10 * 60_000) }, now)).toBeNull();
  });
  it("stops at the daily limit, and older links do not count", () => {
    const today = Array.from({ length: MAX_LINKS_PER_DAY }, (_, i) => ago((i + 1) * 3_600_000));
    expect(newLinkBlocked(today, null, now)).toMatch(/tomorrow/);
    expect(newLinkBlocked(today.map((d) => new Date(d.getTime() - 86_400_000)), null, now)).toBeNull();
  });
});

it("the message names the documents and carries the link", () => {
  const m = linkMessage({ name: "Asha", docs: "PAN", url: "https://x.test/a", until: "1 Jan, 3 pm" });
  expect(m).toContain("complete your PAN verification");
  expect(m).toContain("https://x.test/a");
  expect(m).not.toContain("Aadhaar and PAN");
});
