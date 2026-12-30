import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import PANCard from "../PANCard";

/** 30 Dec 2026: a check by number that got no answer, and a link that asked only for the Aadhaar. */
const noAnswer = {
  id: "V1",
  status: "failed",
  apiResponse: {
    message: "API error: No response received from the underlying provider.",
    data: { crossMatchFields: [{ field: "Name", leadValue: "Asha Devi", panValue: null, aadhaarValue: "Asha Devi", matchScore: null, pass: true }] },
  },
};
const html = (over: object) =>
  renderToStaticMarkup(createElement(PANCard, { leadId: "L1", leadName: "Asha Devi", panNumber: "ABCDE1234F", phone: "9000000000", existingVerification: noAnswer, ...over }));

describe("PAN card", () => {
  it("offers DigiLocker instead of the old failure", () => {
    const h = html({ link: "aadhaar_only" });
    expect(h).toContain("Verify PAN through DigiLocker");
    expect(h).toContain("Check by PAN number instead");
    expect(h).not.toContain("No response received");
    expect(h).not.toContain(">Failed<");
  });
  it("waits like the Aadhaar card once the link is sent", () => {
    const pan_link = { url: "https://crm/kyc/pan/x", sent_at: "2026-12-30T10:00:00Z", expires_at: "2026-12-31T10:00:00Z", problem: "The customer's DigiLocker is empty." };
    const h = html({ link: "own_waiting", existingVerification: { ...noAnswer, apiRequest: { pan_link } } });
    expect(h).toContain("Awaiting Consent");
    expect(h).toContain("Share on WhatsApp");
    expect(h).toContain("DigiLocker is empty");
    expect(h).toContain("Send a new PAN link");
    expect(h).not.toContain("No response received");
  });
  it("shows the DigiLocker result", () => {
    const h = html({
      link: "from_digilocker",
      existingVerification: { id: "V1", status: "success", apiResponse: { message: "PAN verified. Name: ASHA DEVI", data: { crossMatchFields: [{ field: "Name", leadValue: "Asha Devi", panValue: "ASHA DEVI", aadhaarValue: null, matchScore: 100, pass: true }] } } },
    });
    expect(h).toContain("Verified");
    expect(h).toContain("PAN verified. Name: ASHA DEVI");
  });
});
