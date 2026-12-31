/**
 * Other/Self Finance — the raw KYC verification rows for the dealer's read-only
 * "View details" table (Kartik review, 10 Dec 2026). Same shapes the NBFC
 * dossier hands to KycVerificationDetails, minus what the dealer must not get:
 * the Aadhaar number is masked, DigiLocker raw payload / PDF bytes are dropped,
 * and document storage URLs are blanked (downloads go through file-documents
 * and the ID 166 rules instead).
 */
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { digilockerTransactions, kycDocuments, kycVerifications, personalDetails } from "@/lib/db/schema";
import { withPhotoFather } from "@/lib/kyc/pan-father";

type KycRow = typeof kycVerifications.$inferSelect;
type Aadhaar = typeof digilockerTransactions.$inferSelect;
type KycDoc = typeof kycDocuments.$inferSelect;

export function maskAadhaar(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const digits = v.replace(/\D/g, "");
  if (digits.length < 4) return v;
  return `XXXX-XXXX-${digits.slice(-4)}`;
}

const UID_KEYS = new Set(["uid", "aadhaar_number", "aadhaarNumber", "aadhaar_uid", "aadhaarUid", "masked_aadhaar", "maskedAadhaar"]);

/** Deep copy with every Aadhaar-number field masked. */
export function maskAadhaarDeep<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => maskAadhaarDeep(v)) as unknown as T;
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = UID_KEYS.has(k) ? maskAadhaar(v) : maskAadhaarDeep(v);
    }
    // Cross-match rows: { field: "uid"/"aadhaar_number", leadValue, aadhaarValue, … }
    const f = typeof out.field === "string" ? out.field.toLowerCase() : "";
    if (f === "uid" || f === "aadhaar_number" || f === "aadhaar") {
      for (const k of ["leadValue", "aadhaarValue", "documentValue", "inputValue", "apiValue"]) {
        if (k in out) out[k] = maskAadhaar(out[k]);
      }
    }
    return out as T;
  }
  return value;
}

export interface DealerVerificationView {
  customer: KycRow[];
  coBorrower: KycRow[];
  aadhaar: Omit<Aadhaar, "aadhaar_pdf"> | null;
  docs: KycDoc[];
  hasAadhaarPdf: boolean;
}

export async function dealerVerificationView(leadId: string): Promise<DealerVerificationView> {
  const [rows, docs, txns, [pd]] = await Promise.all([
    db.select().from(kycVerifications).where(eq(kycVerifications.lead_id, leadId)),
    db
      .select()
      .from(kycDocuments)
      .where(and(eq(kycDocuments.lead_id, leadId), eq(kycDocuments.doc_for, "customer"))),
    db
      .select()
      .from(digilockerTransactions)
      .where(eq(digilockerTransactions.lead_id, leadId))
      .orderBy(desc(digilockerTransactions.created_at))
      .limit(1),
    db.select({ father: personalDetails.father_husband_name }).from(personalDetails).where(eq(personalDetails.lead_id, leadId)).limit(1),
  ]);

  const isCo = (v: KycRow) => v.applicant === "co_borrower" || v.verification_for === "co_borrower";
  // The father's name from the PAN card photo, as on iTarang's review page.
  const photos = [...docs].sort((a, b) => new Date(a.uploaded_at ?? 0).getTime() - new Date(b.uploaded_at ?? 0).getTime()).map((d) => ({ type: d.doc_type, ocr: d.ocr_data }));
  const answer = (r: KycRow) =>
    r.verification_type === "pan" && !isCo(r) ? withPhotoFather(r.api_response, (r.api_request as { pan_number?: unknown } | null)?.pan_number, photos, pd?.father ?? null) : r.api_response;
  const clean = rows.map((r) => ({ ...r, api_response: maskAadhaarDeep(answer(r)) })) as KycRow[];

  let aadhaar: DealerVerificationView["aadhaar"] = null;
  let hasAadhaarPdf = false;
  const t = txns[0];
  if (t) {
    const { aadhaar_pdf, digilocker_raw_response: _raw, ...rest } = t;
    void _raw;
    hasAadhaarPdf = Boolean(aadhaar_pdf && (aadhaar_pdf as unknown as { length?: number }).length);
    aadhaar = {
      ...rest,
      digilocker_raw_response: null,
      aadhaar_extracted_data: maskAadhaarDeep(rest.aadhaar_extracted_data),
      cross_match_result: maskAadhaarDeep(rest.cross_match_result),
    };
  }

  return {
    customer: clean.filter((v) => !isCo(v)),
    coBorrower: clean.filter(isCo),
    aadhaar,
    // OCR fallback only — never the storage URL.
    docs: docs.map((d) => ({ ...d, file_url: "" })) as KycDoc[],
    hasAadhaarPdf,
  };
}

/** The DigiLocker e-Aadhaar PDF bytes for a lead, if one was fetched. */
export async function aadhaarPdfFor(leadId: string): Promise<Buffer | null> {
  const [t] = await db
    .select({ pdf: digilockerTransactions.aadhaar_pdf })
    .from(digilockerTransactions)
    .where(eq(digilockerTransactions.lead_id, leadId))
    .orderBy(desc(digilockerTransactions.created_at))
    .limit(1);
  const pdf = t?.pdf as unknown;
  if (!pdf) return null;
  return Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf as Uint8Array);
}
