/** Executive codes (TRN-RS01) and the links that carry them. Pure. */

/** A code inside a sentence, tolerating "trn rs01" and "TRNRS01". */
const CODE_IN_TEXT = /\bTRN[\s\-_]*([A-Z]{2})[\s\-_]*(\d{2,4})\b/i;

/** First code in a WhatsApp message ("Hi TRN-RS01"), or null. */
export function findCodeInText(text: string | null | undefined): string | null {
  const m = (text ?? "").match(CODE_IN_TEXT);
  return m ? `TRN-${m[1].toUpperCase()}${m[2]}` : null;
}

/** What someone typed into a code box → the stored form; null when it is anything but a code. */
export function normalizeCode(raw: string | null | undefined): string | null {
  const text = (raw ?? "").trim();
  return text.match(CODE_IN_TEXT)?.[0] === text ? findCodeInText(text) : null;
}

/** Is the message just a code, with at most a greeting: "Hi TRN-RS01"? */
export function isCodeMessage(text: string | null | undefined): boolean {
  return normalizeCode((text ?? "").trim().replace(/^(hi|hello|hey|namaste)\b[\s,!.]*/i, "")) !== null;
}

export function codeInitials(name: string): string {
  const words = name.toUpperCase().replace(/[^A-Z\s]/g, "").split(/\s+/).filter(Boolean);
  const first = words[0]?.[0] ?? "X";
  const last = words.length > 1 ? words[words.length - 1][0] : (words[0]?.[1] ?? "X");
  return first + last;
}

/** Next unused code for this name. Codes of inactive executives stay taken: old links must not change owner. */
export function nextCode(name: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((c) => c.toUpperCase()));
  const prefix = `TRN-${codeInitials(name)}`;
  for (let n = 1; n <= 9999; n++) {
    const code = `${prefix}${String(n).padStart(2, "0")}`;
    if (!used.has(code)) return code;
  }
  throw new Error(`No free code left for ${prefix}`);
}

export function webLink(code: string, baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/dealer-onboarding?ref=${encodeURIComponent(code)}`;
}

/** Null when the WhatsApp number is not configured on this environment. */
export function whatsappLink(code: string, number: string | null | undefined): string | null {
  const digits = (number ?? "").replace(/\D/g, "");
  return digits ? `https://wa.me/${digits}?text=${encodeURIComponent(`Hi ${code}`)}` : null;
}
