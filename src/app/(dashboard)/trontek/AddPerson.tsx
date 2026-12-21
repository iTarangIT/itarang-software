"use client";

// E-410 — add an ASM or sales executive. `managers` is null for a manager,
// whose new people always join their own team. Management can add sales managers
// too; each gets a login.
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import NewLogin, { type Login } from "./NewLogin";

const MANAGER = "Sales manager";
const INPUT = "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
const LABEL = "text-sm text-slate-700";

export default function AddPerson({ managers }: { managers: Array<{ id: string; name: string }> | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [login, setLogin] = useState<Login | null>(null);
  // An executive needs a manager to report to, so the first person is a manager.
  const firstRole = managers?.length === 0 ? MANAGER : "Sales executive";
  const [role, setRole] = useState(firstRole);
  const isManager = role === MANAGER;

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { whatsapp, ...values } = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/trontek/members", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(isManager ? { ...values, kind: "manager" } : { ...values, whatsapp: !!whatsapp }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.error?.message ?? "Could not add this person. Please try again.");
      toast.success(isManager ? `${values.name} added` : `${values.name} added. Code: ${json.data.code}`);
      setLogin(json.data.login ?? null);
      setRole("Sales executive");
      setOpen(false);
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (login) return <NewLogin login={login} onDone={() => setLogin(null)} />;
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="rounded-lg bg-[#0047AB] px-4 py-2 text-sm font-medium text-white">
        {managers ? "Add manager / ASM / sales executive" : "Add ASM / sales executive"}
      </button>
    );
  }

  return (
    <form onSubmit={submit} className="w-full rounded-xl border border-slate-200 bg-white p-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <label className={LABEL}>
          Role
          <select name="designation" value={role} onChange={(e) => setRole(e.target.value)} className={INPUT}>
            {managers && <option>{MANAGER}</option>}
            {managers?.length !== 0 && <option>ASM</option>}
            {managers?.length !== 0 && <option>Sales executive</option>}
          </select>
        </label>
        <label className={LABEL}>
          Full name
          <input name="name" required minLength={2} maxLength={120} className={INPUT} />
        </label>
        <label className={LABEL}>
          Employee ID
          <input name="employeeId" required maxLength={40} className={INPUT} />
        </label>
        <label className={LABEL}>
          {isManager ? "Mobile number" : "WhatsApp mobile number"}
          <input name="mobile" required inputMode="numeric" className={INPUT} />
        </label>
        <label className={LABEL}>
          Territory (optional)
          <input name="territory" maxLength={200} className={INPUT} />
        </label>
        {isManager && (
          <label className={LABEL}>
            Official email (login ID)
            <input name="email" type="email" required maxLength={150} className={INPUT} />
          </label>
        )}
        {managers && !isManager && (
          <label className={LABEL}>
            Reports to
            <select name="managerId" required defaultValue="" className={INPUT}>
              <option value="" disabled>Pick a manager</option>
              {managers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
        )}
      </div>
      {isManager ? (
        <p className="mt-4 text-sm text-slate-500">A login is created with a temporary password, shown once after you add them.</p>
      ) : (
      <label className="mt-4 flex items-start gap-2 text-sm text-slate-700">
        <input type="checkbox" name="whatsapp" defaultChecked className="mt-0.5" />
        <span>
          Allow this number to onboard dealers and do customer KYC on WhatsApp.
          <span className="block text-slate-500">They send &quot;Hi&quot; to the iTarang WhatsApp number. No password is needed.</span>
        </span>
      </label>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      <div className="mt-4 flex gap-3">
        <button type="submit" disabled={busy} className="rounded-lg bg-[#0047AB] px-4 py-2 text-sm font-medium text-white disabled:opacity-60">
          {busy ? "Adding…" : "Add"}
        </button>
        <button type="button" disabled={busy} onClick={() => { setOpen(false); setError(null); }} className="rounded-lg border border-slate-300 px-4 py-2 text-sm">
          Cancel
        </button>
      </div>
    </form>
  );
}
