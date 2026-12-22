/** Pure helpers for the Trontek dealer list (view only). No I/O, so unit-tested. */

/** The status iTarang's dealer validation page shows: a decision wins, then the review step, else the form's own state. */
export function dealerStage(onboardingStatus: string | null, reviewStatus: string | null): string {
  const s = onboardingStatus ?? "";
  if (["approved", "rejected", "correction_requested"].includes(s)) return s;
  if (reviewStatus && reviewStatus !== "draft") return reviewStatus;
  return s || "draft";
}

const WORDS: Record<string, string> = {
  draft: "Being filled in",
  submitted: "With iTarang for review",
  pending_admin_review: "With iTarang for review",
  pending_sales_head: "With iTarang for review",
  under_review: "With iTarang for review",
  pending: "With iTarang for review",
  agreement_in_progress: "Agreement being signed",
  correction_requested: "Corrections asked of the dealer",
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};

/** Plain words for a stage; an unknown one is shown as it is, tidied. */
export function dealerStageWords(stage: string): string {
  return WORDS[stage] ?? stage.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}
