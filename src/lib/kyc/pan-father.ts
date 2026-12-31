/**
 * Father's name in the PAN match table (31 Dec 2026). DigiLocker does not give
 * one for a PAN, so it is read from the uploaded PAN card photo: only a photo
 * that shows the same PAN number. Pure rules; the saved check is not changed.
 */
type Row = Record<string, unknown>;
const obj = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const first = (o: Row, keys: string[]) => keys.map((k) => o[k]).find((v): v is string => typeof v === "string" && !!v.trim())?.trim() ?? null;
const words = (s: string) => [...new Set(s.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean))];

export const FATHER_FIELD = "Father/Husband Name";

function similarity(a: string, b: string): number | null {
  const [x, y] = [words(a), words(b)];
  if (!x.length || !y.length) return null;
  const common = x.filter((w) => y.includes(w)).length;
  return Math.round((common / new Set([...x, ...y]).size) * 100);
}

/** The father on the Aadhaar ("S/O: Ram Lal"); null for a husband or a "care of", who need not be the father. */
export function aadhaarFather(careOf: string | null): string | null {
  const m = careOf?.trim().match(/^([SD])\s*\/\s*O\b[\s:.,-]*([^,]+)/i);
  return m?.[2].trim() || null;
}

/** The same person, also when one document leaves out a middle name. */
const samePerson = (a: string, b: string) => {
  const [short, long] = [words(a), words(b)].sort((x, y) => x.length - y.length);
  return short.length > 0 && short.every((w) => long.includes(w));
};

export function withPhotoFather(
  apiResponse: unknown,
  panNumber: unknown,
  photos: { type: string | null; ocr: unknown }[],
  leadFather: string | null,
): unknown {
  const res = obj(apiResponse);
  const data = obj(res.data);
  const rows = Array.isArray(data.crossMatchFields) ? (data.crossMatchFields as Row[]) : [];
  const old = rows.find((f) => f.field === FATHER_FIELD);
  const pan = typeof panNumber === "string" ? panNumber.trim().toUpperCase() : "";
  if (!rows.length || !pan || old?.panValue) return apiResponse;

  const father = photos
    .filter((p) => p.type === "pan_card")
    .map((p) => ({ ...obj(p.ocr), ...obj(obj(p.ocr).kycResult) }) as Row)
    .filter((o) => first(o, ["pan", "pan_number", "panNumber", "idNumber", "id_number"])?.toUpperCase() === pan)
    .map((o) => first(o, ["father_name", "fatherName", "fatherOrHusbandName"]))
    .findLast(Boolean);
  if (!father) return apiResponse;

  const leadValue = (old?.leadValue as string | null) || leadFather || null;
  const aadhaarValue = (old?.aadhaarValue as string | null) ?? null;
  let matchScore = leadValue ? similarity(leadValue, father) : null;
  let pass = matchScore === null || matchScore >= 80;
  // The lead's name is often taken from this same photo; the Aadhaar is the independent one.
  const onAadhaar = aadhaarFather(aadhaarValue);
  if (onAadhaar && words(onAadhaar).length && !samePerson(onAadhaar, father)) {
    matchScore = Math.min(matchScore ?? 100, similarity(onAadhaar, father) ?? 100);
    pass = false;
  }
  const row = { field: FATHER_FIELD, leadValue, panValue: father, aadhaarValue, matchScore, pass };
  return { ...res, data: { ...data, crossMatchFields: old ? rows.map((f) => (f === old ? row : f)) : [...rows, row] } };
}
