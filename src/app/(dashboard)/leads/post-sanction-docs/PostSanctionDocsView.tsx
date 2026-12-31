"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, Loader2 } from "lucide-react";

import PostSanctionDocsCard from "@/components/leads/PostSanctionDocsCard";

interface Item {
  leadId: string;
  reference: string;
  customer: string;
  dealerName: string | null;
  status: string | null;
  lender: string | null;
  sanctionedAt: string | null;
  counts: { installation_photo: number; invoice: number; other: number };
  fileCount: number;
}

function day(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  } catch {
    return iso;
  }
}

const STATUS: Record<string, string> = { loan_sanctioned: "Sanctioned", dispatched: "Dispatched", sold: "Delivered" };

export default function PostSanctionDocsView({ focusLeadId }: { focusLeadId: string | null }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [setUp, setSetUp] = useState(true);
  const [uploadedOnly, setUploadedOnly] = useState(false);
  const [open, setOpen] = useState<string | null>(focusLeadId);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(`/api/leads/post-sanction-docs${uploadedOnly ? "?uploaded=1" : ""}`, { cache: "no-store" });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Could not load the files.");
      setItems(json.items);
      setSetUp(json.setUp);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the files.");
      setItems([]);
    }
  }, [uploadedOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  if (items === null) {
    return (
      <div className="flex items-center gap-2 text-sm text-gray-500">
        <Loader2 className="w-4 h-4 animate-spin" /> Loading…
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <label className="inline-flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={uploadedOnly} onChange={(e) => setUploadedOnly(e.target.checked)} />
          Only files with documents uploaded (documents are optional)
        </label>
      </div>
      {!setUp && (
        <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-3">
          Post-sanction documents are not set up on this server yet (migration E-399).
        </p>
      )}
      {error && <p className="text-sm text-red-700">{error}</p>}
      {items.length === 0 && !error && (
        <p className="text-sm text-gray-500 bg-white border rounded-xl p-6 text-center">No sanctioned files to show.</p>
      )}
      <ul className="space-y-2">
        {items.map((i) => (
          <li key={i.leadId} className="bg-white border border-gray-200 rounded-xl">
            <button
              type="button"
              onClick={() => setOpen(open === i.leadId ? null : i.leadId)}
              className="m-wrap w-full flex items-center gap-3 px-4 py-3 text-left"
            >
              {open === i.leadId ? (
                <ChevronDown className="w-4 h-4 text-gray-400" />
              ) : (
                <ChevronRight className="w-4 h-4 text-gray-400" />
              )}
              <div className="flex-1 min-w-0">
                <div className="font-semibold text-gray-900 truncate">
                  {i.customer} <span className="font-mono text-xs text-gray-400">{i.reference}</span>
                </div>
                <div className="text-xs text-gray-500">
                  {i.dealerName ?? "—"} · {i.lender ?? "Lender"} · sanctioned {day(i.sanctionedAt)} ·{" "}
                  {STATUS[i.status ?? ""] ?? i.status}
                </div>
              </div>
              <div className="text-xs text-gray-600 whitespace-nowrap">
                Photos {i.counts.installation_photo} · Invoice {i.counts.invoice} · Other {i.counts.other}
              </div>
              {i.fileCount > 0 ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-bold">
                  <CheckCircle2 className="w-3 h-3" /> {i.fileCount} file{i.fileCount === 1 ? "" : "s"}
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 text-[11px] font-bold">None shared</span>
              )}
            </button>
            {open === i.leadId && (
              <div className="px-4 pb-4">
                <PostSanctionDocsCard leadId={i.leadId} />
                <div className="mt-2 text-right">
                  <button type="button" onClick={() => void load()} className="text-xs text-teal-700 hover:underline">
                    Refresh counts
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
