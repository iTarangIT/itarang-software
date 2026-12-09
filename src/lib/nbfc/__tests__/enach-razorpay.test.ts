import { describe, expect, it } from "vitest";

import {
  nextMandateStatus,
  outcomeFromEvent,
  outcomeFromTokenStatus,
  razorpayFailureReason,
} from "../enach-razorpay";

const step = (current: string, event: string) =>
  nextMandateStatus(current, outcomeFromEvent(event), event);

describe("managed E-NACH status rules", () => {
  it("customer approval alone keeps the mandate in progress", () => {
    expect(step("in_progress", "payment.authorized")).toBe("in_progress");
    expect(step("in_progress", "order.paid")).toBe("in_progress");
  });

  it("only a bank-confirmed token registers the mandate", () => {
    expect(step("in_progress", "token.confirmed")).toBe("registered");
  });

  it("bank rejection after approval fails the mandate", () => {
    expect(step("in_progress", "token.rejected")).toBe("failed");
  });

  it("bank rejection/cancel/pause after registration still fails it", () => {
    expect(step("registered", "token.rejected")).toBe("failed");
    expect(step("registered", "token.cancelled")).toBe("failed");
    expect(step("registered", "token.paused")).toBe("failed");
  });

  it("late approval events never downgrade a registered mandate", () => {
    expect(step("registered", "payment.authorized")).toBeNull();
    expect(step("registered", "order.paid")).toBeNull();
    expect(step("registered", "token.confirmed")).toBeNull();
  });

  it("failed and waived are terminal", () => {
    expect(step("failed", "token.confirmed")).toBeNull();
    expect(step("skipped", "token.confirmed")).toBeNull();
  });

  it("unrelated events are ignored", () => {
    expect(outcomeFromEvent("refund.created")).toBeNull();
    expect(step("in_progress", "refund.created")).toBeNull();
  });

  it("maps fetched token status", () => {
    expect(outcomeFromTokenStatus("confirmed")).toBe("registered");
    expect(outcomeFromTokenStatus("rejected")).toBe("failed");
    expect(outcomeFromTokenStatus("initiated")).toBe("authorised");
    expect(outcomeFromTokenStatus(undefined)).toBeNull();
  });
});

describe("razorpayFailureReason", () => {
  it("uses the payment's error text", () => {
    expect(razorpayFailureReason({ error_description: "Customer cancelled" }, null, "x")).toBe("Customer cancelled");
  });
  it("falls back to the token's recurring failure reason", () => {
    expect(
      razorpayFailureReason({}, { recurring_details: { failure_reason: "Account closed" } }, "x"),
    ).toBe("Account closed");
  });
  it("never returns [object Object]", () => {
    expect(razorpayFailureReason({ error_description: { a: 1 } as unknown as string }, null, "fallback")).toBe(
      "fallback",
    );
  });
});
