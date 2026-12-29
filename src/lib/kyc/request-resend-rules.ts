/** Resending a co-borrower / document request: what the Sales Head is told. PURE. */
export type ResendKind = "coborrower" | "docs";

/** What happened to one person's message. */
export type ToldState = "sent" | "nudged" | "parked_silent" | "nudge_failed" | "failed";

export interface Told {
  name: string;
  state: ToldState;
}

export const RESEND_WAIT_MS = 60_000;

/** The kyc_event line; also what the one-minute wait is measured from. */
export const RESEND_LINE: Record<ResendKind, string> = {
  coborrower: "Co-borrower request sent again",
  docs: "Document request sent again",
};

export function resendSummary(told: Told[]): { ok: boolean; message: string } {
  const names = (states: ToldState[]) => told.filter((t) => states.includes(t.state)).map((t) => t.name).join(", ");
  const reached = names(["sent", "nudged"]);
  const waiting = names(["parked_silent"]);
  const failed = names(["nudge_failed", "failed"]);
  const parts = [
    reached && `Sent on WhatsApp to ${reached}.`,
    waiting && `${waiting} will get it when they next message iTarang on WhatsApp.`,
    failed && `WhatsApp to ${failed} failed.`,
  ].filter(Boolean);
  return { ok: !!reached, message: parts.join(" ") || "Nobody could be reached on WhatsApp for this file." };
}
