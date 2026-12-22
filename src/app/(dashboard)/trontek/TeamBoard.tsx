"use client";

// The team page: managers as cards, executives as a table, with add, edit,
// delete and restore. `managers` is null for a manager, who sees only their own team.
import { MapPin, MessageCircle, Pencil, Phone, RotateCcw, Search, Trash2, UserPlus, UserRound, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";

import CopyLink from "./CopyLink";
import ManagerLogin from "./ManagerLogin";
import { PRIMARY, teamApi } from "./Modal";
import PersonDialog, { type Person } from "./PersonDialog";
import RemoveDialog from "./RemoveDialog";
import WhatsappAccess from "./WhatsappAccess";

export type Manager = Person & { kind: "manager"; hasLogin: boolean };
export type Executive = Person & {
  kind: "executive";
  /** 22 Dec 2026: an ASM login of their own. */
  hasLogin: boolean;
  managerName: string | null;
  code: string | null;
  webLink: string | null;
  whatsappLink: string | null;
};
export type Removed = { id: string; name: string; employeeId: string; kind: string };

const TINTS = [
  "bg-blue-100 text-blue-800",
  "bg-violet-100 text-violet-800",
  "bg-emerald-100 text-emerald-800",
  "bg-amber-100 text-amber-800",
  "bg-rose-100 text-rose-800",
  "bg-cyan-100 text-cyan-800",
];

function Avatar({ name, large }: { name: string; large?: boolean }) {
  const tint = TINTS[[...name].reduce((n, c) => n + c.charCodeAt(0), 0) % TINTS.length];
  const letters = name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  return (
    <span aria-hidden className={`flex shrink-0 items-center justify-center rounded-full font-bold ${tint} ${large ? "h-12 w-12 text-base" : "h-10 w-10 text-sm"}`}>
      {letters}
    </span>
  );
}

function Stat({ icon, label, value, tint }: { icon: ReactNode; label: string; value: string; tint: string }) {
  return (
    <div className="flex items-center gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <span className={`flex h-12 w-12 items-center justify-center rounded-xl ${tint}`}>{icon}</span>
      <div>
        <p className="text-2xl font-bold tabular-nums text-slate-900">{value}</p>
        <p className="text-sm text-slate-500">{label}</p>
      </div>
    </div>
  );
}

function Actions({ name, onEdit, onDelete }: { name: string; onEdit: () => void; onDelete: () => void }) {
  const base = "inline-flex items-center gap-1.5 rounded-lg border bg-white px-2.5 py-1.5 text-xs font-semibold transition-colors";
  return (
    <div className="flex shrink-0 gap-2">
      <button type="button" aria-label={`Edit ${name}`} onClick={onEdit} className={`${base} border-slate-200 text-slate-700 hover:border-[#0047AB] hover:text-[#0047AB]`}>
        <Pencil className="h-3.5 w-3.5" /> Edit
      </button>
      <button type="button" aria-label={`Delete ${name}`} onClick={onDelete} className={`${base} border-red-200 text-red-700 hover:bg-red-50`}>
        <Trash2 className="h-3.5 w-3.5" /> Delete
      </button>
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="mt-3 rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-600">{children}</p>;
}

function Heading({ title, count }: { title: string; count: number }) {
  return (
    <h2 className="flex items-center gap-2 text-lg font-bold text-slate-900">
      {title}
      <span className="rounded-full bg-slate-200 px-2.5 py-0.5 text-sm font-semibold tabular-nums text-slate-700">{count}</span>
    </h2>
  );
}

export default function TeamBoard({ managers, team, removed, whatsappReady }: {
  managers: Manager[] | null;
  team: Executive[];
  removed: Removed[];
  whatsappReady: boolean;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<Person | "new" | null>(null);
  const [removing, setRemoving] = useState<Person | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);

  const needle = query.trim().toLowerCase();
  const matches = (p: Person, ...more: Array<string | null>) =>
    !needle || [p.name, p.employeeId, p.mobile, p.territory, p.email, ...more].some((v) => v?.toLowerCase().includes(needle));
  const shownManagers = (managers ?? []).filter((m) => matches(m));
  const shownTeam = team.filter((e) => matches(e, e.code, e.managerName));
  const teamOf = (id: string) => team.filter((e) => e.managerId === id).length;
  const managerNames = managers?.map((m) => ({ id: m.id, name: m.name })) ?? null;

  const restore = async (r: Removed) => {
    setRestoring(r.id);
    try {
      await teamApi(`members/${r.id}`, "PATCH", { restore: true });
      toast.success(`${r.name} is back in the team`);
      router.refresh();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setRestoring(null);
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">{managers ? "Trontek team" : "My team"}</h1>
          <p className="mt-1 text-sm text-slate-500">
            {managers ? "Sales managers, their sales executives, and the codes shared with dealers." : "Sales executives, and the codes they share with dealers."}
          </p>
        </div>
        <button type="button" onClick={() => setEditing("new")} className={`${PRIMARY} inline-flex items-center gap-2 shadow-sm`}>
          <UserPlus className="h-4 w-4" /> {managers ? "Add person" : "Add sales executive"}
        </button>
      </div>

      <div className={`mt-6 grid gap-4 ${managers ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
        {managers && <Stat icon={<UserRound className="h-6 w-6" />} label="Sales managers" value={String(managers.length)} tint="bg-blue-50 text-[#0047AB]" />}
        <Stat icon={<Users className="h-6 w-6" />} label="Sales executives" value={String(team.length)} tint="bg-violet-50 text-violet-700" />
        <Stat
          icon={<MessageCircle className="h-6 w-6" />}
          label="On WhatsApp"
          value={`${team.filter((e) => e.onWhatsapp).length} of ${team.length}`}
          tint="bg-emerald-50 text-emerald-700"
        />
      </div>

      {(managers?.length ?? 0) + team.length > 0 && (
        <div className="relative mt-6 max-w-md">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search the team"
            placeholder="Search name, mobile, employee ID or code"
            className="w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-10 pr-3 text-sm text-slate-900 shadow-sm outline-none focus:border-[#0047AB] focus:ring-2 focus:ring-[#0047AB]/20"
          />
        </div>
      )}

      {managers && (
        <section className="mt-8">
          <Heading title="Sales managers" count={managers.length} />
          {shownManagers.length === 0 ? (
            <Empty>
              {managers.length ? "No manager matches your search." : "No sales managers yet. Add one first, so sales executives have someone to report to."}
            </Empty>
          ) : (
            <div className="mt-3 grid gap-4 lg:grid-cols-2">
              {shownManagers.map((m) => (
                <article key={m.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <Avatar name={m.name} large />
                      <div className="min-w-0">
                        <h3 className="truncate font-bold text-slate-900">{m.name}</h3>
                        <p className="text-sm text-slate-500">{m.employeeId}</p>
                      </div>
                    </div>
                    <Actions name={m.name} onEdit={() => setEditing(m)} onDelete={() => setRemoving(m)} />
                  </div>
                  <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-600">
                    <span className="inline-flex items-center gap-1.5 tabular-nums"><Phone className="h-4 w-4 text-slate-400" /> {m.mobile ?? "No mobile"}</span>
                    <span className="inline-flex items-center gap-1.5"><Users className="h-4 w-4 text-slate-400" /> {teamOf(m.id)} in team</span>
                    {m.territory && <span className="inline-flex items-center gap-1.5"><MapPin className="h-4 w-4 text-slate-400" /> {m.territory}</span>}
                  </div>
                  <div className="mt-4 border-t border-slate-100 pt-3 text-sm text-slate-700">
                    <ManagerLogin id={m.id} name={m.name} email={m.email ?? null} hasLogin={m.hasLogin} />
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      <section className="mt-8">
        <Heading title="Sales executives" count={team.length} />
        {shownTeam.length === 0 ? (
          <Empty>{team.length ? "No sales executive matches your search." : "No sales executives have been added yet."}</Empty>
        ) : (
          <div className="relative mt-3 overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                <tr>
                  {["Name", ...(managers ? ["Reports to"] : []), "Mobile", "WhatsApp", "Login", "Code"].map((h) => (
                    <th key={h} className="whitespace-nowrap px-5 py-3 font-semibold">{h}</th>
                  ))}
                  <th className="px-5 py-3"><span className="sr-only">Edit or delete</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shownTeam.map((e) => (
                  <tr key={e.id} className="transition-colors hover:bg-slate-50">
                    <td className="px-5 py-4">
                      <div className="flex items-center gap-3">
                        <Avatar name={e.name} />
                        <div>
                          <p className="font-semibold text-slate-900">{e.name}</p>
                          <p className="text-xs text-slate-500">{[e.employeeId, e.territory].filter(Boolean).join(" · ")}</p>
                        </div>
                      </div>
                    </td>
                    {managers && <td className="px-5 py-4 text-slate-700">{e.managerName ?? "—"}</td>}
                    <td className="px-5 py-4 tabular-nums text-slate-700">{e.mobile ?? "—"}</td>
                    <td className="px-5 py-4">
                      {whatsappReady ? <WhatsappAccess id={e.id} name={e.name} mobile={e.mobile} active={!!e.onWhatsapp} /> : "Not set up yet"}
                    </td>
                    <td className="px-5 py-4 text-slate-700">
                      <ManagerLogin id={e.id} name={e.name} email={e.email ?? null} hasLogin={e.hasLogin} />
                      {!e.hasLogin && !e.email && <p className="text-xs text-slate-400">Add an email (Edit) to give a login</p>}
                    </td>
                    <td className="px-5 py-4">
                      <span className="whitespace-nowrap rounded-lg bg-slate-100 px-2 py-1 font-mono text-xs font-semibold text-slate-800">{e.code ?? "—"}</span>
                      <div className="mt-2 whitespace-nowrap">
                        {e.webLink && <CopyLink url={e.webLink} label="Copy web link" />}
                        {e.whatsappLink && <CopyLink url={e.whatsappLink} label="Copy WhatsApp link" />}
                      </div>
                    </td>
                    <td className="px-5 py-4">
                      <div className="flex justify-end">
                        <Actions name={e.name} onEdit={() => setEditing(e)} onDelete={() => setRemoving(e)} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {removed.length > 0 && (
        <details className="mt-8 rounded-2xl border border-slate-200 bg-white shadow-sm">
          <summary className="cursor-pointer px-5 py-4 text-sm font-semibold text-slate-700">Deleted people ({removed.length})</summary>
          <ul className="divide-y divide-slate-100 border-t border-slate-100">
            {removed.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
                <span>
                  <b className="font-semibold text-slate-800">{r.name}</b>{" "}
                  <span className="text-slate-500">· {r.employeeId} · {r.kind === "manager" ? "Sales manager" : "Sales executive"}</span>
                </span>
                <button
                  type="button"
                  disabled={restoring === r.id}
                  onClick={() => void restore(r)}
                  aria-label={`Restore ${r.name}`}
                  className="inline-flex items-center gap-1.5 font-semibold text-[#0047AB] disabled:opacity-60"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> {restoring === r.id ? "Restoring…" : "Restore"}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {editing && <PersonDialog person={editing === "new" ? null : editing} managers={managerNames} onClose={() => setEditing(null)} />}
      {removing && (
        <RemoveDialog
          person={removing}
          teamSize={removing.kind === "manager" ? teamOf(removing.id) : 0}
          otherManagers={(managerNames ?? []).filter((m) => m.id !== removing.id)}
          onClose={() => setRemoving(null)}
        />
      )}
    </>
  );
}
