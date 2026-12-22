/**
 * Trontek executives in iTarang's people pickers (22 Dec 2026), even before their
 * login-less users row exists: the Salesperson picker and the lead check's
 * "Change credit owner" list read them straight from the Trontek team, and the
 * users row (executiveUser.ts) is made the moment the Sales Head picks one.
 * So no backfill is needed for an executive to be pickable.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { syncExecutiveUser } from "./executiveUser";
import { hasTrontekTables } from "./tables";

const ROLE = "trontek_executive";
const rowsOf = <T,>(r: unknown): T[] => (Array.isArray(r) ? r : ((r as { rows?: T[] }).rows ?? [])) as T[];

/** Active executives that have no users row yet, as picker options. */
export async function executivesWithoutUser(): Promise<Array<{ id: string; name: string; role: string }>> {
  if (!(await hasTrontekTables())) return [];
  return rowsOf<{ id: string; name: string; role: string }>(
    await db.execute(sql`
      SELECT m.id::text AS id, m.full_name AS name, ${ROLE} AS role
        FROM partner_members m
        JOIN partner_orgs o ON o.id = m.org_id AND o.is_active
       WHERE m.kind = 'executive' AND m.is_active
         AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = m.id)
       ORDER BY m.full_name ASC
    `),
  );
}

/**
 * Make sure a picked executive has their users row. True when `id` is an active
 * Trontek executive (row now there), false when it is not an executive at all.
 */
export async function ensureExecutiveUser(id: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(id) || !(await hasTrontekTables())) return false;
  const [m] = rowsOf<{ name: string }>(
    await db.execute(sql`
      SELECT m.full_name AS name
        FROM partner_members m
        JOIN partner_orgs o ON o.id = m.org_id AND o.is_active
       WHERE m.id::text = ${id} AND m.kind = 'executive' AND m.is_active
       LIMIT 1
    `),
  );
  if (!m) return false;
  const [u] = rowsOf<{ role: string }>(await db.execute(sql`SELECT role FROM users WHERE id::text = ${id} LIMIT 1`));
  // Their row exists: login-less, or (22 Dec 2026) their ASM login.
  if (u) return u.role === ROLE || u.role === "asm";
  await syncExecutiveUser(db, { executiveId: id, name: m.name, active: true });
  return true;
}

/**
 * Picker rows whose person is a Trontek executive show as "Trontek", even when
 * their row is now an ASM login: role becomes 'trontek_executive' (a label only).
 */
export async function labelExecutives<T extends { id: string; role: string | null }>(rows: T[]): Promise<T[]> {
  if (!rows.length || !(await hasTrontekTables())) return rows;
  const ids = rows.filter((r) => r.role?.toLowerCase() === "asm").map((r) => r.id);
  if (!ids.length) return rows;
  const execs = new Set(
    rowsOf<{ id: string }>(
      await db.execute(sql`
        SELECT id::text AS id FROM partner_members
         WHERE kind = 'executive' AND id::text IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
      `),
    ).map((r) => r.id),
  );
  return rows.map((r) => (execs.has(r.id) ? { ...r, role: ROLE } : r));
}

/** Merge picker lists by id and sort by name. */
export function mergeByName<T extends { id: string; name: string | null }>(a: T[], b: T[]): T[] {
  const seen = new Set(a.map((x) => x.id));
  return [...a, ...b.filter((x) => !seen.has(x.id))].sort((x, y) => (x.name ?? "").localeCompare(y.name ?? ""));
}

/** The placeholder email of an executive's login-less users row; never show it. */
export const isPlaceholderEmail = (email: string | null | undefined) =>
  !!email && /@no-login\.trontek\.invalid$/i.test(email);

/**
 * Real contact details of Trontek executives, for the salesperson shown on a
 * dealer: their Trontek record's email and mobile, the mobile falling back to
 * their WhatsApp number. Ids that are not executives are left out.
 */
export async function executiveContacts(ids: Array<string | null | undefined>): Promise<Map<string, { name: string; email: string; mobile: string }>> {
  const list = [...new Set(ids.filter((x): x is string => !!x && /^[0-9a-f-]{36}$/i.test(x)))];
  const out = new Map<string, { name: string; email: string; mobile: string }>();
  if (!list.length || !(await hasTrontekTables())) return out;
  const rows = rowsOf<{ id: string; name: string; email: string | null; mobile: string | null; wa: string | null }>(
    await db.execute(sql`
      SELECT m.id::text AS id, m.full_name AS name, m.email, m.mobile,
             (SELECT wo.wa_phone FROM partner_operators po JOIN whatsapp_operators wo ON wo.id = po.operator_id
               WHERE po.member_id = m.id ORDER BY wo.is_active DESC, po.created_at DESC LIMIT 1) AS wa
        FROM partner_members m
       WHERE m.kind = 'executive' AND m.id::text IN (${sql.join(list.map((id) => sql`${id}`), sql`, `)})
    `),
  );
  for (const r of rows) {
    const digits = (r.mobile || r.wa || "").replace(/\D/g, "");
    out.set(r.id, { name: r.name, email: (r.email ?? "").trim(), mobile: digits.length > 10 ? digits.slice(-10) : digits });
  }
  return out;
}

/**
 * For ASM pickers (22 Dec 2026): which of these ASM user ids are Trontek
 * executives (they have an ASM login), and the active executives who have no
 * login yet (shown, but a lead cannot be given to them).
 */
export async function trontekAsmOptions(asmIds: string[]): Promise<{
  trontekIds: Set<string>;
  withoutLogin: Array<{ user_id: string; name: string; email: string; role: string }>;
}> {
  if (!(await hasTrontekTables())) return { trontekIds: new Set(), withoutLogin: [] };
  const rows = rowsOf<{ id: string; name: string; role: string | null }>(
    await db.execute(sql`
      SELECT m.id::text AS id, m.full_name AS name, u.role
        FROM partner_members m LEFT JOIN users u ON u.id = m.id
       WHERE m.kind = 'executive' AND m.is_active = TRUE
    `),
  );
  const asm = new Set(asmIds);
  return {
    trontekIds: new Set(rows.filter((r) => asm.has(r.id)).map((r) => r.id)),
    withoutLogin: rows
      .filter((r) => (r.role ?? ROLE).toLowerCase() === ROLE)
      .map((r) => ({ user_id: r.id, name: r.name, email: "", role: ROLE })),
  };
}
