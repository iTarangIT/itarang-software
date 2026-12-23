"use client";

// 23 Dec 2026 — answer a requested detail by typing it, on the public upload link and in
// the dealer portal. References get a row each (name, mobile, relationship); any other
// detail is one box.

import { useState } from "react";
import { Loader2, Plus, X } from "lucide-react";

import {
  TYPED_ANSWER_MAX,
  isReferenceRequest,
  referenceRowsProblem,
  referenceText,
  typedAnswerProblem,
  type ReferenceRow,
} from "@/lib/kyc/typed-answer";

const EMPTY: ReferenceRow = { name: "", mobile: "", relationship: "" };
const FIELDS: Array<{ key: keyof ReferenceRow; label: string; type: string; max: number }> = [
  { key: "name", label: "Name", type: "text", max: 80 },
  { key: "mobile", label: "Mobile number", type: "tel", max: 16 },
  { key: "relationship", label: "Relationship", type: "text", max: 40 },
];
const INPUT = "w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm outline-none focus:border-[#0047AB]";

export function TypedAnswerForm({
  docLabel,
  busy,
  onSubmit,
}: {
  docLabel: string;
  busy: boolean;
  onSubmit: (text: string) => void;
}) {
  const references = isReferenceRequest(docLabel);
  const [rows, setRows] = useState<ReferenceRow[]>([EMPTY]);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  const setRow = (i: number, patch: Partial<ReferenceRow>) =>
    setRows((prev) => prev.map((r, n) => (n === i ? { ...r, ...patch } : r)));

  const submit = () => {
    const answer = references ? referenceText(rows) : text.trim();
    const bad =
      (references ? referenceRowsProblem(rows) : typedAnswerProblem(docLabel, answer)) ??
      (answer.length > TYPED_ANSWER_MAX ? `Please keep the details under ${TYPED_ANSWER_MAX} characters.` : null);
    setProblem(bad);
    if (!bad) onSubmit(answer);
  };

  return (
    <div className="space-y-3">
      {references ? (
        <>
          {rows.map((r, i) => (
            <fieldset key={i} className="space-y-2 rounded-xl border border-gray-200 p-3">
              <legend className="px-1 text-xs font-semibold text-gray-600">Reference {i + 1}</legend>
              {FIELDS.map((f) => (
                <label key={f.key} className="block text-xs text-gray-600">
                  {f.label}
                  <input
                    type={f.type}
                    maxLength={f.max}
                    value={r[f.key]}
                    onChange={(e) => setRow(i, { [f.key]: e.target.value })}
                    className={`mt-1 ${INPUT}`}
                  />
                </label>
              ))}
              {rows.length > 1 && (
                <button
                  type="button"
                  onClick={() => setRows((prev) => prev.filter((_, n) => n !== i))}
                  className="inline-flex items-center gap-1 text-xs font-medium text-red-600"
                >
                  <X className="h-3 w-3" /> Remove
                </button>
              )}
            </fieldset>
          ))}
          {rows.length < 4 && (
            <button
              type="button"
              onClick={() => setRows((prev) => [...prev, EMPTY])}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#0047AB]"
            >
              <Plus className="h-3.5 w-3.5" /> Add another reference
            </button>
          )}
        </>
      ) : (
        <label className="block text-xs text-gray-600">
          Type the details
          <textarea
            rows={4}
            maxLength={TYPED_ANSWER_MAX}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className={`mt-1 ${INPUT}`}
          />
        </label>
      )}
      {problem && <p role="alert" className="text-xs text-red-700">{problem}</p>}
      <button
        type="button"
        onClick={submit}
        disabled={busy}
        className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#0047AB] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#003580] disabled:opacity-50"
      >
        {busy && <Loader2 className="h-4 w-4 animate-spin" />}
        {busy ? "Submitting…" : "Submit details"}
      </button>
    </div>
  );
}
