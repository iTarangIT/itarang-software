/** Tags an onboarding application as Trontek's. No row = iTarang. Server only. */
import { and, eq, inArray, isNull, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/lib/db";
import {
  dealerOnboardingApplications,
  partnerApplications,
  partnerAttributionHistory,
  partnerMemberManagers,
  partnerMembers,
  partnerOrgs,
} from "@/lib/db/schema";
import { normalizeCode } from "./codes";
import { trontekScopeFor } from "./scope";
import { scopeCoversExecutive, type TrontekScope } from "./scopeRules";
import { hasTrontekTables } from "./tables";
import { TeamError } from "./team";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Tx;

export const TRONTEK_NOT_OPEN = "Trontek onboarding is not open yet. Please try again later or contact Trontek.";

/** The active executive holding this code. Resolved here, never taken from the browser. */
export async function findExecutiveByCode(
  raw: string | null | undefined,
  ex: Executor = db,
): Promise<{ id: string; name: string; code: string } | null> {
  const code = normalizeCode(raw);
  if (!code) return null;
  const [row] = await ex
    .select({ id: partnerMembers.id, name: partnerMembers.full_name })
    .from(partnerMembers)
    .innerJoin(partnerOrgs, eq(partnerOrgs.id, partnerMembers.org_id))
    .where(
      and(
        sql`upper(${partnerMembers.code}) = ${code}`,
        eq(partnerMembers.kind, "executive"),
        eq(partnerMembers.is_active, true),
        eq(partnerOrgs.is_active, true),
      ),
    )
    .limit(1);
  return row ? { ...row, code } : null;
}

export type PartnerTag = { enteredCode: string | null; executiveId: string | null; executiveName: string | null };

export async function getPartnerTag(applicationId: string): Promise<PartnerTag | null> {
  if (!(await hasTrontekTables())) return null;
  const [row] = await db
    .select({
      enteredCode: partnerApplications.entered_code,
      executiveId: partnerApplications.executive_id,
      executiveName: partnerMembers.full_name,
    })
    .from(partnerApplications)
    .leftJoin(partnerMembers, eq(partnerMembers.id, partnerApplications.executive_id))
    .where(eq(partnerApplications.application_id, applicationId))
    .limit(1);
  return row ?? null;
}

/** Is this onboarding Trontek's? Anything that is not an application id is not. */
export async function isTrontekApplication(applicationId: string): Promise<boolean> {
  return UUID_RE.test(applicationId) && !!(await getPartnerTag(applicationId));
}

/** WHERE clause on dealer_onboarding_applications: only this company's. Needs the tables. */
export function ofCompany(partner: boolean): SQL {
  const tagged = sql`EXISTS (SELECT 1 FROM partner_applications pa WHERE pa.application_id = ${dealerOnboardingApplications.id})`;
  return partner ? tagged : sql`NOT ${tagged}`;
}

/**
 * Save the dealer's choice on a draft. Runs on every autosave, so it writes only
 * when something changed. An unknown code is kept and leaves the executive empty
 * ("executive not known") for staff to fill in.
 */
export async function tagApplication(
  ex: Executor,
  p: { applicationId: string; partner: boolean; code: string | null; channel: "web" | "whatsapp"; by: string | null },
): Promise<void> {
  const [current] = await ex
    .select({ code: partnerApplications.entered_code, executiveId: partnerApplications.executive_id })
    .from(partnerApplications)
    .where(eq(partnerApplications.application_id, p.applicationId))
    .limit(1);
  const log = (action: string, to: string | null) =>
    ex.insert(partnerAttributionHistory).values({
      application_id: p.applicationId,
      action,
      from_executive_id: current?.executiveId ?? null,
      to_executive_id: to,
      entered_code: p.code,
      changed_by: p.by,
    });

  if (!p.partner) {
    if (!current) return;
    await ex.delete(partnerApplications).where(eq(partnerApplications.application_id, p.applicationId));
    await log("removed", null);
    return;
  }

  // Same code as before with an executive on file: leave it, staff may have corrected it.
  if (current && current.code === p.code && (current.executiveId || !p.code)) return;
  const executive = await findExecutiveByCode(p.code, ex);
  if (current) {
    if (current.code === p.code && !executive) return;
    await ex
      .update(partnerApplications)
      .set({ entered_code: p.code, executive_id: executive?.id ?? null, updated_at: new Date() })
      .where(eq(partnerApplications.application_id, p.applicationId));
  } else {
    const [org] = await ex.select({ id: partnerOrgs.id }).from(partnerOrgs).where(eq(partnerOrgs.slug, "trontek")).limit(1);
    if (!org) throw new Error("partner_orgs has no trontek row (E-410)");
    const added = await ex
      .insert(partnerApplications)
      .values({
        application_id: p.applicationId,
        org_id: org.id,
        executive_id: executive?.id ?? null,
        entered_code: p.code,
        channel: p.channel,
      })
      .onConflictDoNothing()
      .returning({ id: partnerApplications.application_id });
    if (!added.length) return; // two autosaves at once: the other one saved it
    // The draft may have been put on an iTarang lead before the dealer chose Trontek.
    await ex.execute(sql`
      UPDATE dealer_leads SET dealer_onboarding_application_id = NULL, updated_at = now()
       WHERE dealer_onboarding_application_id = ${p.applicationId}::uuid`);
    await ex.execute(sql`
      UPDATE dealer_onboarding_applications SET originating_dealer_lead_id = NULL
       WHERE id = ${p.applicationId}::uuid AND originating_dealer_lead_id IS NOT NULL`);
  }
  await log("tagged", executive?.id ?? null);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PartnerSummary = PartnerTag & { managerName: string | null };

/** Tag, executive and current manager for many applications. Untagged ones are absent (iTarang). */
export async function partnerSummaries(applicationIds: string[]): Promise<Map<string, PartnerSummary>> {
  const ids = applicationIds.filter((id) => UUID_RE.test(id));
  if (!ids.length || !(await hasTrontekTables())) return new Map();
  const manager = alias(partnerMembers, "manager");
  const rows = await db
    .select({
      applicationId: partnerApplications.application_id,
      enteredCode: partnerApplications.entered_code,
      executiveId: partnerApplications.executive_id,
      executiveName: partnerMembers.full_name,
      managerName: manager.full_name,
    })
    .from(partnerApplications)
    .leftJoin(partnerMembers, eq(partnerMembers.id, partnerApplications.executive_id))
    .leftJoin(
      partnerMemberManagers,
      and(eq(partnerMemberManagers.executive_id, partnerApplications.executive_id), isNull(partnerMemberManagers.effective_to)),
    )
    .leftJoin(manager, eq(manager.id, partnerMemberManagers.manager_id))
    .where(inArray(partnerApplications.application_id, ids));
  return new Map(rows.map(({ applicationId, ...tag }) => [applicationId, tag]));
}

/** May this user work on this application? Only ever true for a Trontek one. */
export async function trontekCoversApplication(
  user: { id: string; role: string | null },
  applicationId: string,
): Promise<boolean> {
  if (!UUID_RE.test(applicationId)) return false;
  const scope = await trontekScopeFor(user);
  if (!scope) return false;
  const tag = await getPartnerTag(applicationId);
  return !!tag && scopeCoversExecutive(scope, tag.executiveId);
}

/** The queue filter for a Trontek login: Trontek's applications, a manager's own team only. */
export function inTrontekScope(scope: TrontekScope): SQL {
  if (scope.kind === "all") return ofCompany(true);
  if (!scope.executiveIds.length) return sql`false`;
  return sql`EXISTS (SELECT 1 FROM partner_applications pa
    WHERE pa.application_id = ${dealerOnboardingApplications.id}
      AND pa.executive_id IN (${sql.join(scope.executiveIds.map((id) => sql`${id}::uuid`), sql`, `)}))`;
}

/** Who verifies it: the executive's manager, or Trontek management when there is none with a login. */
export async function partnerVerifierUserIds(applicationId: string): Promise<string[]> {
  if (!UUID_RE.test(applicationId)) return [];
  const tag = await getPartnerTag(applicationId);
  return tag ? managerUserIds(tag.executiveId) : [];
}

/** This executive's manager, or Trontek management when there is none with a login. */
export async function managerUserIds(executiveId: string | null): Promise<string[]> {
  const [manager] = executiveId
    ? await db
        .select({ userId: partnerMembers.user_id })
        .from(partnerMemberManagers)
        .innerJoin(partnerMembers, eq(partnerMembers.id, partnerMemberManagers.manager_id))
        .where(
          and(
            eq(partnerMemberManagers.executive_id, executiveId),
            isNull(partnerMemberManagers.effective_to),
            eq(partnerMembers.is_active, true),
          ),
        )
        .limit(1)
    : [];
  if (manager?.userId) return [manager.userId];
  const rows = await db
    .select({ userId: partnerMembers.user_id })
    .from(partnerMembers)
    .where(and(eq(partnerMembers.kind, "management"), eq(partnerMembers.is_active, true)));
  return rows.flatMap((r) => (r.userId ? [r.userId] : []));
}

/** Staff correct the executive. The entered code stays on file; the change is recorded. */
export async function correctExecutive(p: { applicationId: string; executiveId: string; reason: string; by: string }) {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ executiveId: partnerApplications.executive_id, code: partnerApplications.entered_code, orgId: partnerApplications.org_id })
      .from(partnerApplications)
      .where(eq(partnerApplications.application_id, p.applicationId))
      .for("update");
    if (!current) throw new TeamError("This is not a Trontek application.", 404);
    const [executive] = await tx
      .select({ id: partnerMembers.id })
      .from(partnerMembers)
      .where(
        and(
          eq(partnerMembers.id, p.executiveId),
          eq(partnerMembers.org_id, current.orgId),
          eq(partnerMembers.kind, "executive"),
          eq(partnerMembers.is_active, true),
        ),
      )
      .limit(1);
    if (!executive) throw new TeamError("Pick an active sales executive.");
    if (current.executiveId === executive.id) return { changed: false };
    await tx
      .update(partnerApplications)
      .set({ executive_id: executive.id, updated_at: new Date() })
      .where(eq(partnerApplications.application_id, p.applicationId));
    await tx.insert(partnerAttributionHistory).values({
      application_id: p.applicationId,
      action: "corrected",
      from_executive_id: current.executiveId,
      to_executive_id: executive.id,
      entered_code: current.code,
      reason: p.reason,
      changed_by: p.by,
    });
    return { changed: true };
  });
}

export type TrontekDuplicate = { dealerCode: string; companyName: string | null; matchedOn: "GSTIN" | "PAN" | "mobile number" };

/**
 * Is this dealer already a Trontek account? iTarang accounts are deliberately
 * not looked at: a dealer may be with both companies.
 */
export async function findTrontekDuplicate(app: {
  id: string;
  gst_number: string | null;
  pan_number: string | null;
  owner_phone: string | null;
}): Promise<TrontekDuplicate | null> {
  const key = (v: string | null) => (v ?? "").trim().toUpperCase() || null;
  const gst = key(app.gst_number);
  const pan = key(app.pan_number);
  const digits = (app.owner_phone ?? "").replace(/\D/g, "").slice(-10);
  const phone = digits.length === 10 ? digits : null;
  const rows = (await db.execute(sql`
    SELECT d.dealer_id, d.company_name,
           COALESCE(upper(btrim(d.gst_number)) = ${gst}::text, false) AS gst,
           COALESCE(upper(btrim(d.pan_number)) = ${pan}::text, false) AS pan
      FROM partner_applications pa
      JOIN dealers d ON d.dealer_id = pa.account_id
     WHERE pa.application_id <> ${app.id}::uuid
       AND (upper(btrim(d.gst_number)) = ${gst}::text
         OR upper(btrim(d.pan_number)) = ${pan}::text
         OR right(regexp_replace(d.owner_phone, '\\D', '', 'g'), 10) = ${phone}::text)
     ORDER BY 3 DESC, 4 DESC
     LIMIT 1
  `)) as unknown as Array<{ dealer_id: string; company_name: string | null; gst: boolean; pan: boolean }>;
  const r = rows[0];
  if (!r) return null;
  return { dealerCode: r.dealer_id, companyName: r.company_name, matchedOn: r.gst ? "GSTIN" : r.pan ? "PAN" : "mobile number" };
}

/** Is this account (dealer code) a Trontek one? */
export async function isTrontekAccount(accountId: string): Promise<boolean> {
  if (!(await hasTrontekTables())) return false;
  const [row] = await db
    .select({ id: partnerApplications.application_id })
    .from(partnerApplications)
    .where(eq(partnerApplications.account_id, accountId))
    .limit(1);
  return !!row;
}

/** The company name a dealer sees, e.g. "Trontek Finance". iTarang when it can't be read. */
export async function companyOf(accountId: string | null | undefined): Promise<"iTarang" | "Trontek"> {
  if (!accountId) return "iTarang";
  if (accountId === "ACC-TRONTEK-HOUSE") return "Trontek"; // a Trontek customer sent with no dealer (E-412)
  return (await isTrontekAccount(accountId).catch(() => false)) ? "Trontek" : "iTarang";
}

/** The company a customer file goes to, from its dealer. iTarang when it can't be read. */
export async function companyOfLead(leadId: string | null | undefined): Promise<"iTarang" | "Trontek"> {
  if (!leadId) return "iTarang";
  try {
    const rows = (await db.execute(sql`SELECT dealer_id FROM leads WHERE id = ${leadId} LIMIT 1`)) as unknown as Array<{ dealer_id: string | null }>;
    return await companyOf(rows[0]?.dealer_id);
  } catch {
    return "iTarang";
  }
}

/** After approval: which account the application became. */
export async function linkPartnerAccount(ex: Executor, applicationId: string, accountId: string): Promise<void> {
  await ex
    .update(partnerApplications)
    .set({ account_id: accountId, updated_at: new Date() })
    .where(eq(partnerApplications.application_id, applicationId));
}

/**
 * ORDER BY that puts iTarang accounts first. A dealer with both companies on one
 * mobile must keep reaching their iTarang menu on WhatsApp.
 */
export async function itarangFirst(accountId: SQL | AnyColumn): Promise<SQL[]> {
  if (!(await hasTrontekTables())) return [];
  return [sql`EXISTS (SELECT 1 FROM partner_applications pa WHERE pa.account_id = ${accountId})`];
}
