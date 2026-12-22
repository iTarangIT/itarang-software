// GET /api/admin/users?roles=inside_sales_rep,asm — active-user options for the
// admin filter bar and the reassign / bulk-action target pickers.
//
// 22 Dec 2026: Trontek sales executives are ASMs. When `asm` is asked for, an
// executive with a login comes back with trontek: true. With &trontek=all (the
// reassign pickers) the executives with no login yet are added too, as
// noLogin: true, so the picker can show them but not offer them.

import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/auth-utils";
import { successResponse, withErrorHandler } from "@/lib/api-utils";
import type { UserOption } from "@/lib/admin/types";

export const dynamic = "force-dynamic";

const READ_ROLES = ["admin", "sales_head", "ceo", "partner"];
const DEFAULT_ROLES = ["inside_sales_rep", "asm"];

export const GET = withErrorHandler(async (req: NextRequest) => {
    await requireRole(READ_ROLES);
    const url = new URL(req.url);
    const rolesParam = url.searchParams.get("roles");
    const roles = rolesParam
        ? rolesParam
              .split(",")
              .map((r) => r.trim().toLowerCase())
              .filter(Boolean)
        : DEFAULT_ROLES;

    const rows = await db.execute<UserOption>(sql`
        SELECT u.id::text AS user_id, u.name, u.email, u.role
        FROM users u
        WHERE LOWER(u.role) IN (${sql.join(
            roles.map((r) => sql`${r}`),
            sql`, `,
        )})
          AND u.is_active = TRUE
        ORDER BY u.name ASC
    `);

    let users = rows as unknown as UserOption[];
    if (roles.includes("asm")) {
        const { trontekAsmOptions } = await import("@/lib/trontek/executiveOptions");
        const asmIds = users.filter((u) => (u.role ?? "").toLowerCase() === "asm").map((u) => u.user_id);
        const t = await trontekAsmOptions(asmIds);
        users = users.map((u) => (t.trontekIds.has(u.user_id) ? { ...u, trontek: true } : u));
        if (url.searchParams.get("trontek") === "all") {
            users = [...users, ...t.withoutLogin.map((e) => ({ ...e, trontek: true, noLogin: true }))].sort((a, b) =>
                (a.name ?? a.email).localeCompare(b.name ?? b.email),
            );
        }
    }
    return successResponse({ users });
});
