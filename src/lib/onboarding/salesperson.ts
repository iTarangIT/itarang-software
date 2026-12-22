// The salesperson on a dealer onboarding (tracker ID 66, E-321): an active
// ISR, ASM or Sales Head, picked from a dropdown and stored as a user id. The
// same list is who may own a dealer account (ID 65).

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";

export const SALESPERSON_ROLES = ["inside_sales_rep", "asm", "sales_head"] as const;

export const SALESPERSON_ROLE_LABEL: Record<(typeof SALESPERSON_ROLES)[number], string> = {
    inside_sales_rep: "Inside Sales",
    asm: "ASM",
    sales_head: "Sales Head",
};

/**
 * 22 Dec 2026 — a Trontek sales executive may also be a dealer's salesperson: the
 * Sales Head tags them at dealer validation and the credit goes to them and their
 * manager. They have a login-less users row (src/lib/trontek/executiveUser.ts).
 * Kept out of SALESPERSON_ROLES, which also decides who may own leads and log in flows.
 */
export const TRONTEK_EXECUTIVE_ROLE = "trontek_executive";

export type SalespersonOption = { id: string; name: string; role: string };
export type Salesperson = SalespersonOption & { email: string; phone: string | null };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const eligible = and(
    eq(users.is_active, true),
    inArray(sql`LOWER(${users.role})`, [...SALESPERSON_ROLES, TRONTEK_EXECUTIVE_ROLE]),
);

/** Dropdown options. Name and role only — the wizard is open to the public. */
export async function listSalespeople(): Promise<SalespersonOption[]> {
    const rows = await db
        .select({ id: users.id, name: users.name, role: users.role })
        .from(users)
        .where(eligible)
        .orderBy(asc(users.name));
    // Trontek executives whose users row is not made yet: it is made when picked.
    const { executivesWithoutUser, labelExecutives, mergeByName } = await import("@/lib/trontek/executiveOptions");
    return mergeByName(await labelExecutives(rows), await executivesWithoutUser());
}

/** The picked user, or null when the id is not an active ISR / ASM / Sales Head. */
export async function resolveSalesperson(userId: string | null | undefined): Promise<Salesperson | null> {
    const id = (userId ?? "").trim();
    if (!UUID_RE.test(id)) return null;
    // A Trontek executive picked before their users row existed: make it now.
    const { ensureExecutiveUser, executiveContacts } = await import("@/lib/trontek/executiveOptions");
    await ensureExecutiveUser(id);
    const [row] = await db
        .select({ id: users.id, name: users.name, role: users.role, email: users.email, phone: users.phone })
        .from(users)
        .where(and(eq(users.id, id), eligible))
        .limit(1);
    if (!row) return null;
    // A Trontek executive's users row has a placeholder email and no phone:
    // the dealer gets their real email and mobile from their Trontek record.
    if (row.role?.toLowerCase() === TRONTEK_EXECUTIVE_ROLE) {
        const c = (await executiveContacts([row.id])).get(row.id);
        return { ...row, email: c?.email ?? "", phone: c?.mobile || null };
    }
    return row;
}

/** "+91 98765-43210" → "9876543210"; anything else → null. */
export function salespersonMobile(phone: string | null | undefined): string | null {
    let d = (phone ?? "").replace(/\D/g, "");
    if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
    else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
    return /^[6-9]\d{9}$/.test(d) ? d : null;
}
