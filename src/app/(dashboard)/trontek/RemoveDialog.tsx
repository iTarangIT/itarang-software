"use client";

// Delete one person. A manager's team is handed to another manager in the same step.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import Modal, { INPUT, SECONDARY, teamApi } from "./Modal";
import type { Person } from "./PersonDialog";

export default function RemoveDialog({ person, teamSize, otherManagers, onClose }: {
  person: Person;
  teamSize: number;
  otherManagers: Array<{ id: string; name: string }>;
  onClose: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moveTeamTo, setMoveTeamTo] = useState("");
  const people = `${teamSize} sales executive${teamSize === 1 ? "" : "s"}`;
  const stuck = teamSize > 0 && otherManagers.length === 0;

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await teamApi(`members/${person.id}`, "DELETE", moveTeamTo ? { moveTeamTo } : {});
      toast.success(`${person.name} deleted`);
      router.refresh();
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Modal title={`Delete ${person.name}?`} onClose={onClose}>
      <p className="text-sm text-slate-600">
        {person.kind === "manager"
          ? "They can no longer sign in. Their past results are kept."
          : "Their code and WhatsApp access stop working. Dealers and customers they already brought in are kept."}
      </p>
      {stuck ? (
        <p role="alert" className="mt-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          {person.name} has {people} and there is no other manager to take over. Add another sales manager first.
        </p>
      ) : (
        teamSize > 0 && (
          <label className="mt-4 block text-sm font-medium text-slate-700">
            Who takes over their {people}?
            <select value={moveTeamTo} onChange={(e) => setMoveTeamTo(e.target.value)} className={INPUT}>
              <option value="" disabled>Pick a manager</option>
              {otherManagers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
        )
      )}
      {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      <div className="mt-6 flex justify-end gap-3">
        <button type="button" disabled={busy} onClick={onClose} className={SECONDARY}>Cancel</button>
        <button
          type="button"
          disabled={busy || stuck || (teamSize > 0 && !moveTeamTo)}
          onClick={() => void remove()}
          className="rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-50"
        >
          {busy ? "Deleting…" : "Delete"}
        </button>
      </div>
    </Modal>
  );
}
