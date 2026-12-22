/**
 * /trontek — home of the Trontek manager and management logins (E-410).
 * The team. Counts per executive are at /trontek/performance.
 */
import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { requireRole } from "@/lib/auth-utils";
import { db } from "@/lib/db";
import { partnerMemberManagers, partnerMembers, users } from "@/lib/db/schema";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { webLink, whatsappLink } from "@/lib/trontek/codes";
import { trontekScopeFor } from "@/lib/trontek/scope";
import { hasTrontekTables, hasTrontekWhatsapp } from "@/lib/trontek/tables";
import { whatsappNumbers } from "@/lib/trontek/whatsappTeam";
import TeamBoard from "./TeamBoard";

export const dynamic = "force-dynamic";
export const metadata = { title: "Trontek" };

export default async function TrontekHomePage() {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const ready = await hasTrontekTables();
  const scope = ready ? await trontekScopeFor(user) : null;

  const manager = alias(partnerMembers, "manager");
  const base = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || "https://crm.itarang.com";

  const waLink = (code: string) => whatsappLink(code, process.env.WHATSAPP_ONBOARDING_NUMBER);

  // Management picks the manager; a manager adds to their own team only.
  const managers =
    scope?.kind === "all"
      ? await db
          .select({
            id: partnerMembers.id,
            name: partnerMembers.full_name,
            employeeId: partnerMembers.employee_id,
            mobile: partnerMembers.mobile,
            territory: partnerMembers.territory,
            email: partnerMembers.email,
            loginEmail: users.email,
          })
          .from(partnerMembers)
          .leftJoin(users, eq(users.id, partnerMembers.user_id))
          .where(and(eq(partnerMembers.kind, "manager"), eq(partnerMembers.is_active, true)))
          .orderBy(asc(partnerMembers.full_name))
      : null;

  const team =
    !scope || (scope.kind === "team" && scope.executiveIds.length === 0)
      ? []
      : await db
          .select({
            id: partnerMembers.id,
            name: partnerMembers.full_name,
            employeeId: partnerMembers.employee_id,
            mobile: partnerMembers.mobile,
            territory: partnerMembers.territory,
            code: partnerMembers.code,
            email: partnerMembers.email,
            // 22 Dec 2026: their sign-in, if any, is an ASM login on their own id.
            loginEmail: users.email,
            managerId: manager.id,
            managerName: manager.full_name,
          })
          .from(partnerMembers)
          .leftJoin(
            partnerMemberManagers,
            and(eq(partnerMemberManagers.executive_id, partnerMembers.id), isNull(partnerMemberManagers.effective_to)),
          )
          .leftJoin(manager, eq(manager.id, partnerMemberManagers.manager_id))
          .leftJoin(users, and(eq(users.id, partnerMembers.id), eq(users.role, "asm")))
          .where(
            and(
              eq(partnerMembers.kind, "executive"),
              eq(partnerMembers.is_active, true),
              scope.kind === "team" ? inArray(partnerMembers.id, scope.executiveIds) : undefined,
            ),
          )
          .orderBy(asc(partnerMembers.full_name));

  const [whatsappReady, onWhatsapp, removed] = ready
    ? await Promise.all([hasTrontekWhatsapp(), whatsappNumbers(team.map((e) => e.id)), scope?.kind === "all" ? removedPeople() : []])
    : [false, new Map<string, string>(), []];

  if (!scope) {
    return (
      <main className="mx-auto max-w-7xl p-6">
        <p className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
          {ready ? "Your login is not linked to the Trontek team yet. Please contact iTarang." : "The Trontek module is not set up on this environment yet."}
        </p>
      </main>
    );
  }
  return (
    <main className="mx-auto max-w-7xl p-6">
      <TeamBoard
        managers={managers?.map(({ loginEmail, ...m }) => ({ ...m, kind: "manager" as const, email: loginEmail ?? m.email, hasLogin: !!loginEmail })) ?? null}
        team={team.map(({ loginEmail, ...e }) => ({
          ...e,
          email: loginEmail ?? e.email,
          hasLogin: !!loginEmail,
          kind: "executive" as const,
          onWhatsapp: onWhatsapp.has(e.id),
          webLink: e.code ? webLink(e.code, base) : null,
          whatsappLink: e.code ? waLink(e.code) : null,
        }))}
        removed={removed}
        whatsappReady={whatsappReady}
      />
    </main>
  );
}

function removedPeople() {
  return db
    .select({ id: partnerMembers.id, name: partnerMembers.full_name, employeeId: partnerMembers.employee_id, kind: partnerMembers.kind })
    .from(partnerMembers)
    .where(and(ne(partnerMembers.kind, "management"), eq(partnerMembers.is_active, false)))
    .orderBy(asc(partnerMembers.full_name));
}
