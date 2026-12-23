import { describe, expect, it } from "vitest";

import {
  TYPED_ANSWER_MAX,
  acceptsTypedAnswer,
  appendTyped,
  askedFor,
  isReferenceRequest,
  otherDetailLabel,
  referenceRowsProblem,
  referenceText,
  typedAnswerOf,
  typedAnswerProblem,
} from "../typed-answer";

describe("acceptsTypedAnswer", () => {
  it.each(["Reference Details", "References", "Alternate mobile", "reference_details"])("%s can be typed", (l) => {
    expect(acceptsTypedAnswer({ doc_label: l })).toBe(true);
  });
  it.each(["Field Investigation", "Bank Details", "Aadhaar details", "Passport Size Photo", "RC Copy", "Other"])(
    "%s needs a file",
    (l) => {
      expect(acceptsTypedAnswer({ doc_label: l })).toBe(false);
    },
  );
});

describe("other detail", () => {
  it.each(["Landlord name", "Bank branch", "Payment reference number", "Shop size, in feet"])("%s can be typed", (name) => {
    const label = otherDetailLabel(name);
    expect(acceptsTypedAnswer({ doc_label: label })).toBe(true);
    expect(isReferenceRequest(label)).toBe(false);
    expect(typedAnswerProblem(label, "abc")).toBeNull();
    // The admin's forward box splits names on commas.
    expect(label).not.toContain(",");
  });
  it("marks once, and needs a name", () => {
    expect(otherDetailLabel(otherDetailLabel("Landlord name"))).toBe("Landlord name (details)");
    expect(otherDetailLabel("  ")).toBe("");
  });
});

describe("references filled in on the web", () => {
  const ok = { name: "Asha", mobile: "+91 90000-00001", relationship: "Wife" };
  it("needs all three, for every row", () => {
    expect(referenceRowsProblem([ok])).toBeNull();
    expect(referenceRowsProblem([{ ...ok, name: "" }])).toMatch(/name/);
    expect(referenceRowsProblem([{ ...ok, mobile: "12345" }])).toMatch(/mobile/);
    expect(referenceRowsProblem([ok, { ...ok, relationship: " " }])).toMatch(/relationship for reference 2/);
    expect(referenceRowsProblem([])).not.toBeNull();
  });
  it("makes text the server check accepts", () => {
    const text = referenceText([ok, { ...ok, name: "Ravi" }]);
    expect(text.split("\n")).toHaveLength(2);
    expect(typedAnswerProblem("Reference Details", text)).toBeNull();
  });
});

describe("typedAnswerProblem", () => {
  it.each([
    "9000000001 : Wife Asha / 9000000002: Ravi (Friend)",
    "Asha wife 90000 00001",
    "+91-90000-00001 आशा पत्नी",
  ])("accepts %s", (t) => {
    expect(typedAnswerProblem("Reference Details", t)).toBeNull();
  });
  it("needs a mobile number and a name", () => {
    expect(typedAnswerProblem("Reference Details", "Asha wife")).toMatch(/mobile/);
    expect(typedAnswerProblem("Reference Details", "9000000001")).toMatch(/name/);
  });
});

describe("appendTyped", () => {
  it("joins messages and refuses past the limit", () => {
    expect(appendTyped("a", " b ")).toBe("a\nb");
    expect(appendTyped(null, "a")).toBe("a");
    expect(appendTyped("a", "x".repeat(TYPED_ANSWER_MAX))).toBeNull();
  });
});

describe("askedFor", () => {
  it("drops the lead-in and keeps the lender's lines", () => {
    expect(askedFor("Requested by Some Finance Ltd: Reference 1 — Name\nReference 2 — Name")).toBe(
      "Reference 1 — Name\nReference 2 — Name",
    );
    expect(askedFor("  ")).toBeNull();
  });
});

describe("typedAnswerOf", () => {
  it("shows the text only while its PDF is the file", () => {
    expect(typedAnswerOf({ description: "x", file_url: "/api/files/documents/l/docreq-text/a.pdf?sig=1" })).toBe("x");
    expect(typedAnswerOf({ description: "x", file_url: "/api/files/documents/l/docreq/a.jpg" })).toBeNull();
  });
});
