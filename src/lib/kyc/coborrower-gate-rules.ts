/**
 * When the co-borrower policy holds back a KYC approval (2 Jan 2027). Pure.
 *
 * A female applicant (or one under 18 / over 55) needs a co-borrower. The file
 * is approved only once the dealer has filled in the co-borrower's details,
 * uploaded the documents and submitted them.
 */
export type CoBorrowerOnFile = {
    /** The dealer pressed Submit on the co-borrower step. */
    submitted: boolean;
    hasDetails: boolean;
    documentCount: number;
    /** A request for this co-borrower has been sent and is still open. */
    requestOpen: boolean;
};

export type CoBorrowerGate =
    | { action: "pass" }
    /** Nobody has been asked yet: send the request now. */
    | { action: "request" }
    | { action: "wait"; message: string };

export function decideCoBorrowerGate(
    policyRequired: boolean,
    coBorrower: CoBorrowerOnFile | null,
): CoBorrowerGate {
    if (!policyRequired) return { action: "pass" };
    if (!coBorrower) return { action: "request" };
    if (!coBorrower.submitted) {
        return coBorrower.requestOpen
            ? { action: "wait", message: "Waiting for the dealer to submit the co-borrower's details and documents" }
            : { action: "request" };
    }
    if (!coBorrower.hasDetails) {
        return { action: "wait", message: "The co-borrower's name or phone number is missing" };
    }
    if (coBorrower.documentCount === 0) {
        return { action: "wait", message: "No co-borrower documents have been uploaded" };
    }
    return { action: "pass" };
}
