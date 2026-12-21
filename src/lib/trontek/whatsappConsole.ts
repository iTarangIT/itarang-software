/**
 * The WhatsApp console (conversations, customer leads, onboarding team) for a
 * Trontek login. The screens and APIs are iTarang's; these narrow them to the
 * caller's own Trontek team. Server only.
 */
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { partnerOperators, whatsappOnboardingSessions, whatsappOperators } from "@/lib/db/schema";
import { isTrontekRole } from "./accessRules";
import { trontekScopeFor } from "./scope";
import type { TrontekScope } from "./scopeRules";
import { hasTrontekWhatsapp } from "./tables";
import { TeamError } from "./team";

/** Null = iTarang staff: no narrowing. A Trontek login always gets a scope, or is refused. */
export async function whatsappConsoleScope(user: { id: string; role: string | null }): Promise<TrontekScope | null> {
  if (!isTrontekRole(user.role)) return null;
  const scope = await trontekScopeFor(user);
  if (!scope) throw new TeamError("Your login is not linked to the Trontek team yet.", 403);
  return scope;
}

/**
 * A salesperson's own chat (menu, customer KYC) may be read by their Trontek team
 * from the day the number joined it: the number may have chatted with iTarang
 * before that. Null = not a salesperson of this team.
 */
export async function salespersonChatSince(scope: TrontekScope, operatorId: string | null): Promise<Date | null> {
  if (!operatorId) return null;
  const [row] = await db
    .select({ since: partnerOperators.created_at })
    .from(partnerOperators)
    .innerJoin(whatsappOperators, eq(whatsappOperators.id, partnerOperators.operator_id))
    .where(and(eq(partnerOperators.operator_id, operatorId), await operatorsInScope(scope)))
    .limit(1);
  return row?.since ?? null;
}

/** Each salesperson's own chat, by operator id. */
export async function salespersonChats(operatorIds: string[]): Promise<Map<string, string>> {
  if (!operatorIds.length) return new Map();
  const rows = await db
    .select({ id: whatsappOnboardingSessions.id, operatorId: whatsappOnboardingSessions.operator_id })
    .from(whatsappOnboardingSessions)
    .where(
      and(
        inArray(whatsappOnboardingSessions.operator_id, operatorIds),
        eq(whatsappOnboardingSessions.session_kind, "operator_hub"),
      ),
    )
    .orderBy(desc(whatsappOnboardingSessions.created_at));
  // Newest first, so the newest one is written last.
  return new Map(rows.reverse().flatMap((r) => (r.operatorId ? [[r.operatorId, r.id] as const] : [])));
}

/** WHERE clause on whatsapp_operators: the numbers of the salespeople in this scope. */
export async function operatorsInScope(scope: TrontekScope): Promise<SQL> {
  if (!(await hasTrontekWhatsapp())) return sql`false`;
  if (scope.kind === "all") return sql`${whatsappOperators.id} IN (SELECT po.operator_id FROM partner_operators po)`;
  if (!scope.executiveIds.length) return sql`false`;
  return sql`${whatsappOperators.id} IN (SELECT po.operator_id FROM partner_operators po
    WHERE po.member_id IN (${sql.join(scope.executiveIds.map((id) => sql`${id}::uuid`), sql`, `)}))`;
}
