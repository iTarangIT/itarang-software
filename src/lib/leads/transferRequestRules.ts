/**
 * E-402 — lead transfer requests: the pure rules. No DB, no React; the store,
 * the routes and the page all import from here so "who may decide" is written
 * once.
 *
 * The situation: an ASM planning his PJP wants a dealer whose lead someone
 * else owns (another ASM, an ISR). He cannot claim it — claiming is for
 * UNOWNED leads only — so he asks. The ask goes to the current owner and to
 * the Sales Head / Partner / CEO; any of them approves (the lead is
 * reassigned to him) or declines. He then adds the dealer to his plan himself.
 */

export type TransferRequestStatus = "pending" | "approved" | "declined" | "cancelled";
export type TransferDecision = "approve" | "decline" | "cancel";

/** Roles that may decide ANY request (the owner and the owner's manager may decide their own). */
export const TRANSFER_REQUEST_DECIDER_ROLES = ["sales_head", "partner", "ceo", "admin"] as const;
/** Roles that may ask. */
export const TRANSFER_REQUEST_ASK_ROLES = ["asm", "inside_sales_rep"] as const;
/** Besides the owner, who is told about a new request. */
export const TRANSFER_REQUEST_NOTIFY_ROLES = ["sales_head", "partner", "ceo"] as const;

export const TRANSFER_NOTE_MAX = 500;
export const DECISION_NOTE_MAX = 500;

export type RequestLike = {
    requested_by: string;
    from_owner_id: string | null;
    status: TransferRequestStatus;
};

export type Person = { id: string; role: string | null | undefined };

export type DeciderKind = "owner" | "manager" | "role";

const lower = (r: string | null | undefined) => (r ?? "").toLowerCase();

/** Why this person may decide the request — or null when they may not. */
export function deciderKind(user: Person, req: RequestLike, teamMemberIds: readonly string[] = []): DeciderKind | null {
    if (req.from_owner_id && req.from_owner_id === user.id) return "owner";
    if ((TRANSFER_REQUEST_DECIDER_ROLES as readonly string[]).includes(lower(user.role))) return "role";
    if (req.from_owner_id && teamMemberIds.includes(req.from_owner_id)) return "manager";
    return null;
}

export function canDecide(user: Person, req: RequestLike, teamMemberIds: readonly string[] = []): boolean {
    return req.status === "pending" && deciderKind(user, req, teamMemberIds) !== null;
}

/** Only the person who asked may withdraw it, and only while it is open. */
export function canCancel(user: Person, req: RequestLike): boolean {
    return req.status === "pending" && req.requested_by === user.id;
}

export function canAsk(user: Person): boolean {
    return (TRANSFER_REQUEST_ASK_ROLES as readonly string[]).includes(lower(user.role));
}

export type LeadForRequest = {
    current_owner_id: string | null;
    asm_id: string | null;
    lead_status: string | null;
    is_active: boolean | null;
};

/**
 * Why a request cannot be raised for this lead — or null when it can.
 * Mirrors the groups of the PJP dealer search: own / field-linked leads are
 * already plannable, unowned ones are claimed, closed ones are off the table.
 */
export function requestRefusal(lead: LeadForRequest | null | undefined, userId: string): string | null {
    if (!lead) return "Lead not found.";
    if (lead.is_active === false) return "This lead is inactive.";
    if (lead.lead_status === "Converted" || lead.lead_status === "Lost") return "This lead is closed.";
    if (lead.current_owner_id === userId) return "This lead is already yours — add it directly.";
    if (lead.asm_id === userId) return "You are already the field ASM on this lead — add it directly.";
    if (!lead.current_owner_id) return "Nobody owns this lead — claim it from the plan instead.";
    return null;
}

/** The reason written on the ownership_transfer touchpoint (reassignLead needs ≥ 20 chars). */
export function approvalReason(input: { deciderName: string | null | undefined; deciderKind: DeciderKind; requesterNote?: string | null; source?: string | null }): string {
    const who = (input.deciderName ?? "").trim() || "the approver";
    const how = input.deciderKind === "owner" ? "the lead's owner" : input.deciderKind === "manager" ? "the owner's manager" : "management";
    const why = input.requesterNote?.trim() ? ` Requester's note: ${input.requesterNote.trim()}` : "";
    const from = input.source === "pjp" ? " (asked from the PJP plan)" : "";
    return `Transfer request approved by ${who} as ${how}${from}.${why}`;
}

export const STATUS_LABEL: Record<TransferRequestStatus, string> = {
    pending: "Waiting",
    approved: "Approved",
    declined: "Declined",
    cancelled: "Withdrawn",
};
