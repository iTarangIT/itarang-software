"use client";

import { useState } from "react";
import { Loader2, RotateCw } from "lucide-react";

import type { ResendKind } from "@/lib/kyc/request-resend-rules";

/** Sends an open co-borrower / document request again on WhatsApp and says who got it. */
export default function ResendRequestButton({ leadId, kind }: { leadId: string; kind: ResendKind }) {
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const resend = async () => {
    setSending(true);
    setResult(null);
    try {
      const res = await fetch(`/api/admin/kyc/${leadId}/step3/resend-request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind }),
      });
      const json = await res.json();
      setResult(json.success ? json.data : { ok: false, message: json.error?.message ?? "Could not send the message again." });
    } catch {
      setResult({ ok: false, message: "Network error. Please try again." });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col items-start sm:items-end gap-1 flex-shrink-0">
      <button
        type="button"
        onClick={() => void resend()}
        disabled={sending}
        title={kind === "docs" ? "Send all waiting document requests again on WhatsApp" : "Send the co-borrower request again on WhatsApp"}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-amber-300 bg-white text-amber-800 hover:bg-amber-50 disabled:opacity-50 transition-colors"
      >
        {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCw className="w-3.5 h-3.5" />}
        {sending ? "Sending…" : "Resend"}
      </button>
      <p role="status" className={`text-[11px] max-w-[240px] sm:text-right empty:hidden ${result?.ok ? "text-emerald-700" : "text-red-700"}`}>
        {result?.message}
      </p>
    </div>
  );
}
