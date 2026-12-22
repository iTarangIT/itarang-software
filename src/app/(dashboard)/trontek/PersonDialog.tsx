"use client";

// E-410 — add or edit one person. `managers` is null for a manager, whose
// people always stay in their own team. Management adds sales managers too;
// each gets a login.
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import Modal, { INPUT, PRIMARY, SECONDARY, teamApi } from "./Modal";
import NewLogin, { type Login } from "./NewLogin";

const MANAGER = "Sales manager";
const LABEL = "text-sm font-medium text-slate-700";

export type Person = {
  id: string;
  kind: "manager" | "executive";
  name: string;
  employeeId: string;
  mobile: string | null;
  territory: string | null;
  email?: string | null;
  managerId?: string | null;
  onWhatsapp?: boolean;
};

export default function PersonDialog({ person, managers, onClose }: {
  /** Null = add someone new. */
  person: Person | null;
  managers: Array<{ id: string; name: string }> | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [login, setLogin] = useState<Login | null>(null);
  // An executive needs a manager to report to, so the first person is a manager.
  const [role, setRole] = useState(person?.kind === "manager" || managers?.length === 0 ? MANAGER : "Sales executive");
  const isManager = role === MANAGER;
  const managerId = person?.managerId ?? "";

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { whatsapp, ...values } = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    setError(null);
    try {
      if (person) {
        await teamApi(`members/${person.id}`, "PATCH", { edit: values });
        toast.success("Changes saved");
      } else {
        const added = await teamApi<{ code?: string; login?: Login }>(
          "members",
          "POST",
          isManager ? { ...values, kind: "manager" } : { ...values, whatsapp: !!whatsapp },
        );
        toast.success(isManager ? `${values.name} added` : `${values.name} added. Code: ${added.code}`);
        if (added.login) {
          setLogin(added.login);
          router.refresh();
          return;
        }
      }
      router.refresh();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (login) {
    return (
      <Modal title="Login created" onClose={onClose}>
        <NewLogin login={login} onDone={onClose} />
      </Modal>
    );
  }

  return (
    <Modal title={person ? `Edit ${person.name}` : managers ? "Add a person" : "Add sales executive"} onClose={onClose}>
      <form onSubmit={submit}>
        {!person && managers && (
          <div role="group" aria-label="Role" className="mb-5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
            {[MANAGER, "Sales executive"].map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={role === r}
                disabled={r !== MANAGER && managers.length === 0}
                onClick={() => setRole(r)}
                className={`rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-40 ${role === r ? "bg-white text-[#0047AB] shadow-sm" : "text-slate-600"}`}
              >
                {r}
              </button>
            ))}
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <label className={LABEL}>
            Full name
            <input name="name" required minLength={2} maxLength={120} defaultValue={person?.name} className={INPUT} />
          </label>
          <label className={LABEL}>
            Employee ID
            <input name="employeeId" required maxLength={40} defaultValue={person?.employeeId} className={INPUT} />
          </label>
          <label className={LABEL}>
            {isManager ? "Mobile number" : "WhatsApp mobile number"}
            <input name="mobile" required inputMode="numeric" defaultValue={person?.mobile ?? ""} className={INPUT} />
          </label>
          <label className={LABEL}>
            Territory (optional)
            <input name="territory" maxLength={200} defaultValue={person?.territory ?? ""} className={INPUT} />
          </label>
          {isManager ? (
            <label className={`${LABEL} sm:col-span-2`}>
              Official email (login ID)
              <input name="email" type="email" required maxLength={150} defaultValue={person?.email ?? ""} className={INPUT} />
            </label>
          ) : (
            <label className={`${LABEL} sm:col-span-2`}>
              Email (optional, needed for a CRM login)
              <input name="email" type="email" maxLength={150} defaultValue={person?.email ?? ""} className={INPUT} />
            </label>
          )}
          {managers && !isManager && (
            <label className={`${LABEL} sm:col-span-2`}>
              Reports to
              <select name="managerId" required defaultValue={managers.some((m) => m.id === managerId) ? managerId : ""} className={INPUT}>
                <option value="" disabled>Pick a manager</option>
                {managers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </label>
          )}
        </div>
        {person ? (
          <p className="mt-4 text-sm text-slate-500">
            {isManager
              ? "If you change the email, they sign in with the new one. Their password stays the same."
              : person.onWhatsapp
                ? "If you change the mobile number, WhatsApp access moves to the new number. The code stays the same."
                : "The code stays the same."}
          </p>
        ) : isManager ? (
          <p className="mt-4 text-sm text-slate-500">A login is created with a temporary password, shown once after you add them.</p>
        ) : (
          <label className="mt-4 flex items-start gap-3 rounded-xl bg-emerald-50 p-3 text-sm text-slate-700">
            <input type="checkbox" name="whatsapp" defaultChecked className="mt-0.5 h-4 w-4" />
            <span>
              Allow this number to onboard dealers and do customer KYC on WhatsApp.
              <span className="block text-slate-500">They send &quot;Hi&quot; to the iTarang WhatsApp number. No password is needed.</span>
            </span>
          </label>
        )}
        {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" disabled={busy} onClick={onClose} className={SECONDARY}>Cancel</button>
          <button type="submit" disabled={busy} className={PRIMARY}>{busy ? "Saving…" : person ? "Save changes" : "Add"}</button>
        </div>
      </form>
    </Modal>
  );
}
