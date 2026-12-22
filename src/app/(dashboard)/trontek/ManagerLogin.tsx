"use client";

// E-410 — one sales manager's login (22 Dec 2026: or a sales executive's ASM login): create it, or set a new temporary password.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { confirmDialog } from "@/components/ui/confirm-dialog";
import NewLogin, { type Login } from "./NewLogin";

export default function ManagerLogin({ id, name, email, hasLogin }: { id: string; name: string; email: string | null; hasLogin: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [login, setLogin] = useState<Login | null>(null);

  const go = async () => {
    if (
      hasLogin &&
      !(await confirmDialog({ title: `New password for ${name}?`, message: "Their current password stops working.", confirmText: "Set new password" }))
    ) return;
    setBusy(true);
    try {
      const res = await fetch("/api/trontek/logins", {
        method: hasLogin ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberId: id }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.error?.message ?? "Could not save. Please try again.");
      setLogin(json.data);
      router.refresh();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (login) return <NewLogin login={login} onDone={() => setLogin(null)} />;
  return (
    <div>
      <div>{email ?? "No email"}</div>
      {(hasLogin || email) && (
        <button type="button" disabled={busy} onClick={() => void go()} className="text-xs font-medium text-[#0047AB] disabled:opacity-60">
          {busy ? "Saving…" : hasLogin ? "New password" : "Create login"}
        </button>
      )}
    </div>
  );
}
