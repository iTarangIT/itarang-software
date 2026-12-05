/**
 * Shared bits of the /api/pjp routes: who may look, who may write, and the
 * answers for "E-401 not applied" and a refused change.
 */
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth-utils";
import type { TeamScope } from "@/lib/team/teamFilters";
import { teamScopeFor } from "@/lib/team/teamLeads";
import { hasPjp } from "./pjpStore";
import { PJP_PAGE } from "./pjpRules";

export { PJP_PAGE };

/** The same list as /asm: managers may look, only an ASM plans. */
export const PJP_VIEW_ROLES = ["asm", "admin", "ceo", "sales_manager", "sales_head", "business_head"] as const;

export class PjpForbiddenError extends Error {
    readonly status = 403;
}

export async function requirePjpViewer() {
    return requireRole([...PJP_VIEW_ROLES]);
}

/** Writes: the ASM's own plan only. */
export async function requirePjpWriter() {
    const user = await requireRole([...PJP_VIEW_ROLES]);
    if (user.role !== "asm") throw new PjpForbiddenError("Only an ASM can change a PJP.");
    return user;
}

/**
 * 5 Dec — team PJP: whose plan is on screen. `?owner=` must be the viewer or
 * someone in their team scope (self + direct reports; Sales Head / Partner /
 * CEO / Admin see every ASM — the same scope as the Team pages). An id outside
 * the scope falls back to the viewer's own plan, never an error that would
 * confirm the id exists. Only one's OWN plan is ever editable.
 */
export async function viewedOwner(
    user: { id: string; role: string | null | undefined },
    ownerParam: string | null | undefined,
): Promise<{ ownerId: string; own: boolean; scope: TeamScope }> {
    const scope = await teamScopeFor(user);
    const wanted = (ownerParam ?? "").trim();
    const ownerId = wanted && wanted !== user.id && scope.ownerIds.includes(wanted) ? wanted : user.id;
    return { ownerId, own: ownerId === user.id, scope };
}

export function notConfigured() {
    return NextResponse.json(
        { success: false, enabled: false, error: { code: "not_configured", message: "PJP is not set up on this server yet (E-401)." } },
        { status: 503 },
    );
}

/** Guard every route with this: false → answer notConfigured(). */
export async function pjpOn(): Promise<boolean> {
    return hasPjp();
}

export function ok(data: unknown, status = 200) {
    return NextResponse.json({ success: true, data, timestamp: new Date().toISOString() }, { status });
}

