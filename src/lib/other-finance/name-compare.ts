/**
 * Name comparison shown next to a KYC result (Kartik review, 10 Dec 2026).
 *
 * The provider gives a similarity score; this helper only explains it. When the
 * customer typed the name in English but the document holds it in Hindi (or the
 * other way round), the score is meaningless — say so instead of a bare "Fail".
 * Pure, no I/O.
 */

export type NameScript = "latin" | "devanagari" | "other" | "mixed" | "unknown";

const LATIN = /[A-Za-z]/;
const DEVANAGARI = /[ऀ-ॿ]/;
// Any other letter (Bengali, Gujarati, Tamil, …) — Unicode letter that is neither.
const LETTER = /\p{L}/u;

/** Which writing system a name is in. */
export function scriptOf(name: string | null | undefined): NameScript {
  const s = (name ?? "").trim();
  if (!s) return "unknown";
  let latin = false;
  let deva = false;
  let other = false;
  for (const ch of s) {
    if (LATIN.test(ch)) latin = true;
    else if (DEVANAGARI.test(ch)) deva = true;
    else if (LETTER.test(ch)) other = true;
  }
  const kinds = [latin, deva, other].filter(Boolean).length;
  if (kinds === 0) return "unknown";
  if (kinds > 1) return "mixed";
  return latin ? "latin" : deva ? "devanagari" : "other";
}

const SCRIPT_LABEL: Record<NameScript, string> = {
  latin: "English",
  devanagari: "Hindi",
  other: "a regional script",
  mixed: "mixed scripts",
  unknown: "—",
};

export type NameVerdict = "match" | "mismatch" | "different_script" | "missing";

export interface NameComparison {
  entered: string | null;
  document: string | null;
  verdict: NameVerdict;
  /** One plain sentence for the dealer / admin. */
  note: string;
  score: number | null;
}

function normalise(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
}

/**
 * Compare the name the customer entered with the name on the document.
 * `score` (0-100) and `pass` come from the provider when it gave them.
 */
export function compareNames(
  entered: string | null | undefined,
  documentName: string | null | undefined,
  opts: { score?: number | null; pass?: boolean | null; threshold?: number | null; docLabel?: string } = {},
): NameComparison {
  const e = (entered ?? "").trim() || null;
  const d = (documentName ?? "").trim() || null;
  const score = opts.score == null || Number.isNaN(Number(opts.score)) ? null : Math.round(Number(opts.score));
  const doc = opts.docLabel ?? "the document";

  if (!e || !d) {
    return {
      entered: e,
      document: d,
      verdict: "missing",
      score,
      note: !d ? `No name came back from ${doc}.` : "No name was entered for the customer.",
    };
  }

  const se = scriptOf(e);
  const sd = scriptOf(d);
  const scriptsDiffer =
    se !== sd && se !== "unknown" && sd !== "unknown" && se !== "mixed" && sd !== "mixed";
  if (scriptsDiffer) {
    return {
      entered: e,
      document: d,
      verdict: "different_script",
      score,
      note: `The names are in different scripts (${SCRIPT_LABEL[se]} entered, ${SCRIPT_LABEL[sd]} on ${doc}) — the match score cannot compare them. Please check them by eye.`,
    };
  }

  if (normalise(e) === normalise(d)) {
    return { entered: e, document: d, verdict: "match", score: score ?? 100, note: "The names match." };
  }

  const threshold = opts.threshold ?? 80;
  const pass = opts.pass ?? (score != null ? score >= threshold : null);
  if (pass) {
    return {
      entered: e,
      document: d,
      verdict: "match",
      score,
      note: score != null ? `The names match closely (${score}%).` : "The names match closely.",
    };
  }
  return {
    entered: e,
    document: d,
    verdict: "mismatch",
    score,
    note:
      score != null
        ? `The names do not match (${score}%, needs ${threshold}%). Check spelling, initials or a changed surname.`
        : "The names do not match. Check spelling, initials or a changed surname.",
  };
}
