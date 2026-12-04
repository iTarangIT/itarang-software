/**
 * Shared bits of the /api/pjp routes: who may look, who may write, and the
 * answers for "E-401 not applied" and a refused change.
 */
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth-utils";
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

