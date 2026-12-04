/**
 * E-402 — lead transfer requests: the store.
 *
 * Raw SQL behind a 60-s probe (the E-344/E-401 family): on a database without
 * the table the PJP search simply has no "owned by someone else" group and the
 * routes answer 503 not_configured. The rules (who may ask / decide) live in
 * transferRequestRules.ts; approving runs the ordinary reassignLead so the
 * ownership_transfer touchpoint, the hand-back rules and the visit move are
 * exactly what a manual reassign does. Every state change writes audit_logs
 * (entity_type lead_transfer_request).
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { generateId } from "@/lib/api-utils";
import { getTeamMemberIds } from "@/lib/users/team";
import { ReassignError, reassignLead } from "@/lib/leads/reassign";
import { leadHrefFor, notifyPreviousOwners } from "@/lib/leads/newOwnerNotice";
import { emit } from "@/lib/notifications/emit";
import { adminParty } from "@/lib/notifications/provenance";
import {
    TRANSFER_REQUEST_DECIDER_ROLES,
    TRANSFER_REQUEST_NOTIFY_ROLES,
    approvalReason,
    canAsk,
    canCancel,
    deciderKind,
    requestRefusal,
    type TransferDecision,
    type TransferRequestStatus,
} from "@/lib/leads/transferRequestRules";

type Q = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> };
const rowsOf = <T>(r: unknown): T[] => (Array.isArray(r) ? (r as T[]) : ((r as { rows?: T[] })?.rows ?? []));

let probe: { at: number; ok: boolean } | null = null;
export async function hasTransferRequests(): Promise<boolean> {
    if (probe && Date.now() - probe.at < 60_000) return probe.ok;
    let ok = false;
    try {
        const r = rowsOf<{ ok: boolean }>(await db.execute(sql`SELECT to_regclass('public.lead_transfer_requests') IS NOT NULL AS ok`));
        ok = Boolean(r[0]?.ok);
    } catch {
        ok = false;
    }
    probe = { at: Date.now(), ok };
    return ok;
}

export class TransferRequestError extends Error {
    constructor(
        readonly code: "not_configured" | "forbidden" | "refused" | "not_found" | "not_pending" | "reassign",
        message: string,
        readonly status: 400 | 403 | 404 | 409 | 503,
    ) {
        super(message);
    }
}

export type SessionUser = { id: string; role: string | null | undefined; name?: string | null; email?: string | null };

export type TransferRequestRow = {
    id: string;
    lead_id: string;
    requested_by: string;
    requested_by_name: string | null;
    requested_by_role: string | null;
    from_owner_id: string | null;
    from_owner_name: string | null;
    from_owner_role: string | null;
    status: TransferRequestStatus;
    note: string | null;
    context: { source?: string; planned_date?: string | null; purpose?: string | null } | null;
    decided_by: string | null;
    decided_by_name: string | null;
    decided_at: string | null;
    decision_note: string | null;
    created_at: string;
    dealer_name: string | null;
    city: string | null;
    /** The lead's owner NOW (may differ from from_owner_id once decided). */
    current_owner_id: string | null;
    /** Filled by listTransferRequests for the viewer. */
    can_decide?: boolean;
    can_cancel?: boolean;
};

const SELECT = sql`
    SELECT r.id::text AS id, r.lead_id, r.requested_by::text AS requested_by, ru.name AS requested_by_name, ru.role AS requested_by_role,
           r.from_owner_id::text AS from_owner_id, ou.name AS from_owner_name, ou.role AS from_owner_role,
           r.status, r.note, r.context, r.decided_by::text AS decided_by, du.name AS decided_by_name,
           r.decided_at::text AS decided_at, r.decision_note, r.created_at::text AS created_at,
           COALESCE(NULLIF(dl.shop_name, ''), dl.dealer_name) AS dealer_name, dl.city, dl.current_owner_id::text AS current_owner_id
      FROM lead_transfer_requests r
      LEFT JOIN dealer_leads dl ON dl.id = r.lead_id
      LEFT JOIN users ru ON ru.id = r.requested_by
      LEFT JOIN users ou ON ou.id = r.from_owner_id
      LEFT JOIN users du ON du.id = r.decided_by
`;

async function loadRequest(q: Q, id: string, forUpdate = false): Promise<TransferRequestRow | null> {
    const r = rowsOf<TransferRequestRow>(await q.execute(sql`${SELECT} WHERE r.id = ${id}::uuid ${forUpdate ? sql`FOR UPDATE OF r` : sql``}`));
    return r[0] ?? null;
}

async function audit(q: Q, a: { entityId: string; action: string; actorId: string | null; old?: unknown; new?: unknown; changes?: Record<string, unknown> }) {
    const id = await generateId("AUDIT");
    await q.execute(sql`
        INSERT INTO audit_logs (id, entity_type, entity_id, action, performed_by, old_data, new_data, changes)
        VALUES (${id}, 'lead_transfer_request', ${a.entityId}, ${a.action}, ${a.actorId}::uuid,
                ${a.old === undefined ? null : JSON.stringify(a.old)}::jsonb,
                ${a.new === undefined ? null : JSON.stringify(a.new)}::jsonb,
                ${JSON.stringify(a.changes ?? {})}::jsonb)
    `);
}

const personName = (u: SessionUser) => (u.name ?? "").trim() || (u.email ?? "").trim() || "A colleague";
const label = (r: { dealer_name: string | null; city: string | null }) => `${r.dealer_name ?? "a lead"}${r.city ? ` (${r.city})` : ""}`;

// ---------------------------------------------------------------------------
// Ask
// ---------------------------------------------------------------------------

export async function createTransferRequest(input: {
    user: SessionUser;
    leadId: string;
    note?: string | null;
    context?: { source: "pjp" | "crm" | "whatsapp"; planned_date?: string | null; purpose?: string | null };
}): Promise<{ request: TransferRequestRow; created: boolean }> {
    if (!(await hasTransferRequests())) throw new TransferRequestError("not_configured", "Transfer requests are not set up on this server yet (E-402).", 503);
    if (!canAsk(input.user)) throw new TransferRequestError("forbidden", "Only an ASM or an ISR can ask for a lead.", 403);

    const lead = rowsOf<{ current_owner_id: string | null; asm_id: string | null; lead_status: string | null; is_active: boolean | null; dealer_name: string | null; city: string | null }>(
        await db.execute(sql`
            SELECT current_owner_id::text AS current_owner_id, asm_id::text AS asm_id, lead_status, is_active,
                   COALESCE(NULLIF(shop_name, ''), dealer_name) AS dealer_name, city
              FROM dealer_leads WHERE id = ${input.leadId} LIMIT 1
        `),
    )[0];
    const refusal = requestRefusal(lead, input.user.id);
    if (refusal) throw new TransferRequestError(lead ? "refused" : "not_found", refusal, lead ? 409 : 404);

    const note = input.note?.trim() || null;
    const context = input.context ?? { source: "crm" as const };
    const inserted = rowsOf<{ id: string }>(
        await db.execute(sql`
            INSERT INTO lead_transfer_requests (lead_id, requested_by, from_owner_id, note, context)
            VALUES (${input.leadId}, ${input.user.id}::uuid, ${lead!.current_owner_id}::uuid, ${note}, ${JSON.stringify(context)}::jsonb)
            ON CONFLICT (lead_id, requested_by) WHERE status = 'pending' DO NOTHING
            RETURNING id::text AS id
        `),
    )[0];
    if (!inserted) {
        const existing = rowsOf<TransferRequestRow>(
            await db.execute(sql`${SELECT} WHERE r.lead_id = ${input.leadId} AND r.requested_by = ${input.user.id}::uuid AND r.status = 'pending' LIMIT 1`),
        )[0];
        if (!existing) throw new TransferRequestError("refused", "Could not record the request. Try again.", 409);
        return { request: existing, created: false };
    }
    const request = (await loadRequest(db as unknown as Q, inserted.id))!;
    await audit(db as unknown as Q, { entityId: request.id, actorId: input.user.id, action: "transfer_requested", new: { lead_id: input.leadId, from_owner_id: lead!.current_owner_id, note, context } });
    await notifyRequested(request, input.user).catch((e) => console.error("[transfer-request] notify failed:", e));
    return { request, created: true };
}

async function notifyRequested(r: TransferRequestRow, requester: SessionUser): Promise<void> {
    const who = personName(requester);
    const roleWord = (requester.role ?? "").toLowerCase() === "asm" ? "ASM" : "ISR";
    const when = r.context?.planned_date ? ` for a visit on ${r.context.planned_date}` : "";
    const why = r.note ? ` Note: ${r.note}` : "";
    const decide = `/leads/transfer-requests`;
    const actions = [
        { label: "Approve", endpoint: `/api/leads/transfer-requests/${r.id}`, method: "POST" as const, body: { action: "approve" }, variant: "primary" as const, successLabel: "Transferred", confirm: `Transfer ${label(r)} to ${who}?` },
        { label: "Decline", endpoint: `/api/leads/transfer-requests/${r.id}`, method: "POST" as const, body: { action: "decline" }, variant: "danger" as const, successLabel: "Declined" },
    ];
    const to = [] as Parameters<typeof emit>[0]["to"];
    if (r.from_owner_id) {
        to.push({
            audience: { kind: "user", userId: r.from_owner_id },
            as: adminParty(r.from_owner_name),
            href: decide,
            actions,
            title: `${who} is asking for your lead ${r.dealer_name ?? ""}`.trim(),
            message: `${who} (${roleWord}) wants ${label(r)} transferred to them${when}.${why} Approve to hand it over, or decline. The Sales Head can also decide.`,
        });
    }
    to.push({
        audience: { kind: "roles", roles: [...TRANSFER_REQUEST_NOTIFY_ROLES] },
        as: adminParty(),
        href: decide,
        actions,
        message: `${who} (${roleWord}) wants ${label(r)}, currently with ${r.from_owner_name ?? "another owner"}, transferred to them${when}.${why} You or the owner can approve or decline.`,
    });
    await emit({
        type: "lead.transfer_requested",
        title: `Lead transfer requested: ${r.dealer_name ?? "a lead"}`,
        message: `${who} (${roleWord}) wants ${label(r)} transferred to them${when}.${why}`,
        leadId: r.lead_id,
        stage: "Lead transfer",
        from: adminParty(who),
        actorUserId: requester.id,
        exceptUserIds: [requester.id],
        data: { request_id: r.id, lead_id: r.lead_id, requested_by: r.requested_by, from_owner_id: r.from_owner_id, source: r.context?.source ?? null },
        to,
    });
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function listTransferRequests(user: SessionUser, scope: "mine" | "decide" | "all"): Promise<TransferRequestRow[]> {
    if (!(await hasTransferRequests())) return [];
    const role = (user.role ?? "").toLowerCase();
    const isDeciderRole = (TRANSFER_REQUEST_DECIDER_ROLES as readonly string[]).includes(role);
    const team = isDeciderRole ? [] : await getTeamMemberIds(user.id);
    let where;
    if (scope === "mine") {
        where = sql`r.requested_by = ${user.id}::uuid AND (r.status = 'pending' OR r.created_at > now() - interval '30 days')`;
    } else {
        const asOwner = sql`r.from_owner_id = ${user.id}::uuid`;
        const asManager = team.length ? sql`r.from_owner_id::text IN (${sql.join(team.map((t) => sql`${t}`), sql`, `)})` : sql`false`;
        const who = isDeciderRole ? sql`true` : sql`(${asOwner} OR ${asManager})`;
        const status = scope === "decide" ? sql`r.status = 'pending'` : sql`(r.status = 'pending' OR r.created_at > now() - interval '30 days')`;
        where = sql`${who} AND ${status}`;
    }
    const rows = rowsOf<TransferRequestRow>(await db.execute(sql`${SELECT} WHERE ${where} ORDER BY (r.status = 'pending') DESC, r.created_at DESC LIMIT 200`));
    return rows.map((r) => ({ ...r, can_decide: deciderKind(user, r, team) !== null && r.status === "pending", can_cancel: canCancel(user, r) }));
}

/** Pending requests by this person, keyed by lead id — for the PJP search badges. */
export async function pendingByLead(userId: string, leadIds: string[]): Promise<Map<string, string>> {
    if (leadIds.length === 0 || !(await hasTransferRequests())) return new Map();
    const rows = rowsOf<{ lead_id: string; id: string }>(
        await db.execute(sql`
            SELECT lead_id, id::text AS id FROM lead_transfer_requests
             WHERE requested_by = ${userId}::uuid AND status = 'pending'
               AND lead_id IN (${sql.join(leadIds.map((l) => sql`${l}`), sql`, `)})
        `),
    );
    return new Map(rows.map((r) => [r.lead_id, r.id]));
}

// ---------------------------------------------------------------------------
// Decide
// ---------------------------------------------------------------------------

export async function decideTransferRequest(input: { id: string; user: SessionUser; action: TransferDecision; note?: string | null }): Promise<TransferRequestRow> {
    if (!(await hasTransferRequests())) throw new TransferRequestError("not_configured", "Transfer requests are not set up on this server yet (E-402).", 503);
    const note = input.note?.trim() || null;
    const team = await getTeamMemberIds(input.user.id);

    const out = await db.transaction(async (tx) => {
        const q = tx as unknown as Q;
        const r = await loadRequest(q, input.id, true);
        if (!r) throw new TransferRequestError("not_found", "Request not found.", 404);
        if (r.status !== "pending") throw new TransferRequestError("not_pending", `This request was already ${r.status}.`, 409);

        if (input.action === "cancel") {
            if (!canCancel(input.user, r)) throw new TransferRequestError("forbidden", "Only the person who asked can withdraw the request.", 403);
            await q.execute(sql`UPDATE lead_transfer_requests SET status = 'cancelled', decided_by = ${input.user.id}::uuid, decided_at = now(), decision_note = ${note}, updated_at = now() WHERE id = ${r.id}::uuid`);
            await audit(q, { entityId: r.id, actorId: input.user.id, action: "transfer_request_cancelled", old: { status: "pending" }, new: { status: "cancelled", note } });
            return { request: (await loadRequest(q, r.id))!, kind: null as null | "owner" | "manager" | "role", previousOwner: null as string | null, reason: null as string | null };
        }

        const kind = deciderKind(input.user, r, team);
        if (!kind) throw new TransferRequestError("forbidden", "Only the lead's owner, their manager, the Sales Head, Partner, CEO or Admin can decide this.", 403);

        if (input.action === "decline") {
            await q.execute(sql`UPDATE lead_transfer_requests SET status = 'declined', decided_by = ${input.user.id}::uuid, decided_at = now(), decision_note = ${note}, updated_at = now() WHERE id = ${r.id}::uuid`);
            await audit(q, { entityId: r.id, actorId: input.user.id, action: "transfer_request_declined", old: { status: "pending" }, new: { status: "declined", note, decider_kind: kind } });
            return { request: (await loadRequest(q, r.id))!, kind, previousOwner: null, reason: null };
        }

        // approve — lock the lead, move it with the ordinary reassign path.
        const locked = rowsOf<{ current_owner_id: string | null }>(await q.execute(sql`SELECT current_owner_id::text AS current_owner_id FROM dealer_leads WHERE id = ${r.lead_id} FOR UPDATE`))[0];
        if (!locked) throw new TransferRequestError("not_found", "The lead no longer exists.", 404);
        const previousOwner = locked.current_owner_id;
        const reason = approvalReason({ deciderName: personName(input.user), deciderKind: kind, requesterNote: r.note, source: r.context?.source });
        if (previousOwner !== r.requested_by) {
            try {
                await reassignLead(
                    { leadId: r.lead_id, actorId: input.user.id, targetUserId: r.requested_by, reason, fromOwnerId: previousOwner ?? undefined },
                    { tx: tx as never },
                );
            } catch (e) {
                if (e instanceof ReassignError) throw new TransferRequestError("reassign", e.message, 409);
                throw e;
            }
        }
        await q.execute(sql`UPDATE lead_transfer_requests SET status = 'approved', decided_by = ${input.user.id}::uuid, decided_at = now(), decision_note = ${note}, updated_at = now() WHERE id = ${r.id}::uuid`);
        // Any other open ask for the same lead is now moot.
        await q.execute(sql`UPDATE lead_transfer_requests SET status = 'declined', decided_by = ${input.user.id}::uuid, decided_at = now(), decision_note = 'Lead was transferred on another request', updated_at = now() WHERE lead_id = ${r.lead_id} AND status = 'pending' AND id <> ${r.id}::uuid`);
        await audit(q, { entityId: r.id, actorId: input.user.id, action: "transfer_request_approved", old: { status: "pending", owner: previousOwner }, new: { status: "approved", owner: r.requested_by, note, decider_kind: kind, reason } });
        return { request: (await loadRequest(q, r.id))!, kind, previousOwner, reason };
    });

    await notifyDecided(out.request, input.user, input.action, out.previousOwner, out.reason).catch((e) => console.error("[transfer-request] notify failed:", e));
    return out.request;
}

async function notifyDecided(r: TransferRequestRow, decider: SessionUser, action: TransferDecision, previousOwner: string | null, reason: string | null): Promise<void> {
    if (action === "cancel") return;
    const by = personName(decider);
    const requesterRole = (r.requested_by_role ?? "").toLowerCase();
    const why = r.decision_note ? ` Note: ${r.decision_note}` : "";
    if (action === "approve") {
        const href = requesterRole === "asm"
            ? `/asm/pjp?add_lead=${encodeURIComponent(r.lead_id)}&name=${encodeURIComponent(r.dealer_name ?? "")}`
            : leadHrefFor(requesterRole, r.lead_id);
        await emit({
            type: "lead.transfer_approved",
            title: `Transfer approved: ${r.dealer_name ?? "lead"} is yours`,
            message: `${by} approved your request — ${label(r)} is now with you.${why}${requesterRole === "asm" ? " Tap to add it to your PJP." : ""}`,
            leadId: r.lead_id,
            stage: "Lead transfer",
            from: adminParty(by),
            actorUserId: decider.id,
            data: { request_id: r.id, lead_id: r.lead_id },
            to: [{ audience: { kind: "user", userId: r.requested_by }, as: adminParty(r.requested_by_name), href }],
        });
        if (previousOwner && previousOwner !== decider.id) {
            await notifyPreviousOwners({ moves: [{ leadId: r.lead_id, fromOwnerId: previousOwner }], toUserId: r.requested_by, actorId: decider.id, reason });
        }
        return;
    }
    await emit({
        type: "lead.transfer_declined",
        title: `Transfer declined: ${r.dealer_name ?? "lead"}`,
        message: `${by} declined your request for ${label(r)}.${why} The lead stays with ${r.from_owner_name ?? "its owner"}.`,
        leadId: r.lead_id,
        stage: "Lead transfer",
        from: adminParty(by),
        actorUserId: decider.id,
        data: { request_id: r.id, lead_id: r.lead_id },
        to: [{ audience: { kind: "user", userId: r.requested_by }, as: adminParty(r.requested_by_name), href: "/leads/transfer-requests?scope=mine" }],
    });
}
