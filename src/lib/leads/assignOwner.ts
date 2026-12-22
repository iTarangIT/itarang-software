// The single owner-assignment writer for dealer_leads.
//
// Extracted verbatim from POST /api/admin/leads/bulk's reassign branch when the
// NeoDove push became a second caller of the same sequence. That sequence is not
// one UPDATE — it is five coupled writes (current_owner_id, a COALESCE'd
// originator_id, assigned_at, updated_at, and a writeTouchpoint that may also
// lift lead_status) — and which of them run depends on the TARGET'S ROLE and the
// lead's current position in the BRD §0.7 lifecycle.
//
// Two copies of that would drift, and the drift would be invisible: a copy that
// forgets originator_id still assigns the lead correctly and still shows up on
// the right queue, while silently breaking originator attribution (which is what
// reactivation routes a revived lead back to) for months before anyone notices.
//
// WHY THE STATUS LIFT IS NOT OPTIONAL. Every workspace queue filters on
// lead_status: /inside-sales "My Open Leads" needs `lead_status IN
// (OPEN_STATUSES)` and "Unassigned (Claim)" needs `current_owner_id IS NULL`.
// A lead given an owner but left at lead_status = NULL therefore satisfies
// NEITHER and lands on nobody's page — the exact bug E-140 was written to
// repair. Manual-upload and scraped leads start life at NULL on purpose (so the
// AI dialer can cold-dial them, see ai-dialer/exclusionFilter), so this is the
// common case, not an edge case. Assigning such a lead must LIFT it into the
// pipeline, not just swap the owner.
//
// NOTE the asymmetry that follows from that: only the `asm` and
// `inside_sales_rep` branches lift the status, because only those two roles have
// a workspace queue to lift into. Any other role takes the plain-swap branch and
// leaves a NULL-status lead invisible. Callers that let a human pick the target
// must therefore constrain the role list themselves — see NEODOVE_ASSIGNEE_ROLES
// in src/lib/neodove/roles.ts for the precedent.

import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { writeTouchpoint } from "@/lib/touchpoints/write";
import { markSalesReady } from "@/lib/leads/salesReady";
import type { TouchpointType } from "@/lib/lifecycle/touchpointTypes";
import { checkStatusMove } from "@/lib/lifecycle/statusRules";
import { handBackRefusal, isHandBack, releaseAsm, releaseNote } from "@/lib/leads/asmHandBack";
import {
    canTransition,
    isOpen,
    isTerminal,
    type LeadStatus,
} from "@/lib/lifecycle/transitions";

/**
 * E-295 — swap the owner and return who held the lead BEFORE, in one
 * statement. The CTE locks the row so a concurrent assign cannot slip between
 * the read and the write and leave the touchpoint recording a hop that never
 * happened. `extra` carries the branch-specific SET fragments (asm_id,
 * pre_transfer_status, originator_id).
 */
async function swapOwner(
    leadId: string,
    toOwnerId: string,
    extra: ReturnType<typeof sql> = sql``,
): Promise<string | null> {
    const rows = await db.execute<{ from_owner_id: string | null }>(sql`
        WITH prev AS (
            SELECT id, current_owner_id FROM dealer_leads
             WHERE id = ${leadId} FOR UPDATE
        )
        UPDATE dealer_leads dl
           SET current_owner_id = ${toOwnerId},
               assigned_at = NOW(), updated_at = NOW()
               ${extra}
          FROM prev
         WHERE dl.id = prev.id
        RETURNING prev.current_owner_id AS from_owner_id
    `);
    return rows[0]?.from_owner_id ?? null;
}

export type AssignTarget = {
    /** users.id::text — dealer_leads.current_owner_id is text, users.id is uuid. */
    id: string;
    name: string | null;
    role: string | null;
};

export type ResolveAssignTargetResult =
    | { ok: true; target: AssignTarget }
    | { ok: false; status: 400 | 404; message: string };

/**
 * Resolve and validate an assignment target: exists, is active, and carries a
 * role. Lifted from bulk/route.ts so every caller rejects a dead user the same
 * way rather than assigning leads into a void.
 */
export async function resolveAssignTarget(
    userId: string,
): Promise<ResolveAssignTargetResult> {
    const targets = await db.execute<{
        id: string;
        name: string | null;
        is_active: boolean | null;
        role: string | null;
    }>(sql`
        SELECT id::text AS id, name, is_active, role FROM users
        WHERE id::text = ${userId} LIMIT 1
    `);
    if (!targets[0]) {
        return { ok: false, status: 404, message: "Target user not found." };
    }
    if (targets[0].is_active === false) {
        return { ok: false, status: 400, message: "Target user is inactive." };
    }
    // 22 Dec 2026: a Trontek sales executive without a CRM login cannot work a lead.
    if ((targets[0].role ?? "").toLowerCase() === "trontek_executive") {
        return {
            ok: false,
            status: 400,
            message: `${targets[0].name ?? "This Trontek executive"} has no CRM login yet. Create one on the Trontek team page first.`,
        };
    }
    return {
        ok: true,
        target: {
            id: targets[0].id,
            name: targets[0].name,
            role: targets[0].role,
        },
    };
}

// Which branch ran — for the caller's aggregate counts and for logging. A
// blocked status transition falls through to the plain swap rather than
// aborting, so the lead still changes hands and still gets an audit row. The
// refusals are "handback_blocked" (ID 121): a lead Awaiting field visit is
// not handed to an ISR / partner while the ASM has a visit booked; and
// "asm_blocked" (ID 179): a Won lead is never given to an ASM — the same rule
// that hides a manager's Transfer to ASM on Won. Nothing is written and
// `blockedReason` says why.
export type AssignPath =
    | "asm_swap"
    | "asm_lift"
    | "rep_lift"
    | "transfer_undo"
    | "owner_swap"
    | "handback_blocked"
    | "asm_blocked";

/** ID 179: shown when a reassign tries to give a Won lead to an ASM. */
export const WON_TO_ASM_REFUSED =
    "This lead is Won — the deal is closed, so it can't be given to an ASM. Reassign it to an inside sales rep if the owner must change.";

/**
 * ID 179 — the one rule every reassign path asks (Leads page bulk, lead-page
 * team reassign, escalation reassign, NeoDove): a Won lead is never handed to
 * an ASM. Returns the sentence to show, or null when the move is fine. Pure.
 */
export function wonToAsmRefusal(leadStatus: string | null | undefined, targetRole: string | null | undefined): string | null {
    return leadStatus === "Won" && targetRole === "asm" ? WON_TO_ASM_REFUSED : null;
}

/** Thrown inside a transaction when wonToAsmRefusal says no; withErrorHandler answers 409. */
export class WonToAsmError extends Error {
    readonly status = 409;
    constructor(message: string = WON_TO_ASM_REFUSED) {
        super(message);
        this.name = "WonToAsmError";
    }
}

/**
 * ID 77.5 — the status a Transferred_to_ASM lead goes back to when it is handed
 * to an ISR / partner instead: where it was before the transfer, when that was
 * an open working stage, else Assigned_Not_Contacted. Pure; exported for tests.
 */
export function statusBeforeTransfer(preTransfer: string | null): LeadStatus {
    if (
        preTransfer &&
        isOpen(preTransfer as LeadStatus) &&
        preTransfer !== "Transferred_to_ASM" &&
        preTransfer !== "Won" &&
        preTransfer !== "New_Unassigned"
    ) {
        return preTransfer as LeadStatus;
    }
    return "Assigned_Not_Contacted";
}

export type AssignOutcome = {
    assigned: boolean;
    path: AssignPath;
    /** Non-null only when this call changed lead_status. */
    statusLiftedTo: LeadStatus | null;
    /** paths "handback_blocked" (ID 121) and "asm_blocked" (ID 179) only: the sentence to show. */
    blockedReason?: string;
};

export type AssignLeadOwnerInput = {
    leadId: string;
    /**
     * The lead's status BEFORE this call. Passed in rather than re-read: the
     * bulk path already has it from one batch SELECT, and re-reading per lead
     * would add a round trip per row to a 5000-row loop.
     */
    fromStatus: LeadStatus | null;
    target: AssignTarget;
    /** null = the system (D8: assigned after an AI call). */
    actorId: string | null;
    actorRole: string | null | undefined;
    remarks: string;
    /**
     * Timeline entry type for the non-ASM branches. Defaults to
     * "ownership_transfer" so the bulk route's behaviour is unchanged; the
     * NeoDove push passes "lead_assigned". ASM branches always use
     * "asm_transfer" — that is what the ASM timeline reads.
     */
    touchpointType?: TouchpointType;
    externalSystem?: string | null;
};

/**
 * Assign ONE lead to ONE user, lifting its lifecycle status when the target's
 * role has a queue to lift it into.
 *
 * Callers that already own an outer transaction are not supported: writeTouchpoint
 * opens its own, and the UPDATE below deliberately commits separately so a
 * touchpoint failure cannot roll back an assignment that already happened on a
 * path (NeoDove) whose network side effect is unrollbackable anyway.
 */
export async function assignLeadOwner(
    input: AssignLeadOwnerInput,
): Promise<AssignOutcome> {
    const outcome = await assignOwner(input);
    // ID 82: giving a lead an owner is a Sales-ready event when nothing made it
    // sales-ready before (first event wins, so this is a no-op otherwise) — a
    // bulk-assigned or NeoDove-pushed lead used to have an owner and no
    // Sales-ready date, so it never counted and, once released, never came
    // back to Ready to assign. After the assignment has committed; never throws.
    if (outcome.assigned) {
        await markSalesReady(db, { leadId: input.leadId, reason: "admin_assigned", actorId: input.actorId });
    }
    return outcome;
}

async function assignOwner(input: AssignLeadOwnerInput): Promise<AssignOutcome> {
    const {
        leadId,
        fromStatus,
        target,
        actorId,
        actorRole,
        remarks,
        externalSystem = null,
    } = input;
    const touchpointType = input.touchpointType ?? "ownership_transfer";

    // A lead is "in the BRD pipeline" only once it carries a real lifecycle
    // status. NULL / legacy statuses belong to no workspace queue.
    const inPipeline = !!fromStatus && (isOpen(fromStatus) || isTerminal(fromStatus));

    // ── ASM target: mirror the inside-sales "transfer to ASM" flow.
    //
    // BRD §0.7's transition map only allows Transferred_to_ASM from
    // Under_Discussion / Commercials_Explained / Commercials_Finalised — an
    // engagement-first rule for inside-sales reps. Admin bulk reassign is the
    // BRD §0.12 documented exception to that (e.g. a CEO "Recommend Reassign"
    // after an escalation must be actionable while the lead is still
    // Assigned_Not_Contacted). The required reason text is the audit trail, and
    // pre_transfer_status is stamped so the original state can be restored if
    // the transfer is later rejected.
    if (target.role === "asm") {
        if (fromStatus === "Transferred_to_ASM") {
            // Already an ASM lead — just swap which ASM owns it.
            const fromOwnerId = await swapOwner(
                leadId,
                target.id,
                sql`, asm_id = ${target.id}`,
            );
            // ID 221 (Kartik, 3 Nov): the booked visit moves with the lead to the
            // new ASM (the same rule as reassign.ts moveFieldVisits).
            await db.execute(sql`
                UPDATE lead_visits SET asm_id = ${target.id}, updated_at = NOW()
                 WHERE dealer_lead_id = ${leadId}
                   AND visit_status IN ('scheduled', 'pending_scheduling')
                   AND asm_id IS DISTINCT FROM ${target.id}
            `);
            await writeTouchpoint({
                dealerLeadId: leadId,
                touchpointType: "asm_transfer",
                performedBy: actorId,
                remarks,
                externalSystem,
                fromOwnerId,
                toOwnerId: target.id,
            });
            return { assigned: true, path: "asm_swap", statusLiftedTo: null };
        }
        // ID 179: a Won lead is closed business — a manager's Transfer to ASM is
        // hidden on it, so a reassign (Leads page, lead page, escalation) must
        // not hand it to an ASM by the back door either. Nothing is written.
        const wonRefusal = wonToAsmRefusal(fromStatus, target.role);
        if (wonRefusal) {
            return { assigned: false, path: "asm_blocked", statusLiftedTo: null, blockedReason: wonRefusal };
        }
        // Ask the S3 guard BEFORE the owner swap, with the same question
        // writeTouchpoint will ask after it. swapOwner commits on its own, so a
        // move the guard refuses (a Won lead: open, but past transfer) used to
        // leave the new owner in place and then fail with a 409 and no
        // touchpoint. (Won never gets here — refused above, ID 179.)
        const canLift = checkStatusMove({
            from: fromStatus,
            to: "Transferred_to_ASM",
            event: "transfer",
        }).ok;
        if (canLift) {
            // Open lead — or a not-yet-in-pipeline manual / scraped lead
            // (NULL / legacy status) — admin override flip to Transferred_to_ASM
            // so it lands on the ASM's queue.
            const fromOwnerId = await swapOwner(
                leadId,
                target.id,
                sql`, pre_transfer_status = dl.lead_status, asm_id = ${target.id}`,
            );
            await writeTouchpoint({
                dealerLeadId: leadId,
                touchpointType: "asm_transfer",
                performedBy: actorId,
                remarks,
                externalSystem,
                fromOwnerId,
                toOwnerId: target.id,
                statusChange: {
                    from: fromStatus ?? "New_Unassigned",
                    to: "Transferred_to_ASM",
                    event: "transfer",
                },
            });
            return {
                assigned: true,
                path: "asm_lift",
                statusLiftedTo: "Transferred_to_ASM",
            };
        }
        // Terminal lead (Converted / Lost) — leave lead_status alone and fall
        // through to the plain ownership swap below, which still records the
        // audit touchpoint (no silent reactivation).
    }

    // ── Inside Sales Rep target: lift an unassigned lead into the rep's
    // "active" queue by promoting New_Unassigned → Assigned_Not_Contacted
    // (matches /api/inside-sales/lead/[id]/claim).
    //
    // `partner` works the same queue shape (/partner/leads) and takes the same
    // lift; without it a lead handed to the partner would keep a NULL status and
    // land on nobody's page (the E-140 trap documented in neodove/roles.ts).
    if (
        (target.role === "inside_sales_rep" || target.role === "partner") &&
        (fromStatus === "New_Unassigned" || !inPipeline)
    ) {
        // New_Unassigned → Assigned_Not_Contacted is a guarded BRD transition;
        // a not-yet-in-pipeline lead (NULL / legacy status) is an admin lift-in
        // (§0.12) with no prior state to validate.
        const transition =
            fromStatus === "New_Unassigned"
                ? canTransition("New_Unassigned", "Assigned_Not_Contacted", {
                      // canTransition takes `actorRole?: string` — a null role
                      // must arrive as undefined, not null.
                      actorRole: actorRole ?? undefined,
                  })
                : { ok: true as const };
        if (transition.ok) {
            const fromOwnerId = await swapOwner(
                leadId,
                target.id,
                sql`, originator_id = COALESCE(dl.originator_id, ${target.id})`,
            );
            await writeTouchpoint({
                dealerLeadId: leadId,
                touchpointType,
                performedBy: actorId,
                remarks,
                externalSystem,
                fromOwnerId,
                toOwnerId: target.id,
                statusChange: {
                    from: fromStatus ?? "New_Unassigned",
                    to: "Assigned_Not_Contacted",
                },
            });
            return {
                assigned: true,
                path: "rep_lift",
                statusLiftedTo: "Assigned_Not_Contacted",
            };
        }
        // Transition refused — fall through to the plain swap so the lead still
        // changes hands and still gets an audit row.
    }

    // ── ID 77.5: an ISR / partner taking a lead that is Awaiting field visit
    // (Transferred_to_ASM). Left as it was, the lead would sit on the rep's
    // queue in a status only an ASM visit can end. Restore the pre-transfer
    // stage (fallback Assigned_Not_Contacted) and clear pre_transfer_status —
    // owner swap and status move in ONE transaction, the move as a
    // `correction` (the only event that may leave Transferred_to_ASM without a
    // visit). Reassignment is not work: the idle clock is left alone.
    //
    // ID 121: refused while the ASM has a visit booked for today or later
    // (asmHandBack.ts); otherwise the ASM is unlinked and the open visits are
    // closed, in the same transaction.
    if (isHandBack(fromStatus, target.role)) {
        const result = await db.transaction(async (tx) => {
            const locked = (await tx.execute<{ lead_status: string | null }>(sql`
                SELECT lead_status FROM dealer_leads WHERE id = ${leadId} FOR UPDATE
            `)) as unknown as Array<{ lead_status: string | null }>;
            if (locked[0]?.lead_status === "Transferred_to_ASM") {
                const refusal = await handBackRefusal(tx, leadId);
                if (refusal) return { blocked: refusal } as const;
            }
            const rows = (await tx.execute<{
                from_owner_id: string | null;
                pre_transfer_status: string | null;
                lead_status: string | null;
            }>(sql`
                WITH prev AS (
                    SELECT id, current_owner_id, pre_transfer_status, lead_status
                      FROM dealer_leads
                     WHERE id = ${leadId} FOR UPDATE
                )
                UPDATE dealer_leads dl
                   SET current_owner_id = ${target.id},
                       assigned_at = NOW(), updated_at = NOW(),
                       originator_id = COALESCE(dl.originator_id, ${target.id}),
                       pre_transfer_status = CASE
                           WHEN prev.lead_status = 'Transferred_to_ASM' THEN NULL
                           ELSE dl.pre_transfer_status END
                  FROM prev
                 WHERE dl.id = prev.id
                RETURNING prev.current_owner_id AS from_owner_id,
                          prev.pre_transfer_status AS pre_transfer_status,
                          prev.lead_status AS lead_status
            `)) as unknown as Array<{
                from_owner_id: string | null;
                pre_transfer_status: string | null;
                lead_status: string | null;
            }>;
            const prev = rows[0];
            // The lead moved on between the caller's read and this lock (a
            // visit landed): just record the hop, no status move.
            const stillTransferred = prev?.lead_status === "Transferred_to_ASM";
            const to = statusBeforeTransfer(prev?.pre_transfer_status ?? null);
            const closedVisits = stillTransferred
                ? await releaseAsm(tx, leadId, `Closed: lead handed back to ${target.name ?? "an inside-sales rep"}`)
                : 0;
            await writeTouchpoint(
                {
                    dealerLeadId: leadId,
                    touchpointType,
                    performedBy: actorId,
                    remarks,
                    externalSystem,
                    fromOwnerId: prev?.from_owner_id ?? null,
                    toOwnerId: target.id,
                    countsAsWork: false,
                    ...(stillTransferred
                        ? {
                              statusChange: {
                                  from: "Transferred_to_ASM" as LeadStatus,
                                  to,
                                  event: "correction" as const,
                                  reasonNotes: `Reassigned to ${target.name ?? "an inside-sales rep"} before the field visit; back to the pre-transfer stage. ${releaseNote(closedVisits)}`,
                              },
                          }
                        : {}),
                },
                { tx },
            );
            return { restored: stillTransferred ? to : null } as const;
        });
        if ("blocked" in result) {
            return { assigned: false, path: "handback_blocked", statusLiftedTo: null, blockedReason: result.blocked };
        }
        return {
            assigned: true,
            path: result.restored ? "transfer_undo" : "owner_swap",
            statusLiftedTo: result.restored,
        };
    }

    // ── Default: plain ownership swap (other roles, terminal leads, or any
    // case where the role-specific status flip was skipped).
    const fromOwnerId = await swapOwner(leadId, target.id);
    await writeTouchpoint({
        dealerLeadId: leadId,
        touchpointType,
        performedBy: actorId,
        remarks,
        externalSystem,
        fromOwnerId,
        toOwnerId: target.id,
    });
    return { assigned: true, path: "owner_swap", statusLiftedTo: null };
}
