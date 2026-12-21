/**
 * /trontek — home of the Trontek manager and management logins (E-410).
 * Shows the team for now; the performance dashboard replaces it in Phase 5.
 */
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { requireRole } from "@/lib/auth-utils";
import { db } from "@/lib/db";
import { partnerMemberManagers, partnerMembers, users } from "@/lib/db/schema";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { webLink, whatsappLink } from "@/lib/trontek/codes";
import { trontekScopeFor } from "@/lib/trontek/scope";
import { hasTrontekTables, hasTrontekWhatsapp } from "@/lib/trontek/tables";
import { whatsappNumbers } from "@/lib/trontek/whatsappTeam";
import AddPerson from "./AddPerson";
import CopyLink from "./CopyLink";
import ManagerLogin from "./ManagerLogin";
import WhatsappAccess from "./WhatsappAccess";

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
            mobile: partnerMembers.mobile,
            territory: partnerMembers.territory,
            code: partnerMembers.code,
            designation: partnerMembers.designation,
            managerId: manager.id,
            managerName: manager.full_name,
          })
          .from(partnerMembers)
          .leftJoin(
            partnerMemberManagers,
            and(eq(partnerMemberManagers.executive_id, partnerMembers.id), isNull(partnerMemberManagers.effective_to)),
          )
          .leftJoin(manager, eq(manager.id, partnerMemberManagers.manager_id))
          .where(
            and(
              eq(partnerMembers.kind, "executive"),
              eq(partnerMembers.is_active, true),
              scope.kind === "team" ? inArray(partnerMembers.id, scope.executiveIds) : undefined,
            ),
          )
          .orderBy(asc(partnerMembers.full_name));

  const [whatsappReady, onWhatsapp] = ready
    ? await Promise.all([hasTrontekWhatsapp(), whatsappNumbers(team.map((e) => e.id))])
    : [false, new Map<string, string>()];

  const message = !ready
    ? "The Trontek module is not set up on this environment yet."
    : !scope
      ? "Your login is not linked to the Trontek team yet. Please contact iTarang."
      : team.length === 0
        ? "No ASMs or sales executives have been added yet."
        : null;

  return (
    <main className="mx-auto max-w-6xl p-6">
      <h1 className="text-2xl font-bold text-slate-900">{scope?.kind === "team" ? "My team" : "Trontek team"}</h1>
      <p className="mt-1 text-sm text-slate-500">{managers ? "Sales managers, their ASMs and sales executives, and the codes shared with dealers." : "ASMs and sales executives, and the codes they share with dealers."}</p>

      {scope && (
        <div className="mt-4">
          <AddPerson managers={managers?.map((m) => ({ id: m.id, name: m.name })) ?? null} />
        </div>
      )}

      {managers && (
        <section className="mt-6">
          <h2 className="text-lg font-semibold text-slate-900">Sales managers ({managers.length})</h2>
          {managers.length === 0 ? (
            <p className="mt-2 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">No sales managers yet. Add one first, so ASMs and sales executives have someone to report to.</p>
          ) : (
            <div className="mt-2 overflow-x-auto rounded-xl border border-slate-200 bg-white">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 text-xs text-slate-500">
                  <tr>
                    {["Name", "Employee ID", "Mobile", "Territory", "Team", "Login"].map((h) => (
                      <th key={h} className="px-4 py-3 font-semibold">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {managers.map((m) => (
                    <tr key={m.id}>
                      <td className="px-4 py-3 font-medium text-slate-900">{m.name}</td>
                      <td className="px-4 py-3">{m.employeeId}</td>
                      <td className="px-4 py-3 tabular-nums">{m.mobile ?? "—"}</td>
                      <td className="px-4 py-3">{m.territory ?? "—"}</td>
                      <td className="px-4 py-3 tabular-nums">{team.filter((e) => e.managerId === m.id).length}</td>
                      <td className="px-4 py-3">
                        <ManagerLogin id={m.id} name={m.name} email={m.loginEmail ?? m.email} hasLogin={!!m.loginEmail} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <h2 className="mt-6 text-lg font-semibold text-slate-900">ASMs and sales executives ({team.length})</h2>
        </section>
      )}

      {message ? (
        <p className={`${managers ? "mt-2" : "mt-6"} rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600`}>{message}</p>
      ) : (
        <div className={`${managers ? "mt-2" : "mt-6"} overflow-x-auto rounded-xl border border-slate-200 bg-white`}>
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-3 font-semibold">Name</th>
                <th className="px-4 py-3 font-semibold">Role</th>
                {managers && <th className="px-4 py-3 font-semibold">Reports to</th>}
                <th className="px-4 py-3 font-semibold">Mobile</th>
                <th className="px-4 py-3 font-semibold">WhatsApp access</th>
                <th className="px-4 py-3 font-semibold">Territory</th>
                <th className="px-4 py-3 font-semibold">Code</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {team.map((e) => (
                <tr key={e.id}>
                  <td className="px-4 py-3 font-medium text-slate-900">{e.name}</td>
                  <td className="px-4 py-3">{e.designation ?? "Sales executive"}</td>
                  {managers && <td className="px-4 py-3">{e.managerName ?? "—"}</td>}
                  <td className="px-4 py-3 tabular-nums">{e.mobile ?? "—"}</td>
                  <td className="px-4 py-3">
                    {whatsappReady ? <WhatsappAccess id={e.id} mobile={e.mobile} active={onWhatsapp.get(e.id) ?? null} /> : "Not set up yet"}
                  </td>
                  <td className="px-4 py-3">{e.territory ?? "—"}</td>
                  <td className="px-4 py-3">
                    <div className="font-mono">{e.code ?? "—"}</div>
                    {e.code && <CopyLink url={webLink(e.code, base)} label="Copy web link" />}
                    {e.code && waLink(e.code) && <CopyLink url={waLink(e.code)!} label="Copy WhatsApp link" />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
