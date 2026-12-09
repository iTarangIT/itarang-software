/**
 * Other Finance — what the dealer (and Admin) see of a file's KYC on the
 * Verification tab: every uploaded document with an open/download link, the
 * result of each verification card, and the credit report as a PDF built from
 * the stored bureau response (no new bureau pull, nothing charged).
 *
 * Links go through /api/files/open (fileOpenHref), which checks the person who
 * clicks — the dealer who owns the lead, Admin, Sales Head… — and hands out a
 * 15-minute link. A file outside iTarang storage gets no link.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { db } from "@/lib/db";
import { consentRecords, kycDocuments, kycVerifications, leads, otherDocumentRequests } from "@/lib/db/schema";
import { customerDocLabelFor } from "@/lib/kyc/customer-doc-config";
import { fileOpenHref } from "@/lib/storage/fileAccess";
import { dealerViewableFiles, type FileUser } from "@/lib/storage/fileAuthz";
import { getVerification, requirePlan } from "./files";

export interface FileDocument {
  id: string;
  label: string;
  group: "customer" | "co_borrower" | "supporting" | "consent";
  status: "verified" | "pending" | "failed" | "uploaded";
  uploaded_at: Date | null;
  /** Relative /api/files/open?u=… link, or null when the file is not in iTarang storage / not openable by this viewer. */
  href: string | null;
  /** True when the file exists but the ID 166 file rule keeps it from this viewer (dealer: iTarang-uploaded files). */
  locked?: boolean;
  /** Stored path — server side only, removed before the response. */
  url?: string;
}

export interface VerificationCardView {
  type: string;
  label: string;
  status: "verified" | "failed" | "pending";
  detail: string | null;
  at: Date | null;
}

const CARD_LABELS: Record<string, string> = {
  aadhaar: "Aadhaar verification",
  pan: "PAN verification",
  face_match: "Face match (photo vs ID)",
  bank: "Bank account verification",
  rc: "RC verification",
  cibil: "Credit score (CIBIL)",
  video_kyc: "Video KYC",
  active_video_kyc: "Video KYC",
  esign_consent: "Customer consent (e-sign)",
};
const CARD_ORDER = Object.keys(CARD_LABELS);
const PASSED = new Set(["success", "verified", "completed", "accepted", "approved"]);
const FAILED = new Set(["failed", "rejected", "error"]);

const href = (url: string | null | undefined) => fileOpenHref(url, "")?.replace(/^\/+/, "/") ?? null;

function docLabel(key: string): string {
  const l = customerDocLabelFor(key);
  return l && l !== key ? l : key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function docStatus(raw: string | null | undefined): FileDocument["status"] {
  const s = (raw ?? "").toLowerCase();
  if (PASSED.has(s)) return "verified";
  if (FAILED.has(s)) return "failed";
  if (s === "pending" || s === "processing") return "pending";
  return "uploaded";
}

/**
 * Apply the file rule for one viewer: a dealer keeps links only to files it
 * may open (its own uploads — ID 166); the rest stay listed but locked.
 * Always strips the stored path.
 */
export async function forViewer(leadId: string, documents: FileDocument[], viewer: FileUser | null): Promise<FileDocument[]> {
  let allowed: (url: string | null | undefined) => boolean = () => true;
  if (viewer) {
    try {
      allowed = await dealerViewableFiles(viewer, leadId, documents.map((d) => d.url));
    } catch (err) {
      console.warn("[other-finance] file rule lookup failed:", err instanceof Error ? err.message : err);
      allowed = () => false;
    }
  }
  return documents.map(({ url, ...d }) => (d.href && !allowed(url) ? { ...d, href: null, locked: true } : d));
}

export async function fileDocuments(leadId: string): Promise<{ documents: FileDocument[]; cards: VerificationCardView[] }> {
  const [docs, supporting, consents, cardRows] = await Promise.all([
    db
      .select({ id: kycDocuments.id, doc_type: kycDocuments.doc_type, doc_for: kycDocuments.doc_for, file_url: kycDocuments.file_url, verification_status: kycDocuments.verification_status, uploaded_at: kycDocuments.uploaded_at })
      .from(kycDocuments)
      .where(eq(kycDocuments.lead_id, leadId))
      .orderBy(desc(kycDocuments.uploaded_at))
      .catch(() => []),
    db
      .select({ id: otherDocumentRequests.id, doc_label: otherDocumentRequests.doc_label, doc_for: otherDocumentRequests.doc_for, file_url: otherDocumentRequests.file_url, status: otherDocumentRequests.status, upload_status: otherDocumentRequests.upload_status, uploaded_at: otherDocumentRequests.uploaded_at })
      .from(otherDocumentRequests)
      .where(eq(otherDocumentRequests.lead_id, leadId))
      .catch(() => []),
    db
      .select({ id: consentRecords.id, signed: consentRecords.signed_consent_url, generated: consentRecords.generated_pdf_url, updated_at: consentRecords.updated_at })
      .from(consentRecords)
      .where(eq(consentRecords.lead_id, leadId))
      .catch(() => []),
    db
      // 9 Dec 2026 — the optional co-borrower's checks too: the dealer sees every result iTarang runs.
      .select({ type: kycVerifications.verification_type, applicant: kycVerifications.applicant, status: kycVerifications.status, admin_action: kycVerifications.admin_action, failed_reason: kycVerifications.failed_reason, match_score: kycVerifications.match_score, completed_at: kycVerifications.completed_at, updated_at: kycVerifications.updated_at })
      .from(kycVerifications)
      .where(and(eq(kycVerifications.lead_id, leadId), sql`coalesce(${kycVerifications.applicant}, 'primary') in ('primary', 'co_borrower')`))
      .orderBy(desc(kycVerifications.updated_at))
      .catch(() => []),
  ]);

  const documents: FileDocument[] = [];
  const seen = new Set<string>();
  for (const d of docs) {
    if (!d.file_url) continue;
    const co = d.doc_for === "borrower" || d.doc_for === "co_borrower";
    const k = `${co ? "co" : "c"}:${d.doc_type}`;
    if (seen.has(k)) continue; // newest upload of each type only
    seen.add(k);
    documents.push({
      id: d.id,
      label: docLabel(d.doc_type) + (co ? " (co-borrower)" : ""),
      group: co ? "co_borrower" : "customer",
      status: docStatus(d.verification_status),
      uploaded_at: d.uploaded_at ?? null,
      href: href(d.file_url),
      url: d.file_url,
    });
  }
  for (const s of supporting) {
    if (!s.file_url) continue;
    documents.push({
      id: s.id,
      label: s.doc_label + (s.doc_for === "co_borrower" ? " (co-borrower)" : ""),
      group: "supporting",
      status: docStatus(s.status === "verified" || s.status === "rejected" ? s.status : s.upload_status),
      uploaded_at: s.uploaded_at ?? null,
      href: href(s.file_url),
      url: s.file_url,
    });
  }
  for (const c of consents) {
    const url = c.signed || c.generated;
    if (!url) continue;
    documents.push({ id: `consent-${c.id}`, label: c.signed ? "Signed consent form" : "Consent form", group: "consent", status: c.signed ? "verified" : "uploaded", uploaded_at: c.updated_at ?? null, href: href(url), url });
  }

  const cards: VerificationCardView[] = [];
  const seenCard = new Set<string>();
  for (const r of cardRows) {
    const co = r.applicant === "co_borrower";
    // Legacy co-borrower rows carry a coborrower_ prefix on the type.
    const baseType = co && r.type.startsWith("coborrower_") ? r.type.slice("coborrower_".length) : r.type;
    const base = CARD_LABELS[baseType];
    if (!base) continue;
    // An "initiating" co-borrower placeholder (written on submit) is not a check yet.
    if (co && (r.status ?? "").toLowerCase() === "initiating" && !r.admin_action) continue;
    const label = co ? `${base} (co-borrower)` : base;
    if (seenCard.has(label)) continue;
    seenCard.add(label);
    const action = (r.admin_action ?? "").toLowerCase();
    const st = (r.status ?? "").toLowerCase();
    const status: VerificationCardView["status"] =
      action === "rejected" || (action !== "accepted" && FAILED.has(st)) ? "failed" : action === "accepted" || PASSED.has(st) ? "verified" : "pending";
    const score = r.match_score != null && r.match_score !== "" ? Number(r.match_score) : null;
    const detail =
      status === "failed"
        ? r.failed_reason ?? "Did not pass"
        : score != null && !isNaN(score)
          ? baseType === "cibil"
            ? `Score ${Math.round(score)}`
            : `Match ${Math.round(score)}%`
          : null;
    cards.push({ type: co ? `co_borrower_${baseType}` : baseType, label, status, detail, at: r.completed_at ?? r.updated_at ?? null });
  }
  // Customer cards first, then the co-borrower's, each in the usual order.
  const rank = (t: string) => (t.startsWith("co_borrower_") ? 100 + CARD_ORDER.indexOf(t.slice("co_borrower_".length)) : CARD_ORDER.indexOf(t));
  cards.sort((a, b) => rank(a.type) - rank(b.type));
  return { documents, cards };
}

// ── Credit report PDF ────────────────────────────────────────────────────────

/** pdf-lib standard fonts are WinAnsi: drop anything they cannot draw. */
function ascii(v: unknown): string {
  if (v == null || v === "") return "-";
  return String(v).replace(/₹/g, "Rs ").replace(/[^\x20-\x7E -ÿ–—]/g, "");
}

function fmt(d: Date | string | null | undefined): string {
  if (!d) return "-";
  const date = d instanceof Date ? d : new Date(d);
  if (isNaN(date.getTime())) return String(d);
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }).format(date) + " IST";
}

function maskPan(pan: unknown): string {
  const s = typeof pan === "string" ? pan.trim() : "";
  return s.length >= 10 ? `${s.slice(0, 2)}XXXXX${s.slice(7)}` : s ? "XXXXXXXXXX" : "-";
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

/** Pull the readable parts out of whatever shape the bureau answered with. */
function reportFacts(api: Obj) {
  const data = obj(api.data);
  const ccr = obj(data.cCRResponse);
  const lst = Array.isArray(ccr.cIRReportDataLst) ? (ccr.cIRReportDataLst as unknown[]) : [];
  const report = obj(obj(lst[0]).cIRReportData ?? ccr.cIRReportData ?? ccr);
  const idc = obj(report.iDAndContactInfo);
  const personal = obj(idc.personalInfo ?? report.personalInfo);
  const identity = obj(idc.identityInfo ?? report.identityInfo);
  const pans = (identity.pANId ?? identity.panNumber) as unknown;
  const summary = obj(report.retailAccountsSummary ?? report.accountSummary ?? data.accountSummary);
  const enquiry = obj(report.enquirySummary ?? data.enquirySummary);
  const interp = obj(data.interpretation);
  return {
    name: obj(personal.name).fullName ?? personal.fullName ?? null,
    dob: personal.dateOfBirth ?? personal.dob ?? null,
    pan: Array.isArray(pans) ? obj(pans[0]).idNumber : data.document_id ?? null,
    rating: interp.rating ?? null,
    risk: interp.riskLevel ?? null,
    description: interp.description ?? null,
    reportId: data.reportId ?? api.decentroTxnId ?? null,
    accounts: [
      ["Total accounts", summary.noOfAccounts],
      ["Active accounts", summary.noOfActiveAccounts],
      ["Accounts in default / written off", summary.noOfWriteOffs ?? summary.noOfPastDueAccounts],
      ["Total sanctioned (Rs)", summary.totalSanctionAmount],
      ["Total current balance (Rs)", summary.totalBalanceAmount],
      ["Total past due (Rs)", summary.totalPastDue],
      ["Most recent account opened", summary.mostRecentAccount ?? summary.recentAccount],
      ["Oldest account opened", summary.oldestAccount],
    ].filter(([, v]) => v != null && v !== "") as Array<[string, unknown]>,
    enquiries: [
      ["Enquiries - last 30 days", enquiry.past30Days],
      ["Enquiries - last 12 months", enquiry.past12Months],
      ["Enquiries - last 24 months", enquiry.past24Months],
      ["Total enquiries", enquiry.total],
      ["Most recent enquiry", enquiry.recent],
    ].filter(([, v]) => v != null && v !== "") as Array<[string, unknown]>,
  };
}

export async function creditReportPdf(planId: string): Promise<{ bytes: Uint8Array; filename: string } | null> {
  const plan = await requirePlan(planId);
  const v = await getVerification(planId);
  if (!v || v.credit_report_status !== "done") return null;

  const where = v.credit_verification_id
    ? eq(kycVerifications.id, v.credit_verification_id)
    : and(eq(kycVerifications.lead_id, plan.lead_id), eq(kycVerifications.verification_type, "cibil"), sql`coalesce(${kycVerifications.applicant}, 'primary') = 'primary'`);
  const [[row], [lead]] = await Promise.all([
    db.select({ api_response: kycVerifications.api_response, completed_at: kycVerifications.completed_at }).from(kycVerifications).where(where).orderBy(desc(kycVerifications.updated_at)).limit(1),
    db.select({ full_name: leads.full_name, owner_name: leads.owner_name }).from(leads).where(eq(leads.id, plan.lead_id)).limit(1),
  ]);
  const f = reportFacts(obj(row?.api_response));

  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page: PDFPage = pdf.addPage([595, 842]);
  let y = 790;
  const navy = rgb(0, 0.28, 0.67);
  const grey = rgb(0.4, 0.4, 0.45);
  const text = (s: string, x: number, size = 10, f2: PDFFont = font, color = rgb(0.1, 0.1, 0.15)) => page.drawText(ascii(s), { x, y, size, font: f2, color });
  const ensure = (h: number) => {
    if (y - h < 60) { page = pdf.addPage([595, 842]); y = 790; }
  };
  const rowLine = (k: string, val: unknown) => {
    ensure(18);
    text(k, 50, 10, font, grey);
    text(ascii(val), 260, 10, bold);
    y -= 18;
  };
  const heading = (s: string) => {
    ensure(36);
    y -= 8;
    text(s, 50, 12, bold, navy);
    y -= 6;
    page.drawLine({ start: { x: 50, y }, end: { x: 545, y }, thickness: 0.6, color: rgb(0.85, 0.87, 0.9) });
    y -= 16;
  };

  text("iTarang - Credit report summary", 50, 18, bold, navy);
  y -= 22;
  text(`File ${plan.file_no}  ·  Other/Self Finance`, 50, 10, font, grey);
  y -= 30;

  page.drawRectangle({ x: 50, y: y - 50, width: 495, height: 64, color: rgb(0.95, 0.97, 1) });
  y -= 6;
  text("Credit score", 66, 10, font, grey);
  y -= 30;
  text(v.credit_score != null ? String(v.credit_score) : "Not returned", 66, 24, bold, navy);
  if (f.rating) text(`${f.rating}${f.risk ? ` · ${String(f.risk)} risk` : ""}`, 200, 12, bold);
  y -= 40;

  heading("Customer");
  rowLine("Name (as per bureau)", f.name ?? (lead?.full_name || lead?.owner_name));
  rowLine("PAN", maskPan(f.pan));
  if (f.dob) rowLine("Date of birth (as per bureau)", f.dob);

  heading("Report");
  rowLine("Pulled on", fmt(v.credit_report_run_at ?? row?.completed_at));
  rowLine("Report reference", f.reportId);
  if (f.description) rowLine("Reading", f.description);

  if (f.accounts.length) {
    heading("Accounts");
    for (const [k, val] of f.accounts) rowLine(k, val);
  }
  if (f.enquiries.length) {
    heading("Enquiries");
    for (const [k, val] of f.enquiries) rowLine(k, val);
  }

  ensure(40);
  y -= 20;
  text("Summary prepared by iTarang from the credit bureau response stored on this file.", 50, 8, font, grey);
  y -= 12;
  text(`Generated ${fmt(new Date())}. Confidential - for this customer's finance file only.`, 50, 8, font, grey);

  return { bytes: await pdf.save(), filename: `credit-report-${plan.file_no}.pdf` };
}
