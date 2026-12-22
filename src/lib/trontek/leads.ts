/**
 * Customer files credited to Trontek sales executives. Server only.
 *
 * 22 Dec 2026: Trontek is a sales team inside iTarang's flow. Every customer file is
 * iTarang's: the Sales Head and CEO review it and send it to the lender. A file is
 * *credited* to a Trontek executive, which only decides who in Trontek may view it:
 *   1. partner_leads: the executive whose WhatsApp number sent it in;
 *   2. else the dealer's account owner, when that owner is a Trontek executive
 *      (tagged by the Sales Head at dealer validation);
 *   3. else the executive an old Trontek dealer account was tagged to (E-410 history).
 */
import { and, eq, isNull, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, leads } from "@/lib/db/schema";
import { hasAccountOwnershipTables } from "@/lib/accounts/tables";
import { TRONTEK_DIRECT } from "./direct";
import { trontekScopeFor } from "./scope";
import type { TrontekScope } from "./scopeRules";
import { hasTrontekDirect, hasTrontekTables } from "./tables";

/** SQL: the executive (partner_members.id) a file is credited to, or NULL. */
export async function creditedExecutive(leadIdColumn: SQLWrapper): Promise<SQL> {
  const parts: SQL[] = [];
  if (await hasTrontekDirect()) {
    parts.push(sql`(SELECT pl.executive_id FROM partner_leads pl WHERE pl.lead_id = ${leadIdColumn})`);
  }
  if (await hasAccountOwnershipTables()) {
    parts.push(sql`(SELECT ao.owner_user_id FROM leads xl
        JOIN account_ownership ao ON ao.account_id = xl.dealer_id
        JOIN partner_members xm ON xm.id = ao.owner_user_id AND xm.kind = 'executive'
       WHERE xl.id = ${leadIdColumn})`);
  }
  parts.push(sql`(SELECT pa.executive_id FROM leads xl JOIN partner_applications pa ON pa.account_id = xl.dealer_id
     WHERE xl.id = ${leadIdColumn} LIMIT 1)`);
  return parts.length === 1 ? parts[0] : sql`COALESCE(${sql.join(parts, sql`, `)})`;
}

/** WHERE clause on a leads.id column: files credited to an executive in this scope. */
export async function trontekLeadsWhere(scope: TrontekScope, leadIdColumn: SQLWrapper): Promise<SQL> {
  if (!(await hasTrontekTables())) return sql`false`;
  if (scope.kind === "team" && !scope.executiveIds.length) return sql`false`;
  const executive = await creditedExecutive(leadIdColumn);
  return scope.kind === "team"
    ? sql`${executive} IN (${sql.join(scope.executiveIds.map((id) => sql`${id}::uuid`), sql`, `)})`
    : sql`${executive} IS NOT NULL`;
}

/** May this Trontek login view this customer file? Only one credited to their team. */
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


/**
 * The customer files waiting for or past review, newest first: sent in for KYC, or
 * holding a video a reviewer must check. Its own query because iTarang's queue looks
 * only at everyone's newest documents, where a small team's files could be missed.
 */
export async function trontekCustomerFiles(scope: TrontekScope) {
  if (!(await hasTrontekTables())) return [];
  const submittedAt = sql<Date | null>`(
    SELECT max(coalesce(avq.submitted_at, avq.created_at)) FROM admin_verification_queue avq WHERE avq.lead_id = ${leads.id})`;
  const videoWaiting = sql<boolean>`EXISTS (
    SELECT 1 FROM kyc_verifications kv WHERE kv.lead_id = ${leads.id}
      AND kv.verification_type IN ('video_kyc', 'active_video_kyc')
      AND kv.status = 'admin_review_pending' AND kv.admin_action IS NULL)`;
  // An old "Trontek (Direct)" file (E-412) has no dealer of its own.
  const dealer = sql<string | null>`CASE WHEN ${leads.dealer_id} = ${TRONTEK_DIRECT} THEN 'No dealer'
      ELSE ${accounts.business_entity_name} END`;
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


/** Of these customer files, the ones credited to a Trontek executive. */
export async function trontekCreditedLeads(leadIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(leadIds.filter(Boolean))];
  if (!ids.length || !(await hasTrontekTables())) return new Set();
  const rows = (await db.execute(sql`
    SELECT tl.id FROM leads tl
     WHERE tl.id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
       AND ${await creditedExecutive(sql`tl.id`)} IS NOT NULL`)) as unknown as Array<{ id: string }>;
  return new Set(rows.map((r) => r.id));
}

/** The executive each of these customer files is credited to, by lead id. */
export async function leadExecutiveNames(leadIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(leadIds.filter(Boolean))];
  if (!ids.length || !(await hasTrontekTables())) return new Map();
  const rows = (await db.execute(sql`
    SELECT tl.id, m.full_name
      FROM leads tl JOIN partner_members m ON m.id = ${await creditedExecutive(sql`tl.id`)}
     WHERE tl.id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`)) as unknown as Array<{ id: string; full_name: string }>;
  return new Map(rows.map((r) => [r.id, r.full_name]));
}


/** The Customer KYC list's rows: each file with the salesperson it is credited to. */
export async function trontekCustomerKycRows(scope: TrontekScope) {
  const files = await trontekCustomerFiles(scope);
  const names = await leadExecutiveNames(files.map((f) => f.leadId));
  return files.map((f) => ({ ...f, salesperson: names.get(f.leadId) ?? null }));
}
