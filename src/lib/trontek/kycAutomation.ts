/**
 * Trontek's own KYC auto-approval setting. Same shape and rules as iTarang's
 * (lib/kyc/auto-approval-settings), stored in its own app_settings rows: one
 * default set by Trontek management, and optionally one per sales manager, which
 * replaces the default for that manager's team. iTarang's row never applies to a
 * Trontek customer, nor Trontek's to an iTarang one. Off until someone turns it on.
 */
import { and, eq, inArray, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { db } from "@/lib/db";
import { appSettings, partnerMembers } from "@/lib/db/schema";
import {
  normalizeKycAutoApprovalSettings,
  saveKycAutoApprovalSettings,
  type KycAutoApprovalSettings,
} from "@/lib/kyc/auto-approval-settings";
import { leadExecutive } from "./direct";
import { hasTrontekTables } from "./tables";

const DEFAULT_KEY = "kyc_auto_approval:trontek";
const keyFor = (managerId: string | null) => (managerId ? `${DEFAULT_KEY}:${managerId}` : DEFAULT_KEY);

export type TrontekKycSetting = { settings: KycAutoApprovalSettings; own: boolean };

/** What applies to this manager's team (null = the default). `own` = saved for them, not inherited. */
export async function trontekKycSetting(managerId: string | null): Promise<TrontekKycSetting> {
  const rows = await db
    .select({ key: appSettings.key, value: appSettings.value })
    .from(appSettings)
    .where(inArray(appSettings.key, [DEFAULT_KEY, keyFor(managerId)]));
  const own = rows.find((r) => r.key === keyFor(managerId));
  const row = own ?? rows.find((r) => r.key === DEFAULT_KEY);
  return { settings: normalizeKycAutoApprovalSettings(row?.value), own: !!own };
}

export async function saveTrontekKycSetting(managerId: string | null, patch: Record<string, unknown>) {
  const current = await trontekKycSetting(managerId);
  return saveKycAutoApprovalSettings(keyFor(managerId), normalizeKycAutoApprovalSettings(patch, current.settings));
}

/** The manager's team follows the default again. */
export async function clearTrontekKycSetting(managerId: string): Promise<void> {
  await db.delete(appSettings).where(eq(appSettings.key, keyFor(managerId)));
}

/** Active managers, and whether each has their own setting. */
export async function trontekManagersWithSetting() {
  return db
    .select({ id: partnerMembers.id, name: partnerMembers.full_name, own: sql<boolean>`${appSettings.key} IS NOT NULL` })
    .from(partnerMembers)
    .leftJoin(appSettings, sql`${appSettings.key} = ${`${DEFAULT_KEY}:`} || ${partnerMembers.id}::text`)
    .where(and(eq(partnerMembers.kind, "manager"), eq(partnerMembers.is_active, true)))
    .orderBy(partnerMembers.full_name);
}

/** The setting for one customer file, or null when it is iTarang's. */
export async function trontekKycSettingForLead(leadId: string): Promise<KycAutoApprovalSettings | null> {
  if (!(await hasTrontekTables())) return null;
  const [row] = (await db.execute(sql`
    SELECT mgr.id AS manager_id
      FROM leads tl
      JOIN partner_applications tpa ON tpa.account_id = tl.dealer_id
      LEFT JOIN partner_member_managers tmm ON tmm.executive_id = ${await leadExecutive()} AND tmm.effective_to IS NULL
      LEFT JOIN partner_members mgr ON mgr.id = tmm.manager_id AND mgr.is_active
     WHERE tl.id = ${leadId} LIMIT 1`)) as unknown as Array<{ manager_id: string | null }>;
  return row ? (await trontekKycSetting(row.manager_id)).settings : null;
}

export type KycSweepGroup = { settings: KycAutoApprovalSettings; covers: (leadIdColumn: SQLWrapper) => SQL };

/**
 * The timer's work, split by whose setting governs it. Every lead falls in exactly
 * one group: iTarang's, one manager's own, or Trontek's default.
 */
export async function kycSweepGroups(itarang: KycAutoApprovalSettings): Promise<KycSweepGroup[]> {
  if (!(await hasTrontekTables())) return [{ settings: itarang, covers: () => sql`true` }];

  const executive = await leadExecutive();
  const trontekLead = (leadId: SQLWrapper, manager: SQL) => sql`EXISTS (
    SELECT 1 FROM leads tl
      JOIN partner_applications tpa ON tpa.account_id = tl.dealer_id
      LEFT JOIN partner_member_managers tmm ON tmm.executive_id = ${executive} AND tmm.effective_to IS NULL
     WHERE tl.id = ${leadId} AND ${manager})`;

  const own = (await trontekManagersWithSetting()).filter((m) => m.own);
  const ownIds = own.length ? sql.join(own.map((m) => sql`${m.id}::uuid`), sql`, `) : null;
  return [
    { settings: itarang, covers: (id) => sql`NOT ${trontekLead(id, sql`true`)}` },
    {
      settings: (await trontekKycSetting(null)).settings,
      covers: (id) => trontekLead(id, ownIds ? or(sql`tmm.manager_id IS NULL`, sql`tmm.manager_id NOT IN (${ownIds})`)! : sql`true`),
    },
    ...(await Promise.all(
      own.map(async (m) => ({
        settings: (await trontekKycSetting(m.id)).settings,
        covers: (id: SQLWrapper) => trontekLead(id, sql`tmm.manager_id = ${m.id}::uuid`),
      })),
    )),
  ];
}
