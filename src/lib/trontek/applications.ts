/**
 * Which dealer onboardings a Trontek login may view. Server only.
 *
 * 22 Dec 2026: Trontek is a sales team inside iTarang's flow. A dealer is
 * credited to a Trontek sales executive when
 *   1. iTarang's Sales Head picked the executive as the dealer's salesperson at
 *      dealer validation (salesperson_user_id: the executive's login-less users
 *      row has the same id as their partner_members row, executiveUser.ts), or
 *   2. no salesperson is picked yet and the executive's WhatsApp number started
 *      it (onboarding_operator_id -> whatsapp_operators.user_id), or
 *   3. an onboarding from the earlier separate flow (partner_applications).
 * Everything else about the dealer is iTarang's own, unchanged.
 */
import { eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { dealerOnboardingApplications } from "@/lib/db/schema";
import { trontekScopeFor } from "./scope";
import type { TrontekScope } from "./scopeRules";
import { hasTrontekTables } from "./tables";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The executive (partner_members.id) a dealer onboarding is credited to, as SQL. Null = nobody of Trontek's. */
export function creditedDealerExecutive(): SQL<string | null> {
  const app = dealerOnboardingApplications;
  return sql<string | null>`COALESCE(
    ${app.salesperson_user_id},
    -- The Trontek executive behind the WhatsApp number (E-411), even when the
    -- number was added before it was linked to their users row. A dealer the
    -- number started before it joined Trontek stays iTarang's.
    (SELECT po.member_id FROM partner_operators po
      WHERE po.operator_id = ${app.onboarding_operator_id} AND ${app.created_at} >= po.created_at),
    (SELECT wo.user_id FROM whatsapp_operators wo WHERE wo.id = ${app.onboarding_operator_id}),
    (SELECT pa.executive_id FROM partner_applications pa WHERE pa.application_id = ${app.id})
  )`;
}

/** Filter on dealer_onboarding_applications: what this Trontek scope may view. */
export function inTrontekScope(scope: TrontekScope): SQL {
  const credited = creditedDealerExecutive();
  if (scope.kind === "all") {
    return sql`EXISTS (SELECT 1 FROM partner_members pm WHERE pm.kind = 'executive' AND pm.id = ${credited})`;
  }
  if (!scope.executiveIds.length) return sql`false`;
  return sql`${credited} IN (${sql.join(scope.executiveIds.map((id) => sql`${id}::uuid`), sql`, `)})`;
}

/** May this Trontek login view this onboarding? */
export async function trontekCoversApplication(
  user: { id: string; role: string | null },
  applicationId: string,
): Promise<boolean> {
  if (!UUID_RE.test(applicationId) || !(await hasTrontekTables())) return false;
  const scope = await trontekScopeFor(user);
  if (!scope) return false;
  const [row] = await db
    .select({ id: dealerOnboardingApplications.id })
    .from(dealerOnboardingApplications)
    .where(sql`${eq(dealerOnboardingApplications.id, applicationId)} AND ${inTrontekScope(scope)}`)
    .limit(1);
  return !!row;
}

/** Every file is iTarang's now (22 Dec 2026). Kept so the WhatsApp wording reads the same. */
export async function companyOf(accountId: string | null | undefined): Promise<"iTarang"> {
  void accountId;
  return "iTarang";
}

/** As companyOf, for a customer file. */
export async function companyOfLead(leadId: string | null | undefined): Promise<"iTarang"> {
  void leadId;
  return "iTarang";
}
