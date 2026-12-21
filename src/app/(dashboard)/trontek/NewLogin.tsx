"use client";

// E-410 — a login just created or reset. The password is never shown again.
import { toast } from "sonner";

export type Login = { email: string; temporaryPassword: string };

export default function NewLogin({ login, onDone }: { login: Login; onDone: () => void }) {
  const copy = () =>
    navigator.clipboard
      .writeText(`Login ID: ${login.email}\nTemporary password: ${login.temporaryPassword}`)
      .then(() => toast.success("Login copied"), () => toast.error("Could not copy. Select the text and copy it by hand."));
  return (
    <div role="status" className="w-full rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
      <p className="font-semibold">Share this login now. The password is shown only once.</p>
      <p className="mt-2">Login ID: <b className="select-all">{login.email}</b></p>
      <p>Temporary password: <code className="select-all text-base">{login.temporaryPassword}</code></p>
      <div className="mt-3 flex gap-4 font-medium text-[#0047AB]">
        <button type="button" onClick={copy}>Copy</button>
        <button type="button" onClick={onDone}>Done</button>
      </div>
    </div>
  );
}
