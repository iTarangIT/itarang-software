/** Customer files of Trontek's dealers: who may review them, and who is told. Server only. */
import { and, eq, inArray, isNull, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, leads, partnerApplications } from "@/lib/db/schema";
import { trontekDealerViewOnly } from "./accessRules";
import { managerUserIds } from "./applications";
import { leadExecutive, TRONTEK_DIRECT } from "./direct";
import { trontekScopeFor } from "./scope";
import type { TrontekScope } from "./scopeRules";
import { hasTrontekDirect, hasTrontekTables } from "./tables";

/**
 * WHERE clause on a leads.id column: files of Trontek's dealers in this scope. A
 * file is Trontek's when the dealer account it belongs to is (leads.dealer_id).
 */
export async function trontekLeadsWhere(scope: TrontekScope, leadIdColumn: SQLWrapper): Promise<SQL> {
  if (scope.kind === "team" && !scope.executiveIds.length) return sql`false`;
  const team =
    scope.kind === "team"
      ? sql`WHERE ${await leadExecutive()} IN (${sql.join(scope.executiveIds.map((id) => sql`${id}::uuid`), sql`, `)})`
      : sql``;
  return sql`${leadIdColumn} IN (
    SELECT tl.id FROM leads tl JOIN partner_applications tpa ON tpa.account_id = tl.dealer_id ${team})`;
}

/** May this Trontek login work on this customer file? Never true for an iTarang dealer's. */
export async function trontekCoversLead(user: { id: string; role: string | null }, leadId: string): Promise<boolean> {
  const scope = leadId ? await trontekScopeFor(user) : null;
  if (!scope || !(await hasTrontekTables())) return false;
  const [row] = await db
    .select({ id: leads.id })
    .from(leads)
    .where(sql`${leads.id} = ${leadId} AND ${await trontekLeadsWhere(scope, leads.id)}`)
    .limit(1);
  return !!row;
}

export const TRONTEK_KYC_VIEW_ONLY = "Trontek reviews this customer. You can view the KYC but not change it.";

/** Is this customer's KYC view-only for this iTarang user? The file's own dealer is not iTarang staff. */
export async function trontekKycViewOnly(role: string | null, leadId: string): Promise<boolean> {
  if ((role ?? "").toLowerCase() === "dealer" || !trontekDealerViewOnly(role)) return false;
  return isTrontekLead(leadId);
}

/** Does this customer file belong to a Trontek dealer? */
export async function isTrontekLead(leadId: string): Promise<boolean> {
  if (!leadId || !(await hasTrontekTables())) return false;
  const [row] = await db
    .select({ id: leads.id })
    .from(leads)
    .innerJoin(partnerApplications, eq(partnerApplications.account_id, leads.dealer_id))
    .where(eq(leads.id, leadId))
    .limit(1);
  return !!row;
}

/**
 * The customer files waiting for or past review, newest first: sent in for KYC, or
 * holding a video a reviewer must check before the dealer can send the file in.
 * Its own query because iTarang's queue looks only at everyone's newest documents,
 * where a small team's files could be missed.
 */
export async function trontekCustomerFiles(scope: TrontekScope) {
  if (!(await hasTrontekTables())) return [];
  const submittedAt = sql<Date | null>`(
    SELECT max(coalesce(avq.submitted_at, avq.created_at)) FROM admin_verification_queue avq WHERE avq.lead_id = ${leads.id})`;
  const videoWaiting = sql<boolean>`EXISTS (
    SELECT 1 FROM kyc_verifications kv WHERE kv.lead_id = ${leads.id}
      AND kv.verification_type IN ('video_kyc', 'active_video_kyc')
      AND kv.status = 'admin_review_pending' AND kv.admin_action IS NULL)`;
  // A direct file has no dealer; show who sent it.
  const dealer = (await hasTrontekDirect())
    ? sql<string | null>`CASE WHEN ${leads.dealer_id} = ${TRONTEK_DIRECT} THEN 'Direct: ' || COALESCE((
        SELECT m.full_name FROM partner_leads pl JOIN partner_members m ON m.id = pl.executive_id WHERE pl.lead_id = ${leads.id}), 'salesperson not known')
        ELSE ${accounts.business_entity_name} END`
    : accounts.business_entity_name;
  return db
    .select({
      leadId: leads.id,
      customer: leads.owner_name,
      dealer,
      dealerId: leads.dealer_id,
      kycStatus: leads.kyc_status,
      submittedAt: submittedAt.mapWith((v: string | Date | null) => (v ? new Date(v) : null)),
      videoWaiting,
    })
    .from(leads)
    .leftJoin(accounts, eq(accounts.id, leads.dealer_id))
    .where(
      and(
        await trontekLeadsWhere(scope, leads.id),
        isNull(leads.deleted_by_admin_at),
        sql`(${videoWaiting} OR EXISTS (SELECT 1 FROM admin_verification_queue q WHERE q.lead_id = ${leads.id}))`,
      ),
    )
    .orderBy(sql`${submittedAt} DESC NULLS FIRST`);
}

/** Of these dealer accounts, the Trontek ones. */
export async function trontekAccountsOf(accountIds: Array<string | null | undefined>): Promise<Set<string>> {
  const ids = [...new Set(accountIds.filter((id): id is string => !!id))];
  if (!ids.length || !(await hasTrontekTables())) return new Set();
  const rows = await db
    .select({ id: partnerApplications.account_id })
    .from(partnerApplications)
    .where(inArray(partnerApplications.account_id, ids));
  return new Set(rows.flatMap((r) => (r.id ? [r.id] : [])));
}

/** The salesperson each of these customer files is credited to, by lead id. */
export async function leadExecutiveNames(leadIds: string[]): Promise<Map<string, string>> {
  if (!leadIds.length || !(await hasTrontekTables())) return new Map();
  const rows = (await db.execute(sql`
    SELECT tl.id, m.full_name
      FROM leads tl JOIN partner_applications tpa ON tpa.account_id = tl.dealer_id
      JOIN partner_members m ON m.id = ${await leadExecutive()}
     WHERE tl.id IN (${sql.join(leadIds.map((id) => sql`${id}`), sql`, `)})`)) as unknown as Array<{ id: string; full_name: string }>;
  return new Map(rows.map((r) => [r.id, r.full_name]));
}

/** Who reviews this customer file: its salesperson's manager, else management. Empty for iTarang's. */
export async function trontekReviewerUserIds(leadId: string): Promise<string[]> {
  if (!(await hasTrontekTables())) return [];
  const [row] = (await db.execute(sql`
    SELECT ${await leadExecutive()} AS executive_id
      FROM leads tl JOIN partner_applications tpa ON tpa.account_id = tl.dealer_id
     WHERE tl.id = ${leadId} LIMIT 1`)) as unknown as Array<{ executive_id: string | null }>;
  return row ? managerUserIds(row.executive_id) : [];
}
