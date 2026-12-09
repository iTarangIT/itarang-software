/**
 * Managed ("iTarang Razorpay") E-NACH — pure state rules shared by the Razorpay
 * webhook (/api/payments/razorpay/emandate-webhook) and the Checkout confirm
 * route (/api/nbfc/enach/[leadId]/confirm). No I/O.
 *
 * The customer approving in Razorpay Checkout (payment.authorized / order.paid)
 * does NOT mean the mandate is live: the bank confirms or rejects the token
 * afterwards. Only a confirmed token makes the mandate `registered`; until then
 * it stays `in_progress`. A bank rejection / cancellation / pause after
 * registration still moves it to `failed`, so the disbursal gate closes again.
 */
import type { EnachState } from "@/lib/nbfc/enach";

export type MandateOutcome = "registered" | "failed" | "authorised";

/** Razorpay webhook event → what it says about the mandate (null = not ours). */
export function outcomeFromEvent(event: string): MandateOutcome | null {
  switch (event) {
    case "token.confirmed":
      return "registered";
    case "token.rejected":
    case "token.cancelled":
    case "token.paused":
    case "payment.failed":
      return "failed";
    case "payment.authorized":
    case "order.paid":
      return "authorised";
    default:
      return null;
  }
}

/** Token `recurring_details.status` (fetched from Razorpay) → outcome. */
export function outcomeFromTokenStatus(status: unknown): MandateOutcome | null {
  const s = typeof status === "string" ? status.toLowerCase() : "";
  if (s === "confirmed") return "registered";
  if (s === "rejected" || s === "cancelled" || s === "paused") return "failed";
  if (s === "initiated") return "authorised";
  return null;
}

const BANK_SIDE_FAILURES = new Set(["token.rejected", "token.cancelled", "token.paused"]);

/**
 * Next canonical status for a mandate row, or null to leave it unchanged.
 *   failed      → terminal (a retry is a new row / new order).
 *   registered  → only a bank-side token rejection/cancel/pause moves it (to failed).
 *   otherwise   → registered / failed as reported; "authorised" stays in_progress.
 */
export function nextMandateStatus(
  current: string | null | undefined,
  outcome: MandateOutcome | null,
  event?: string,
): EnachState | null {
  if (!outcome) return null;
  if (current === "failed" || current === "skipped") return null;
  if (current === "registered") {
    return outcome === "failed" && (!event || BANK_SIDE_FAILURES.has(event)) ? "failed" : null;
  }
  if (outcome === "registered") return "registered";
  if (outcome === "failed") return "failed";
  return "in_progress";
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Human-readable failure reason from a Razorpay payment and/or token entity. */
export function razorpayFailureReason(
  payment: Record<string, unknown> | null | undefined,
  token: Record<string, unknown> | null | undefined,
  fallback: string,
): string {
  const recurring = (token?.recurring_details ?? null) as Record<string, unknown> | null;
  return (
    str(payment?.error_description) ??
    str(recurring?.failure_reason) ??
    str(token?.error_description) ??
    str(payment?.error_reason) ??
    fallback
  );
}
