/**
 * 10 Dec 2026 — extra Step 2 documents for the customer AND the co-borrower,
 * on the web and on WhatsApp. Every one of them is OPTIONAL: never asked by
 * Settings › Customer KYC documents, never counted in "x/y uploaded", never
 * blocks Submit, Done or consent. Sent → stored in kyc_documents like any other
 * KYC file (doc_for 'customer' / 'borrower').
 *
 * `key` is the kyc_documents.doc_type AND the WhatsApp classifier's
 * document_type (prompts.ts DOC_FIELDS), so no mapping is needed between them.
 * Pure — imported by client pages and the WhatsApp flows alike.
 */

export interface OptionalExtraDoc {
  key: string;
  label: string;
}

export const OPTIONAL_EXTRA_DOCS: readonly OptionalExtraDoc[] = [
  { key: "voter_id", label: "Voter ID" },
  { key: "electricity_bill", label: "Electricity bill" },
  { key: "erickshaw_photo", label: "E-rickshaw image" },
  { key: "chassis_photo", label: "Chassis image" },
  { key: "battery_serial_photo", label: "Battery serial number image" },
] as const;

export const OPTIONAL_EXTRA_DOC_KEYS: readonly string[] = OPTIONAL_EXTRA_DOCS.map((d) => d.key);

export function isOptionalExtraDoc(key: string | null | undefined): boolean {
  return !!key && OPTIONAL_EXTRA_DOC_KEYS.includes(key);
}

export function optionalExtraDocLabel(key: string): string | null {
  return OPTIONAL_EXTRA_DOCS.find((d) => d.key === key)?.label ?? null;
}

/**
 * Optional reference contact number: blank → null (cleared); otherwise a
 * 10-digit Indian mobile, stored as +91XXXXXXXXXX (the format the lead and
 * co-borrower phones use). Returns `false` for anything else.
 */
export function normalizeReferencePhone(raw: unknown): string | null | false {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string" && typeof raw !== "number") return false;
  const s = String(raw).trim();
  if (!s) return null;
  let d = s.replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (!/^[6-9]\d{9}$/.test(d)) return false;
  return `+91${d}`;
}
