"use client";

/** The auto-approval form for one Trontek team (or the default), and "follow the default again". */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { KycAutomationForm } from "@/app/(dashboard)/admin/settings/_components/KycAutomationForm";

export default function AutomationSetting({ managerId, own }: { managerId: string | null; own: boolean }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  // A new form after a reset, so unsaved edits do not survive it.
  const [round, setRound] = useState(0);
  const endpoint = `/api/trontek/kyc-automation${managerId ? `?manager=${managerId}` : ""}`;

  async function followDefault() {
    setBusy(true);
    try {
      const res = await fetch(endpoint, { method: "DELETE" });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.error?.message ?? "Could not change the setting");
      await queryClient.invalidateQueries({ queryKey: ["kyc-automation-settings"] });
      setRound((n) => n + 1);
      router.refresh();
      toast.success("This team now follows the Trontek default.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change the setting");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {managerId && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-700">
          <span>
            {own ? "This team has its own setting." : "This team follows the Trontek default. Saving a change here gives it its own setting."}
          </span>
          {own && (
            <button type="button" onClick={followDefault} disabled={busy} className="font-semibold text-indigo-700 hover:underline disabled:opacity-50">
              Follow the default again
            </button>
          )}
        </div>
      )}
      <KycAutomationForm key={round} endpoint={endpoint} company="Trontek" onSaved={() => router.refresh()} />
    </>
  );
}
