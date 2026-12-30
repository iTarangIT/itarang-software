"use client";

import { useState } from "react";

export function ContinueButton({ token, again }: { token: string; again: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const go = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/kyc/pan-link/${encodeURIComponent(token)}/start`, { method: "POST" });
      const data = await res.json();
      if (data.url) {
        window.location.assign(data.url);
        return;
      }
      setError(data.error || "DigiLocker did not open. Please try again.");
    } catch {
      setError("No connection. Please try again.");
    }
    setBusy(false);
  };
  return (
    <div>
      <button type="button" onClick={() => void go()} disabled={busy} className="w-full rounded-lg bg-teal-600 py-3 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-60">
        {busy ? "Opening DigiLocker..." : again ? "Try again" : "Continue to DigiLocker"}
      </button>
      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
    </div>
  );
}
