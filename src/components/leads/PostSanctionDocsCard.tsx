"use client";

// E-399 (28 Nov 2026) — post-sanction documents card. One component for every
// web surface: dealer portal Step 5, the CRM customer file (/admin/kyc-review),
// the salesperson page (/leads/post-sanction-docs) and the NBFC dossier
// (read-only). The API decides who may upload / remove; this card only
// renders what it is told. Renders nothing when the viewer has no access.

import { Camera } from "lucide-react";
import { useAsmMobile } from "@/components/asm-mobile/useAsmMobile";
import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, FileText, Image as ImageIcon, Loader2, Paperclip, Trash2, Upload } from "lucide-react";

interface PsdDoc {
  id: string;
  docType: string;
  title: string;
  fileName: string | null;
  mimeType: string | null;
  fileSize: number | null;
  uploadedByName: string | null;
  channel: string;
  createdAt: string;
  viewUrl: string;
  mayRemove: boolean;
}

interface PsdState {
  ok: boolean;
  setUp: boolean;
  sanctioned: boolean;
  access: "manage" | "upload" | "view" | "none";
  canUpload: boolean;
  maxFiles: number;
  types: { id: string; label: string }[];
  summary: { counts: Record<string, number>; missing: string[]; complete: boolean };
  docs: PsdDoc[];
  error?: string;
}

function when(iso: string): string {
  try {
    return new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  } catch {
    return iso;
  }
}

function size(n: number | null): string {
  if (!n) return "";
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export default function PostSanctionDocsCard({
  leadId,
  className = "",
  /** Show a short line even before sanction (dealer Step 5 shows nothing then). */
  showWhenNotSanctioned = false,
}: {
  leadId: string;
  className?: string;
  showWhenNotSanctioned?: boolean;
}) {
  const [state, setState] = useState<PsdState | null>(null);
  const [hidden, setHidden] = useState(false);
  const [docType, setDocType] = useState("installation_photo");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const phone = useAsmMobile();
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/lead/${encodeURIComponent(leadId)}/post-sanction-docs`, { cache: "no-store" });
      if (res.status === 404 || res.status === 403) {
        setHidden(true);
        return;
      }
      const json = (await res.json()) as PsdState;
      if (!json.ok) {
        setHidden(true);
        return;
      }
      setState(json);
    } catch {
      setHidden(true);
    }
  }, [leadId]);

  useEffect(() => {
    void load();
  }, [load]);

  const upload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    if (docType === "other" && !label.trim()) {
      setMsg({ kind: "err", text: "Type what the document is first (e.g. Delivery challan)." });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const fd = new FormData();
      fd.set("docType", docType);
      if (docType === "other") fd.set("label", label.trim());
      Array.from(files).forEach((f) => fd.append("files", f));
      const res = await fetch(`/api/lead/${encodeURIComponent(leadId)}/post-sanction-docs`, { method: "POST", body: fd });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        setMsg({ kind: "err", text: json.error || "Upload failed — please try again." });
      } else {
        setMsg({ kind: "ok", text: `${json.added} file${json.added === 1 ? "" : "s"} uploaded. iTarang and the lender have been told.` });
        setLabel("");
        await load();
      }
    } catch {
      setMsg({ kind: "err", text: "Upload failed — please check your connection and try again." });
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const remove = async (doc: PsdDoc) => {
    if (!window.confirm(`Remove ${doc.fileName || doc.title}?`)) return;
    setBusy(true);
    try {
      const res = await fetch(
        `/api/lead/${encodeURIComponent(leadId)}/post-sanction-docs?docId=${encodeURIComponent(doc.id)}`,
        { method: "DELETE" },
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) setMsg({ kind: "err", text: json.error || "Could not remove the file." });
      await load();
    } finally {
      setBusy(false);
    }
  };

  if (hidden || !state) return null;
  if (!state.sanctioned && !showWhenNotSanctioned && state.docs.length === 0) return null;


  return (
    <section
      id="post-sanction-docs"
      className={`bg-white border border-gray-200 rounded-2xl p-6 shadow-sm space-y-4 scroll-mt-24 ${className}`}
    >
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
        <div>
          <h2 className="font-bold text-gray-900 flex items-center gap-2">
            <Paperclip className="w-4 h-4 text-teal-600" /> Post-sanction documents
          </h2>
          <p className="text-xs text-gray-500 mt-1">
            {state.access === "view"
              ? "Uploaded by the dealer and iTarang after sanction."
              : "Optional — if you have battery installation photos, the invoice or anything else for the lender, upload them here. iTarang and the lender see them as soon as you upload. Nothing is held up if you don't."}
          </p>
        </div>
        {state.sanctioned &&
          (state.docs.length > 0 ? (
            <span className="self-start inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-bold">
              <CheckCircle2 className="w-3 h-3" /> {state.docs.length} file{state.docs.length === 1 ? "" : "s"} shared
            </span>
          ) : (
            <span className="self-start inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-gray-100 text-gray-600 text-[11px] font-bold">
              Optional
            </span>
          ))}
      </div>

      {!state.setUp && (
        <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-3">
          Post-sanction documents are not set up on this server yet (migration E-399).
        </p>
      )}
      {state.setUp && !state.sanctioned && (
        <p className="text-sm text-gray-600 bg-gray-50 border border-gray-200 rounded-lg p-3">
          This opens once the lender sanctions the loan.
        </p>
      )}

      {state.canUpload && (
        <div className="rounded-xl border border-dashed border-teal-300 bg-teal-50/40 p-4 space-y-3">
          <div className="flex flex-wrap gap-2">
            {state.types.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setDocType(t.id)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                  docType === t.id
                    ? "bg-teal-600 text-white border-teal-600"
                    : "bg-white text-gray-700 border-gray-300 hover:border-teal-400"
                }`}
              >
                {t.label}
                {t.id !== "other" && state.summary.counts[t.id] ? ` · ${state.summary.counts[t.id]}` : ""}
              </button>
            ))}
          </div>
          {docType === "other" && (
            <input
              type="text"
              value={label}
              maxLength={120}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="What is it? e.g. Delivery challan, Physical inspection report"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
            />
          )}
          <div className="m-stack flex items-center gap-3">
            {phone && docType === "installation_photo" && (
              <label className={busy ? "m-b pr opacity-50" : "m-b pr"}>
                <Camera /> Take photo
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  disabled={busy}
                  className="sr-only"
                  onChange={(e) => {
                    void upload(e.target.files);
                    e.target.value = "";
                  }}
                />
              </label>
            )}
            <input
              ref={fileRef}
              type="file"
              multiple
              accept={docType === "installation_photo" ? "image/*,application/pdf" : "image/*,application/pdf,.doc,.docx,.zip,video/*"}
              className="hidden"
              onChange={(e) => void upload(e.target.files)}
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-sm font-bold disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
              {busy ? "Uploading…" : "Choose files"}
            </button>
            <span className="text-[11px] text-gray-500">
              Photos or PDFs, up to 10 at a time, 50 MB each · {state.docs.length}/{state.maxFiles} used
            </span>
          </div>
        </div>
      )}

      {msg && (
        <p className={`text-sm ${msg.kind === "ok" ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</p>
      )}

      {state.docs.length > 0 ? (
        <ul className="divide-y divide-gray-100 border border-gray-100 rounded-xl">
          {state.docs.map((d) => (
            <li key={d.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
              {d.mimeType?.startsWith("image/") ? (
                <ImageIcon className="w-4 h-4 text-gray-400 flex-shrink-0" />
              ) : (
                <FileText className="w-4 h-4 text-gray-400 flex-shrink-0" />
              )}
              <div className="flex-1 min-w-0">
                <a href={d.viewUrl} target="_blank" rel="noreferrer" className="font-semibold text-teal-700 hover:underline">
                  {d.title}
                </a>
                <span className="text-gray-500"> · {d.fileName}</span>
                <div className="text-[11px] text-gray-400">
                  {d.uploadedByName ?? "—"} · {when(d.createdAt)}
                  {d.channel === "whatsapp" ? " · WhatsApp" : ""}
                  {d.fileSize ? ` · ${size(d.fileSize)}` : ""}
                </div>
              </div>
              {d.mayRemove && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void remove(d)}
                  className="p-1.5 rounded-md text-gray-400 hover:text-red-600 hover:bg-red-50"
                  title="Remove"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        state.sanctioned && <p className="text-sm text-gray-500">No files uploaded yet.</p>
      )}
    </section>
  );
}
