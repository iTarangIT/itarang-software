// 5 Dec (Kartik) — Dealer Verification Console: the status buckets the stat
// cards count and the status filter selects. CLIENT-SAFE and pure: the page
// counts its cards from the rows it shows, with exactly these rules, and the
// export mirrors them — so a card's number is always the number of rows you
// get when you click it.

/** Derived statuses still waiting for admin action (the "Pending Review" card). Same list as validationQueue.ts. */
export const DEALER_APP_PENDING_REVIEW = ["submitted", "pending_admin_review", "pending_sales_head", "under_review", "agreement_in_progress"] as const;

/** Sent back to the dealer and not yet resubmitted (the "Correction Requested" card). */
export const DEALER_APP_CORRECTION = ["correction_requested", "under_correction"] as const;

/** Filter values that select a whole bucket, next to the exact statuses. */
export const STATUS_GROUP = { pending: "__pending", correction: "__correction" } as const;
export type StatusGroup = (typeof STATUS_GROUP)[keyof typeof STATUS_GROUP];

export const STATUS_GROUP_LABEL: Record<StatusGroup, string> = {
    [STATUS_GROUP.pending]: "Pending review (any)",
    [STATUS_GROUP.correction]: "Correction (any)",
};

/** Does a row's derived status pass the status filter (an exact status, a bucket, or "" = all)? */
export function statusMatches(status: string | null | undefined, filter: string | null | undefined): boolean {
    const s = (status ?? "").toLowerCase();
    const f = (filter ?? "").trim();
    if (!f) return true;
    if (f === STATUS_GROUP.pending) return (DEALER_APP_PENDING_REVIEW as readonly string[]).includes(s);
    if (f === STATUS_GROUP.correction) return (DEALER_APP_CORRECTION as readonly string[]).includes(s);
    return s === f.toLowerCase();
}

export type DealerVerificationCardCounts = {
    submitted: number;
    pendingReview: number;
    approved: number;
    rejected: number;
    correctionRequested: number;
    correctionRounds: number;
};

/** The five cards, counted from the rows on screen (every filter but the status filter applied). */
export function countCards(rows: ReadonlyArray<{ status?: string | null; correctionRounds?: number | null }>): DealerVerificationCardCounts {
    const c: DealerVerificationCardCounts = { submitted: rows.length, pendingReview: 0, approved: 0, rejected: 0, correctionRequested: 0, correctionRounds: 0 };
    for (const r of rows) {
        if (statusMatches(r.status, STATUS_GROUP.pending)) c.pendingReview++;
        else if (statusMatches(r.status, "approved")) c.approved++;
        else if (statusMatches(r.status, "rejected")) c.rejected++;
        else if (statusMatches(r.status, STATUS_GROUP.correction)) {
            c.correctionRequested++;
            c.correctionRounds += Math.max(0, Number(r.correctionRounds ?? 0) || 0);
        }
    }
    return c;
}
