/**
 * Trontek incentives, phase 1 (22 Dec 2026). Server only. Rules: incentiveRules.ts.
 *
 * syncEarned() writes one "earned" row per event that has a slab, never twice
 * (the ledger's unique event_key). It runs before every read and every release,
 * so the ledger catches up without a cron. Credit uses the same rules as the
 * performance counts (applications.ts, leads.ts). A credit changed later does
 * not move a row already earned: iTarang corrects it with an adjustment.
 *
 * Writes (release, adjustment) are iTarang's: Sales Head, CEO, admin. Trontek
 * logins only read, narrowed to their team.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { istRangeTz } from "@/lib/digests/window";
import { partnerIncentiveLedger, partnerIncentiveSlabs, partnerMembers, users } from "@/lib/db/schema";
import { hasAccountOwnershipTables } from "@/lib/accounts/tables";
import { creditedDealerExecutive } from "./applications";
import {
  addTotals, AUTO_INCENTIVES, endProblem, EVENT_LABEL, parseEventKey, releaseProblem, slabProblem, totalsOf, ZERO,
  type SlabInput, type SlabRange, type Totals,
} from "./incentiveRules";
import { creditedExecutive } from "./leads";
import { executivesOf } from "./performance";
import type { TrontekScope } from "./scopeRules";
import { hasTrontekTables } from "./tables";
import { TeamError } from "./team";

function rowsOf<T>(r: unknown): T[] {
  return (Array.isArray(r) ? r : ((r as { rows?: T[] }).rows ?? [])) as T[];
}

/** Write the earned rows still missing. Answers how many were added. */
export async function syncEarned(): Promise<number> {
  if (!AUTO_INCENTIVES) return 0;
  if (!(await hasTrontekTables())) return 0;
  const [slab] = await db.select({ id: partnerIncentiveSlabs.id }).from(partnerIncentiveSlabs).limit(1);
  if (!slab) return 0; // Slabs pending: nothing can earn yet.

  const loanCredit = await creditedExecutive(sql`s.lead_id`);
  const events = [
    sql`SELECT 'dealer_onboarded'::text AS ev, 'dealer_onboarded:' || dealer_onboarding_applications.id::text AS key,
               (${creditedDealerExecutive()})::text AS ex,
               (dealer_onboarding_applications.approved_at AT TIME ZONE 'UTC') AS at
          FROM dealer_onboarding_applications WHERE dealer_onboarding_applications.approved_at IS NOT NULL`,
    sql`SELECT 'file_disbursed'::text, 'file_disbursed:' || s.lead_id, (${loanCredit})::text, min(s.disbursed_at)
          FROM loan_sanctions s WHERE s.disbursed_at IS NOT NULL GROUP BY s.lead_id`,
  ];
  if (await hasAccountOwnershipTables()) {
    // The dealer's first customer file in KYC review; credit = the dealer's owner, if a Trontek executive.
    events.push(sql`SELECT 'dealer_activated'::text, 'dealer_activated:' || l.dealer_id,
               (SELECT ao.owner_user_id::text FROM account_ownership ao WHERE ao.account_id = l.dealer_id),
               min(q.created_at)
          FROM admin_verification_queue q JOIN leads l ON l.id = q.lead_id
         WHERE l.dealer_id IS NOT NULL AND l.deleted_by_admin_at IS NULL GROUP BY l.dealer_id`);
  }

  const added = await db.execute(sql`
    WITH events AS (${sql.join(events, sql` UNION ALL `)}),
    mine AS (
      SELECT e.ev, e.key, m.id AS executive_id, m.org_id, e.at, (e.at AT TIME ZONE 'Asia/Kolkata')::date AS day
        FROM events e JOIN partner_members m ON m.id::text = e.ex AND m.kind = 'executive'
       WHERE e.at IS NOT NULL
    ),
    ranked AS (
      SELECT mine.*, row_number() OVER (
               PARTITION BY executive_id, ev, date_trunc('month', at AT TIME ZONE 'Asia/Kolkata')
               ORDER BY at, key) AS n
        FROM mine
    )
    INSERT INTO partner_incentive_ledger (org_id, executive_id, kind, amount, slab_id, event_key, note)
    SELECT r.org_id, r.executive_id, 'earned', s.amount, s.id, r.key,
           CASE r.ev WHEN 'dealer_onboarded' THEN ${EVENT_LABEL.dealer_onboarded}
                     WHEN 'dealer_activated' THEN ${EVENT_LABEL.dealer_activated}
                     ELSE ${EVENT_LABEL.file_disbursed} END
             || ' on ' || to_char(r.day, 'DD Mon YYYY') || ' (no. ' || r.n || ' that month)'
      FROM ranked r
      JOIN LATERAL (
        SELECT sl.id, sl.amount FROM partner_incentive_slabs sl
         WHERE sl.org_id = r.org_id AND sl.event = r.ev
           AND sl.effective_from <= r.day AND (sl.effective_to IS NULL OR sl.effective_to >= r.day)
           AND sl.min_count <= r.n AND (sl.max_count IS NULL OR sl.max_count >= r.n)
         ORDER BY sl.created_at DESC LIMIT 1
      ) s ON true
     WHERE s.amount > 0
       AND NOT EXISTS (SELECT 1 FROM partner_incentive_ledger x WHERE x.org_id = r.org_id AND x.event_key = r.key)
    ON CONFLICT (org_id, event_key) WHERE event_key IS NOT NULL DO NOTHING
    RETURNING id
  `);
  const n = rowsOf(added).length;
  if (n) console.log(`[trontek/incentives] ${n} earned row(s) added`);
  return n;
}

export type ExecutiveIncentive = { id: string; name: string } & Totals;
export type IncentiveGroup = { managerId: string | null; managerName: string; executives: ExecutiveIncentive[]; total: Totals };

/** Earned / adjustments / released / pending per executive, grouped by their current manager. */
export async function incentiveSummary(scope: TrontekScope): Promise<{ slabsReady: boolean; groups: IncentiveGroup[]; total: Totals }> {
  if (!(await hasTrontekTables())) return { slabsReady: false, groups: [], total: ZERO };
  await syncEarned();
  const [slab] = await db.select({ id: partnerIncentiveSlabs.id }).from(partnerIncentiveSlabs).limit(1);
  const executives = await executivesOf(scope);
  const ids = executives.map((e) => e.id);
  const rows = ids.length
    ? await db
        .select({ ex: partnerIncentiveLedger.executive_id, kind: partnerIncentiveLedger.kind, amount: partnerIncentiveLedger.amount })
        .from(partnerIncentiveLedger)
        .where(inArray(partnerIncentiveLedger.executive_id, ids))
    : [];
  const byEx = new Map<string, Array<{ kind: string; amount: string }>>();
  for (const r of rows) byEx.set(r.ex, [...(byEx.get(r.ex) ?? []), r]);

  const groups = new Map<string, IncentiveGroup>();
  let total = ZERO;
  for (const e of executives) {
    const t = totalsOf(byEx.get(e.id) ?? []);
    const key = e.managerId ?? "none";
    const g = groups.get(key) ?? { managerId: e.managerId, managerName: e.managerName ?? "No manager", executives: [], total: ZERO };
    g.executives.push({ id: e.id, name: e.name, ...t });
    g.total = addTotals(g.total, t);
    groups.set(key, g);
    total = addTotals(total, t);
  }
  return { slabsReady: !!slab, groups: [...groups.values()], total };
}

export type LedgerLine = {
  id: string;
  kind: string;
  amount: number;
  what: string;
  record: string | null;
  /** The coupon code or link, when the viewer may see it. */
  voucherReference: string | null;
  /** A voucher was sent with a code, kept from this viewer. */
  voucherHidden?: boolean;
  by: string | null;
  at: string;
};

/** One executive's ledger, newest first. The caller checks the executive is in scope. */
export async function executiveLedger(executiveId: string): Promise<LedgerLine[]> {
  const rows = await db
    .select({
      id: partnerIncentiveLedger.id,
      kind: partnerIncentiveLedger.kind,
      amount: partnerIncentiveLedger.amount,
      key: partnerIncentiveLedger.event_key,
      note: partnerIncentiveLedger.note,
      ref: partnerIncentiveLedger.voucher_reference,
      by: users.name,
      at: partnerIncentiveLedger.created_at,
      record: sql<string | null>`CASE split_part(${partnerIncentiveLedger.event_key}, ':', 1)
        WHEN 'dealer_onboarded' THEN (SELECT a.company_name FROM dealer_onboarding_applications a
                                       WHERE a.id::text = split_part(${partnerIncentiveLedger.event_key}, ':', 2))
        WHEN 'dealer_activated' THEN (SELECT ac.business_entity_name FROM accounts ac
                                       WHERE ac.id = split_part(${partnerIncentiveLedger.event_key}, ':', 2))
        WHEN 'file_disbursed' THEN (SELECT COALESCE(l.full_name, l.owner_name) FROM leads l
                                       WHERE l.id = split_part(${partnerIncentiveLedger.event_key}, ':', 2))
      END`,
    })
    .from(partnerIncentiveLedger)
    .leftJoin(users, eq(users.id, partnerIncentiveLedger.created_by))
    .where(eq(partnerIncentiveLedger.executive_id, executiveId))
    .orderBy(desc(partnerIncentiveLedger.created_at));
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    amount: Number(r.amount),
    what: r.note ?? (parseEventKey(r.key) ? EVENT_LABEL[parseEventKey(r.key)!.event] : r.kind),
    record: r.record,
    voucherReference: r.ref,
    by: r.by,
    at: new Date(r.at).toISOString(),
  }));
}

async function lockExecutive(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], executiveId: string) {
  const [m] = await tx
    .select({ id: partnerMembers.id, orgId: partnerMembers.org_id })
    .from(partnerMembers)
    .where(and(eq(partnerMembers.id, executiveId), eq(partnerMembers.kind, "executive")))
    .for("update");
  if (!m) throw new TeamError("That sales executive is not in the Trontek team.", 404);
  const rows = await tx
    .select({ kind: partnerIncentiveLedger.kind, amount: partnerIncentiveLedger.amount })
    .from(partnerIncentiveLedger)
    .where(eq(partnerIncentiveLedger.executive_id, executiveId));
  return { orgId: m.orgId, totals: totalsOf(rows) };
}

/** Record a voucher sent by hand. Never more than is pending. */
export async function recordRelease(p: { executiveId: string; amount: number; voucher?: string | null; note?: string; by: string }) {
  await syncEarned();
  return db.transaction(async (tx) => {
    const { orgId, totals } = await lockExecutive(tx, p.executiveId);
    const problem = releaseProblem(p.amount, totals.pending);
    if (problem) throw new TeamError(problem, 409);
    await tx.insert(partnerIncentiveLedger).values({
      org_id: orgId, executive_id: p.executiveId, kind: "released", amount: p.amount.toFixed(2),
      voucher_reference: p.voucher?.trim() || null, note: p.note?.trim() || null, created_by: p.by,
    });
    console.log(`[trontek/incentives] ${p.by} released ${p.amount} to ${p.executiveId}`);
    return { pending: totals.pending - p.amount };
  });
}

/** A manual plus or minus, always with a reason. */
export async function recordAdjustment(p: { executiveId: string; amount: number; reason: string; by: string }) {
  return db.transaction(async (tx) => {
    const { orgId } = await lockExecutive(tx, p.executiveId);
    await tx.insert(partnerIncentiveLedger).values({
      org_id: orgId, executive_id: p.executiveId, kind: "adjustment", amount: p.amount.toFixed(2),
      note: p.reason.trim(), created_by: p.by,
    });
    console.log(`[trontek/incentives] ${p.by} adjusted ${p.executiveId} by ${p.amount}`);
  });
}

// ── Slabs ────────────────────────────────────────────────────────────────────

export type Slab = SlabRange & { id: string; amount: number; used: number; createdBy: string | null; createdAt: string };

/** Every slab, newest rates first, with how many earned rows used it. */
export async function listSlabs(): Promise<Slab[]> {
  if (!(await hasTrontekTables())) return [];
  const s = partnerIncentiveSlabs;
  const rows = await db
    .select({
      id: s.id, event: s.event, minCount: s.min_count, maxCount: s.max_count, amount: s.amount,
      from: s.effective_from, to: s.effective_to, createdBy: users.name, createdAt: s.created_at,
      used: sql<number>`(SELECT count(*)::int FROM partner_incentive_ledger l WHERE l.slab_id = ${s.id})`,
    })
    .from(s)
    .leftJoin(users, eq(users.id, s.created_by))
    .orderBy(s.event, desc(s.effective_from), s.min_count);
  return rows.map((r) => ({
    ...r,
    amount: Number(r.amount),
    used: Number(r.used),
    from: String(r.from).slice(0, 10),
    to: r.to ? String(r.to).slice(0, 10) : null,
    createdAt: new Date(r.createdAt).toISOString(),
  }));
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** One writer at a time, so two people cannot add clashing slabs together. */
async function lockOrg(tx: Tx): Promise<string> {
  const rows = rowsOf<{ id: string }>(await tx.execute(sql`SELECT id FROM partner_orgs WHERE slug = 'trontek' FOR UPDATE`));
  if (!rows[0]) throw new TeamError("The Trontek module is not set up on this environment yet.", 503);
  return rows[0].id;
}

async function rangesOf(tx: Tx, orgId: string): Promise<SlabRange[]> {
  const s = partnerIncentiveSlabs;
  const rows = await tx
    .select({ id: s.id, event: s.event, minCount: s.min_count, maxCount: s.max_count, from: s.effective_from, to: s.effective_to })
    .from(s)
    .where(eq(s.org_id, orgId));
  return rows.map((r) => ({ ...r, from: String(r.from).slice(0, 10), to: r.to ? String(r.to).slice(0, 10) : null }));
}

export async function addSlab(input: SlabInput, by: string): Promise<{ id: string; earned: number }> {
  const id = await db.transaction(async (tx) => {
    const orgId = await lockOrg(tx);
    const problem = slabProblem(input, await rangesOf(tx, orgId));
    if (problem) throw new TeamError(problem, 409);
    const [row] = await tx
      .insert(partnerIncentiveSlabs)
      .values({
        org_id: orgId, event: input.event, min_count: input.minCount, max_count: input.maxCount,
        amount: input.amount.toFixed(2), effective_from: input.from, effective_to: input.to, created_by: by,
      })
      .returning({ id: partnerIncentiveSlabs.id });
    return row.id;
  });
  console.log(`[trontek/incentives] ${by} added slab ${id} (${input.event} ${input.minCount}-${input.maxCount ?? "∞"} ₹${input.amount} from ${input.from})`);
  // Past events in its days earn now.
  return { id, earned: await syncEarned() };
}

/** Set the last day a slab is in force. Rows already earned at it stay. */
export async function endSlab(id: string, day: string, by: string): Promise<void> {
  await db.transaction(async (tx) => {
    const orgId = await lockOrg(tx);
    const slab = (await rangesOf(tx, orgId)).find((r) => r.id === id);
    if (!slab) throw new TeamError("That slab was not found.", 404);
    const problem = endProblem(slab, day);
    if (problem) throw new TeamError(problem, 409);
    await tx.update(partnerIncentiveSlabs).set({ effective_to: day }).where(eq(partnerIncentiveSlabs.id, id));
  });
  console.log(`[trontek/incentives] ${by} ended slab ${id} on ${day}`);
}

/** Delete a slab nothing was earned at (a typing mistake). */
export async function deleteSlab(id: string, by: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockOrg(tx);
    const [used] = await tx
      .select({ id: partnerIncentiveLedger.id })
      .from(partnerIncentiveLedger)
      .where(eq(partnerIncentiveLedger.slab_id, id))
      .limit(1);
    if (used) throw new TeamError("Incentives were already earned at this slab, so it stays. End it instead.", 409);
    const gone = await tx.delete(partnerIncentiveSlabs).where(eq(partnerIncentiveSlabs.id, id)).returning({ id: partnerIncentiveSlabs.id });
    if (!gone.length) throw new TeamError("That slab was not found.", 404);
  });
  console.log(`[trontek/incentives] ${by} deleted unused slab ${id}`);
}

/**
 * Per executive, in paise, for the performance page:
 *   earned    earned rows whose dealer/file event falls in the IST days, plus adjustments recorded in them
 *   released  vouchers recorded in the IST days
 *   pending   owed today (all time)
 * The event's own date comes from the record the key names, as syncEarned dated it.
 */
export async function incentiveMoney(from: string | null, to: string | null) {
  const key = sql`partner_incentive_ledger.event_key`;
  const id = sql`split_part(${key}, ':', 2)`;
  const eventAt = sql`COALESCE(CASE split_part(${key}, ':', 1)
      WHEN 'dealer_onboarded' THEN (SELECT a.approved_at AT TIME ZONE 'UTC' FROM dealer_onboarding_applications a WHERE a.id::text = ${id})
      WHEN 'file_disbursed' THEN (SELECT min(s.disbursed_at) FROM loan_sanctions s WHERE s.lead_id = ${id})
      WHEN 'dealer_activated' THEN (SELECT min(q.created_at) FROM admin_verification_queue q JOIN leads l ON l.id = q.lead_id WHERE l.dealer_id = ${id})
    END, partner_incentive_ledger.created_at)`;
  const rows = rowsOf<{ ex: string; earned: string | number; released: string | number; pending: string | number }>(
    await db.execute(sql`
      SELECT executive_id::text AS ex,
             COALESCE(round(100 * sum(amount) FILTER (WHERE
               (kind = 'earned' AND ${istRangeTz(eventAt, from, to)})
               OR (kind = 'adjustment' AND ${istRangeTz(sql`partner_incentive_ledger.created_at`, from, to)}))), 0) AS earned,
             COALESCE(round(100 * sum(amount) FILTER (WHERE kind = 'released'
               AND ${istRangeTz(sql`partner_incentive_ledger.created_at`, from, to)})), 0) AS released,
             COALESCE(round(100 * sum(CASE WHEN kind = 'released' THEN -amount ELSE amount END)), 0) AS pending
        FROM partner_incentive_ledger
       GROUP BY 1
    `),
  );
  const map = (k: "earned" | "released" | "pending") => new Map(rows.map((r) => [r.ex, Number(r[k])]));
  return { earned: map("earned"), released: map("released"), pending: map("pending") };
}

export async function slabsReady(): Promise<boolean> {
  const [slab] = await db.select({ id: partnerIncentiveSlabs.id }).from(partnerIncentiveSlabs).limit(1);
  return !!slab;
}
