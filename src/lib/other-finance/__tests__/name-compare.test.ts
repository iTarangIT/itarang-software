import { describe, expect, it } from "vitest";
import { compareNames, scriptOf } from "../name-compare";

describe("scriptOf", () => {
  it("detects English, Hindi, mixed and empty", () => {
    expect(scriptOf("Rushikesh Kasav")).toBe("latin");
    expect(scriptOf("ऋषिकेश कसाव")).toBe("devanagari");
    expect(scriptOf("Rushikesh कसाव")).toBe("mixed");
    expect(scriptOf("  ")).toBe("unknown");
    expect(scriptOf(null)).toBe("unknown");
    expect(scriptOf("রহিম")).toBe("other");
  });
});

describe("compareNames", () => {
  it("English entered vs Hindi on Aadhaar → different_script, not a plain fail", () => {
    const r = compareNames("Rushikesh Kasav", "ऋषिकेश कसाव", { score: 0, pass: false, docLabel: "Aadhaar" });
    expect(r.verdict).toBe("different_script");
    expect(r.note).toMatch(/English entered, Hindi on Aadhaar/);
  });
  it("same name ignoring case and punctuation → match", () => {
    expect(compareNames("rushikesh  s. kasav", "Rushikesh S Kasav").verdict).toBe("match");
  });
  it("uses provider score and threshold", () => {
    expect(compareNames("Rushikesh Kasav", "Rushikesh Shivaji Kasav", { score: 86 }).verdict).toBe("match");
    const r = compareNames("Ramesh Patil", "Suresh Pawar", { score: 40, threshold: 80 });
    expect(r.verdict).toBe("mismatch");
    expect(r.note).toContain("40%");
  });
  it("provider pass flag wins over the score", () => {
    expect(compareNames("A B", "A C", { score: 50, pass: true }).verdict).toBe("match");
  });
  it("missing side → missing", () => {
    expect(compareNames("Ramesh", null).verdict).toBe("missing");
    expect(compareNames("", "Ramesh").verdict).toBe("missing");
  });
});
