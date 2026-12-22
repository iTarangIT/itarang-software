"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";

type Kind = "management" | "manager" | "executive";
type Member = {
  id: string;
  kind: Kind;
  employeeId: string;
  name: string;
  email: string | null;
  mobile: string | null;
  territory: string | null;
  code: string | null;
  isActive: boolean;
  loginEmail: string | null;
  managerId: string | null;
  webLink: string | null;
  whatsappLink: string | null;
};
type Check = {
  counts: { managers: number; executives: number; dealers: number };
  errors: Array<{ sheet: string; row: number; column: string; message: string }>;
  empty: boolean;
};

const KIND_LABEL: Record<Kind, string> = { management: "Management", manager: "Manager", executive: "Sales executive" };
const INPUT = "rounded border border-gray-300 px-3 py-2 text-sm";
const PRIMARY = "rounded-lg bg-[#0047AB] px-4 py-2 text-sm font-medium text-white disabled:opacity-60";
const SECONDARY = "rounded-lg border border-gray-300 px-4 py-2 text-sm disabled:opacity-60";
const LINK = "text-xs font-medium text-[#0047AB] hover:underline disabled:opacity-60";
const CARD = "rounded-lg border border-gray-200 bg-white";

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/admin/trontek/${path}`, { cache: "no-store", ...init });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.success) throw new Error(body?.error?.message ?? "Something went wrong. Please try again.");
  return body.data as T;
}
const send = <T,>(path: string, method: string, body: unknown) =>
  call<T>(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export default function TrontekTeam() {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [dealerHints, setDealerHints] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [password, setPassword] = useState<{ email: string; temporaryPassword: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await call<{ members: Member[]; dealerHints: number }>("members");
      setMembers(d.members);
      setDealerHints(d.dealerHints);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  /** Run one action, show its error, and reload the lists. Answers whether it worked. */
  const run = async (action: () => Promise<unknown>, done?: string): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      await load();
      if (done) setNotice(done);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const setActive = (m: Member) => {
    if (m.isActive && !window.confirm(`Switch off ${m.name}? ${m.kind === "executive" ? "They leave the owner lists, and their login (if any) stops working." : "They will not be able to sign in."}`)) return;
    void run(() => send("members", "PATCH", { id: m.id, active: !m.isActive }));
  };
  /** An executive's email is their login ID; it is added or changed here, on the same edit route the Trontek team page uses. */
  const setEmail = (m: Member) => {
    const email = window.prompt(`Email for ${m.name}. It becomes their CRM login ID.`, m.email ?? "")?.trim();
    if (!email || email.toLowerCase() === (m.email ?? "").toLowerCase()) return;
    void run(async () => {
      const res = await fetch(`/api/trontek/members/${m.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ edit: { name: m.name, employeeId: m.employeeId, mobile: m.mobile ?? "", territory: m.territory ?? "", email } }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.success) throw new Error(body?.error?.message ?? body?.message ?? "Could not save the email.");
    }, "Email saved.");
  };
  const login = (m: Member) => {
    if (m.loginEmail && !window.confirm(`Set a new temporary password for ${m.name}? The current one stops working.`)) return;
    void run(async () => setPassword(await send("logins", m.loginEmail ? "PATCH" : "POST", { memberId: m.id })));
  };
  const copy = (text: string, what: string) =>
    navigator.clipboard.writeText(text).then(
      () => setNotice(`${what} copied.`),
      () => setError("Could not copy. Select the text and copy it by hand."),
    );

  const leaders = (members ?? []).filter((m) => m.kind !== "executive");
  const executives = (members ?? []).filter((m) => m.kind === "executive");
  const managers = leaders.filter((m) => m.kind === "manager" && m.isActive);

  return (
    <div className="space-y-5">
      {error && <p role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="rounded border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
      {password && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
          <p className="font-semibold">Share this login now. The password is shown only once.</p>
          <p className="mt-2">Login ID: <b>{password.email}</b></p>
          <p>Temporary password: <code className="select-all text-base">{password.temporaryPassword}</code></p>
          <div className="mt-3 flex gap-4">
            <button type="button" className={LINK} onClick={() => copy(`Login ID: ${password.email}\nTemporary password: ${password.temporaryPassword}`, "Login")}>Copy</button>
            <button type="button" className={LINK} onClick={() => setPassword(null)}>Done</button>
          </div>
        </div>
      )}

      <ImportCard onSaved={(text) => { setNotice(text); void load(); }} />
      <AddForm managers={managers} busy={busy} onAdd={(body) => run(() => send("members", "POST", body), "Added.")} />

      {!members ? (
        !error && <p className="text-sm text-gray-500">Loading…</p>
      ) : (
        <>
          <Section title={`Managers and management (${leaders.length})`} head={["Name", "Role", "Employee ID", "Mobile", "Territory", "Team", "Login", ""]} empty="No managers yet.">
            {leaders.map((m) => (
              <tr key={m.id} className={m.isActive ? "" : "opacity-50"}>
                <td className="px-4 py-3 font-medium">{m.name}</td>
                <td className="px-4 py-3">{KIND_LABEL[m.kind]}</td>
                <td className="px-4 py-3">{m.employeeId}</td>
                <td className="px-4 py-3 tabular-nums">{m.mobile ?? "—"}</td>
                <td className="px-4 py-3">{m.territory ?? "—"}</td>
                <td className="px-4 py-3 tabular-nums">{m.kind === "manager" ? executives.filter((e) => e.isActive && e.managerId === m.id).length : "—"}</td>
                <td className="px-4 py-3">
                  <div className="text-xs text-gray-600">{m.loginEmail ?? m.email ?? "No email"}</div>
                  {m.isActive && (
                    <button type="button" disabled={busy} className={LINK} onClick={() => login(m)}>{m.loginEmail ? "New password" : "Create login"}</button>
                  )}
                </td>
                <td className="px-4 py-3 text-right"><button type="button" disabled={busy} className={LINK} onClick={() => setActive(m)}>{m.isActive ? "Switch off" : "Switch on"}</button></td>
              </tr>
            ))}
          </Section>

          <Section title={`Sales executives (${executives.length})`} head={["Name", "Employee ID", "Mobile", "Territory", "Reports to", "Code", "Login", ""]} empty="No sales executives yet.">
            {executives.map((m) => (
              <tr key={m.id} className={m.isActive ? "" : "opacity-50"}>
                <td className="px-4 py-3 font-medium">{m.name}</td>
                <td className="px-4 py-3">{m.employeeId}</td>
                <td className="px-4 py-3 tabular-nums">{m.mobile ?? "—"}</td>
                <td className="px-4 py-3">{m.territory ?? "—"}</td>
                <td className="px-4 py-3">
                  <select
                    className={INPUT}
                    aria-label={`Manager of ${m.name}`}
                    disabled={busy || !m.isActive}
                    value={managers.some((x) => x.id === m.managerId) ? m.managerId! : ""}
                    onChange={(e) => {
                      const to = managers.find((x) => x.id === e.target.value);
                      if (to && window.confirm(`Move ${m.name} to ${to.name}? Past results stay with the current manager.`)) {
                        void run(() => send("members", "PATCH", { id: m.id, managerId: to.id }));
                      }
                    }}
                  >
                    <option value="" disabled>Pick a manager</option>
                    {managers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select>
                </td>
                <td className="px-4 py-3 font-mono">{m.code ?? "—"}</td>
                <td className="px-4 py-3">
                  {/* 22 Dec 2026: an executive may sign in as an ASM, with their email as the login ID. */}
                  <div className="text-xs text-gray-600">{m.loginEmail ?? m.email ?? "No email"}</div>
                  {m.isActive && (
                    <div className="flex gap-3">
                      {!m.loginEmail && (
                        <button type="button" disabled={busy} className={LINK} onClick={() => setEmail(m)}>{m.email ? "Change email" : "Add email"}</button>
                      )}
                      {(m.loginEmail || m.email) && (
                        <button type="button" disabled={busy} className={LINK} onClick={() => login(m)}>{m.loginEmail ? "New password" : "Create login"}</button>
                      )}
                    </div>
                  )}
                </td>
                <td className="px-4 py-3 text-right"><button type="button" disabled={busy} className={LINK} onClick={() => setActive(m)}>{m.isActive ? "Switch off" : "Switch on"}</button></td>
              </tr>
            ))}
          </Section>
          <p className="text-sm text-gray-500">{dealerHints} dealer(s) from the master sheet are saved for matching. They are not CRM accounts.</p>
        </>
      )}
    </div>
  );
}

function Section({ title, head, empty, children }: { title: string; head: string[]; empty: string; children: ReactNode[] }) {
  return (
    <section>
      <h2 className="mb-2 text-lg font-semibold">{title}</h2>
      <div className={`overflow-x-auto ${CARD}`}>
        {children.length === 0 ? (
          <p className="p-6 text-sm text-gray-500">{empty}</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 text-xs text-gray-500">
              <tr>{head.map((h, i) => <th key={i} className="whitespace-nowrap px-4 py-3 font-semibold">{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-gray-100">{children}</tbody>
          </table>
        )}
      </div>
    </section>
  );
}

function AddForm({ managers, busy, onAdd }: { managers: Member[]; busy: boolean; onAdd: (body: unknown) => Promise<boolean> }) {
  const [kind, setKind] = useState<Kind>("executive");
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    if (await onAdd({ ...values, kind })) form.reset();
  };
  return (
    <details className={CARD}>
      <summary className="cursor-pointer p-4 text-sm font-semibold">Add one person</summary>
      <form onSubmit={submit} className="grid gap-3 px-4 pb-4 sm:grid-cols-2 lg:grid-cols-4">
        <select aria-label="Role" className={INPUT} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
          {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </select>
        <input name="name" required aria-label="Full name" placeholder="Full name" className={INPUT} />
        <input name="employeeId" required aria-label="Employee ID" placeholder="Employee ID" className={INPUT} />
        <input name="mobile" required inputMode="numeric" aria-label="Mobile number" placeholder="Mobile number" className={INPUT} />
        <input name="territory" aria-label="Territory" placeholder="Territory" className={INPUT} />
        {kind === "executive" ? (
          <>
            <select key="manager" name="managerId" required aria-label="Reports to" defaultValue="" className={INPUT}>
              <option value="" disabled>Reports to…</option>
              {managers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
            <input key="exec-email" name="email" type="email" aria-label="Email (optional)" placeholder="Email (optional, for a login)" className={INPUT} />
          </>
        ) : (
          <input key="email" name="email" type="email" required aria-label="Official email" placeholder="Official email (login ID)" className={INPUT} />
        )}
        <button type="submit" disabled={busy} className={PRIMARY}>Add</button>
      </form>
    </details>
  );
}

function ImportCard({ onSaved }: { onSaved: (text: string) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Changing the key empties the file input, so the same file can be picked again after a fix.
  const [inputKey, setInputKey] = useState(0);

  const post = async <T,>(f: File, save: boolean) => {
    const form = new FormData();
    form.set("file", f);
    if (save) form.set("save", "yes");
    return call<T>("import", { method: "POST", body: form });
  };
  const pick = async (f: File | null) => {
    setFile(f);
    setCheck(null);
    setError(null);
    if (!f) return;
    setBusy(true);
    try {
      setCheck(await post<Check>(f, false));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    setInputKey((k) => k + 1);
    setFile(null);
    setCheck(null);
    setError(null);
  };
  const save = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const d = await post<{ result: { added: number; updated: number; dealers: number } }>(file, true);
      close();
      onSaved(`Saved: ${d.result.added} people added, ${d.result.updated} updated, ${d.result.dealers} dealers for matching.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={`${CARD} space-y-3 p-4`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">Master data from Trontek</h2>
          <p className="text-sm text-gray-500">Send Trontek the template, then upload the filled file. You see a check before anything is saved.</p>
        </div>
        <a href="/api/admin/trontek/template" className={SECONDARY}>Download template</a>
      </div>
      <input key={inputKey} type="file" accept=".xlsx" aria-label="Filled master-data file" disabled={busy} onChange={(e) => void pick(e.target.files?.[0] ?? null)} className="text-sm" />
      {busy && <p className="text-sm text-gray-500">Working…</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {check && (
        <div className="space-y-3">
          <p className="text-sm">
            Found {check.counts.managers} manager(s), {check.counts.executives} sales executive(s) and {check.counts.dealers} dealer(s).
            {check.empty ? " There is nothing to save." : check.errors.length ? ` Fix ${check.errors.length} problem(s) and choose the file again.` : " No problems found."}
          </p>
          {check.errors.length > 0 && (
            <div className="max-h-72 overflow-auto rounded border border-red-200">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 bg-red-50 text-xs text-red-800">
                  <tr>{["Sheet", "Row", "Column", "Problem"].map((h) => <th key={h} className="px-3 py-2">{h}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {check.errors.map((x, i) => (
                    <tr key={i}>
                      <td className="px-3 py-2">{x.sheet}</td>
                      <td className="px-3 py-2 tabular-nums">{x.row}</td>
                      <td className="px-3 py-2">{x.column}</td>
                      <td className="px-3 py-2">{x.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex gap-3">
            {!check.empty && check.errors.length === 0 && <button type="button" disabled={busy} onClick={() => void save()} className={PRIMARY}>Save</button>}
            <button type="button" disabled={busy} onClick={close} className={SECONDARY}>Cancel</button>
          </div>
        </div>
      )}
    </section>
  );
}
