/**
 * 23 Dec 2026 — a requested item that is INFORMATION, not a file ("Reference
 * Details — Name, Mobile Number, Relationship"), answered by typing it.
 *
 * WhatsApp only took a photo or a PDF, so typed references were turned away and
 * the lender received whatever photo came next. The typed words are now kept in
 * `other_document_requests.description` and also rendered to a PDF in
 * `file_url`, so every existing screen, review and push keeps working on files.
 *
 * The same day the lender's form got "Reference Details" and "Other detail", and the
 * web upload link and the dealer portal take typed answers too.
 *
 * PURE — no I/O. Used by the WhatsApp flow, the upload routes and client components.
 */

/** The lender's / admin's form option: a name, a mobile number and a relationship. */
export const REFERENCE_LABEL = "Reference Details";
export const REFERENCE_ASK = "Name, mobile number and relationship of the reference";

/**
 * Ends the label of an "Other detail" item. The label is the only thing every path
 * keeps (request text, manual forward, auto-forward), so it carries the mark.
 */
const DETAIL_MARK = " (details)";
const DETAIL_MARK_RE = /\(details\)\s*$/i;

/** "Father's name" -> "Father's name (details)". Commas split labels when an admin forwards them. */
export function otherDetailLabel(name: string): string {
  const clean = name.replace(DETAIL_MARK_RE, "").replace(/[,\s]+/g, " ").trim();
  return clean ? `${clean}${DETAIL_MARK}` : "";
}

/** Asks for references, so the answer needs a name, a mobile number and a relationship. */
export function isReferenceRequest(docLabel: string | null | undefined): boolean {
  return /\breferences?\b/i.test(words(docLabel)) && !DETAIL_MARK_RE.test(docLabel ?? "");
}

export type ReferenceRow = { name: string; mobile: string; relationship: string };

/** What is wrong with the references filled in on the web, or null. */
export function referenceRowsProblem(rows: readonly ReferenceRow[]): string | null {
  if (!rows.length) return "Please add a reference.";
  for (const [i, r] of rows.entries()) {
    const which = rows.length > 1 ? ` for reference ${i + 1}` : "";
    if (!/\p{L}{2,}/u.test(r.name)) return `Please type the name${which}.`;
    if (!/^(?:\+?91|0)?[6-9]\d{9}$/.test(r.mobile.replace(/[\s-]/g, ""))) return `Please type a 10-digit mobile number${which}.`;
    if (!/\p{L}{2,}/u.test(r.relationship)) return `Please type the relationship${which}.`;
  }
  return null;
}

/** One line per reference, as the lender reads it. */
export function referenceText(rows: readonly ReferenceRow[]): string {
  const one = (s: string) => s.replace(/\s+/g, " ").trim();
  return rows.map((r) => `Name: ${one(r.name)} | Mobile: ${one(r.mobile)} | Relationship: ${one(r.relationship)}`).join("\n");
}

/** Folder the rendered PDF is stored under; also marks a typed answer. */
export const TYPED_ANSWER_FOLDER = "docreq-text";

/** Kept short enough to be echoed back in one WhatsApp button message (1024). */
export const TYPED_ANSWER_MAX = 600;

const INFO_WORDS = /\b(references?|details?|information|info|particulars|mobile|phone|contact|e-?mail)\b/i;
// Items that need a picture or an official paper even when the label says "details".
const FILE_WORDS =
  /\b(aadhaa?r|pan|voter|licen[cs]e|passport|photos?|images?|pictures?|selfie|video|statements?|passbook|cheque|bank|invoice|bills?|certificate|agreement|consent|signed|rc|insurance|investigation|scan|copy|proof)\b/i;

const words = (s: string | null | undefined) => (s ?? "").replace(/[_-]+/g, " ");

/** Can this requested item be answered by typing? Judged on its name only. */
export function acceptsTypedAnswer(item: { doc_label?: string | null; doc_key?: string | null }): boolean {
  if (DETAIL_MARK_RE.test(item.doc_label ?? "")) return true;
  const name = `${words(item.doc_label)} ${words(item.doc_key)}`;
  return INFO_WORDS.test(name) && !FILE_WORDS.test(name);
}

/** What is wrong with the typed answer, or null when it can be sent. */
export function typedAnswerProblem(docLabel: string | null | undefined, text: string): string | null {
  const t = text.trim();
  if (!isReferenceRequest(docLabel)) {
    return t.length < 3 ? "Please type the details first." : null;
  }
  // Digits may be typed as "80091 67717" or "+91-80091-67717".
  const hasMobile = /(?<!\d)(?:\+?91|0)?[6-9]\d{9}(?!\d)/.test(t.replace(/(\d)[ -]+(?=\d)/g, "$1"));
  if (!hasMobile) return "I can't see a *10-digit mobile number* yet. Please type it.";
  if (!/\p{L}{2,}/u.test(t)) return "Please also type the *name* and *relationship*.";
  return null;
}

/** Add one more message to what was typed so far. Null = would be too long. */
export function appendTyped(soFar: string | null | undefined, text: string): string | null {
  const next = [soFar?.trim(), text.trim()].filter(Boolean).join("\n");
  return next.length > TYPED_ANSWER_MAX ? null : next;
}

/** What the lender / admin asked for, without the "Requested by …:" lead-in. */
export function askedFor(reason: string | null | undefined, max = 400): string | null {
  const r = (reason ?? "").replace(/^\s*Requested by [^:\n]{1,120}:\s*/i, "").trim();
  if (!r) return null;
  return r.length > max ? `${r.slice(0, max - 1).trimEnd()}…` : r;
}

/**
 * The typed words to show on screen. Only while the PDF made from them is still
 * the row's file: a later upload over the same row replaces the answer.
 */
export function typedAnswerOf(row: { description?: string | null; file_url?: string | null }): string | null {
  if (!row.file_url?.includes(`/${TYPED_ANSWER_FOLDER}/`)) return null;
  return row.description?.trim() || null;
}
