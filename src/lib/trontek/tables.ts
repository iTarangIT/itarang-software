/**
 * E-410 / E-411 presence probes. Until a migration is applied, every reader must
 * behave as if that part of Trontek does not exist (all dealers and operators are
 * iTarang's) rather than fail with "relation does not exist". Same TTL'd idiom as
 * src/lib/accounts/tables.ts.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";

const PRESENT_TTL_MS = 5 * 60_000;
// Shorter, so the site notices soon after the migration is applied.
const ABSENT_TTL_MS = 20_000;

function probe(tables: string[]): () => Promise<boolean> {
  let present: boolean | null = null;
  let probedAt = 0;
  return async () => {
    const now = Date.now();
    if (present !== null && now - probedAt < (present ? PRESENT_TTL_MS : ABSENT_TTL_MS)) return present;
    // A failed probe throws and is not remembered: answering "no tables" on a
    // connection blip would treat a Trontek dealer as iTarang's.
    const all = sql.join(tables.map((t) => sql`to_regclass(${`public.${t}`}) IS NOT NULL`), sql` AND `);
    const rows = (await db.execute(sql`SELECT ${all} AS ok`)) as unknown as Array<{ ok: boolean }>;
    present = Boolean(rows[0]?.ok);
    probedAt = now;
    return present;
  };
}

export const hasTrontekTables = probe([
  "partner_applications",
  "partner_member_managers",
  "partner_lenders",
  "partner_incentive_ledger",
]);

/** E-412. */
export const hasTrontekDirect = probe(["partner_leads", "partner_applications"]);

/** E-411. */
export const hasTrontekWhatsapp = probe(["partner_operators", "partner_applications"]);

/** E-413. */
export const hasTargetRewards = probe(["partner_target_rewards", "partner_members"]);
