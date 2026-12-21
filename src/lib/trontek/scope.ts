/** Loads the facts for scopeRules.ts. Server only. */
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { partnerMemberManagers, partnerMembers, partnerOrgs } from "@/lib/db/schema";
import { isTrontekRole } from "./accessRules";
import { decideTrontekScope, type TrontekScope } from "./scopeRules";
import { hasTrontekTables } from "./tables";

/** Null = no access. Always derived from the signed-in user, never from the request. */
export async function trontekScopeFor(user: { id: string; role: string | null }): Promise<TrontekScope | null> {
  if (!isTrontekRole(user.role)) return decideTrontekScope({ role: user.role, member: null, executiveIds: [] });
  if (!(await hasTrontekTables())) return null;

  const [member] = await db
    .select({ id: partnerMembers.id, kind: partnerMembers.kind, isActive: partnerMembers.is_active })
    .from(partnerMembers)
    .innerJoin(partnerOrgs, eq(partnerOrgs.id, partnerMembers.org_id))
    .where(and(eq(partnerMembers.user_id, user.id), eq(partnerOrgs.slug, "trontek"), eq(partnerOrgs.is_active, true)))
    .limit(1);

  const team =
    member?.kind === "manager"
      ? await db
          .select({ id: partnerMemberManagers.executive_id })
          .from(partnerMemberManagers)
          .where(and(eq(partnerMemberManagers.manager_id, member.id), isNull(partnerMemberManagers.effective_to)))
      : [];

  return decideTrontekScope({ role: user.role, member: member ?? null, executiveIds: team.map((r) => r.id) });
}
