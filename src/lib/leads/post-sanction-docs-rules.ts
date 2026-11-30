/**
 * E-399 (27 Nov 2026) — post-sanction documents, pure rules (no I/O; tested in
 * __tests__/post-sanction-docs-rules.test.ts). The DB side is
 * ./post-sanction-docs.ts.
 *
 * After the NBFC sanctions, the dealer and the iTarang salesperson who sent the
 * file upload what is still pending: battery installation photos, the invoice,
 * and anything else the lender asked for.
 */

export const POST_SANCTION_DOC_TYPES = ["installation_photo", "invoice", "other"] as const;
export type PostSanctionDocType = (typeof POST_SANCTION_DOC_TYPES)[number];

export const POST_SANCTION_DOC_LABELS: Record<PostSanctionDocType, string> = {
  installation_photo: "Battery installation photo",
  invoice: "Invoice",
  other: "Other document",
};

/**
 * Nothing is required (30 Nov 2026): post-sanction documents are OPTIONAL. If
 * the dealer / salesperson uploads, the files are stored and shown to admin,
 * Sales Head and the lender; if not, nothing waits on them and nobody is told
 * something is "still needed". Kept as a list so a type can be made required
 * again in one place.
 */
export const REQUIRED_POST_SANCTION_TYPES: readonly PostSanctionDocType[] = [];

export const POST_SANCTION_MAX_FILES = 30;
export const POST_SANCTION_MAX_BYTES = 50 * 1024 * 1024;

export function isPostSanctionDocType(v: unknown): v is PostSanctionDocType {
  return typeof v === "string" && (POST_SANCTION_DOC_TYPES as readonly string[]).includes(v);
}

/** kyc_status values that mean the lender has sanctioned (or later). */
const SANCTIONED_STATUSES = new Set(["loan_sanctioned", "dispatched", "sold"]);

/** Sanctioned = a sanction row exists, or the file's status is at/after sanction. */
export function isSanctioned(f: { kycStatus: string | null | undefined; hasSanctionRow: boolean }): boolean {
  return f.hasSanctionRow || SANCTIONED_STATUSES.has(String(f.kycStatus ?? "").toLowerCase());
}

export interface PostSanctionSummary {
  counts: Record<PostSanctionDocType, number>;
  missing: PostSanctionDocType[];
  complete: boolean;
}

export function summarize(docs: { doc_type: string }[]): PostSanctionSummary {
  const counts: Record<PostSanctionDocType, number> = { installation_photo: 0, invoice: 0, other: 0 };
  for (const d of docs) if (isPostSanctionDocType(d.doc_type)) counts[d.doc_type] += 1;
  const missing = REQUIRED_POST_SANCTION_TYPES.filter((t) => counts[t] === 0);
  return { counts, missing, complete: missing.length === 0 };
}

/** Roles that always see and manage every file's post-sanction documents. */
export const POST_SANCTION_STAFF_ROLES = new Set(["admin", "sales_head", "ceo", "business_head"]);

/** Who opens Leads › Post-sanction docs (the salesperson list; staff see every file). */
export const POST_SANCTION_PAGE_ROLES = [
  "admin",
  "ceo",
  "business_head",
  "sales_head",
  "asm",
  "inside_sales_rep",
  "sales_manager",
  "sales_executive",
] as const;

export type PostSanctionAccess = "manage" | "upload" | "view" | "none";

/**
 * Who may do what. `manage` = upload + remove anyone's file (iTarang staff);
 * `upload` = upload + remove own files (the file's dealer / the house acting
 * for it, the salesperson who sent it); `view` = read only (the lender).
 */
export function postSanctionAccess(f: {
  role: string | null | undefined;
  userId: string;
  /** The viewer is the file's dealer, or the house login on a file it pushed out. */
  dealerOfFile: boolean;
  /** lead_dealer_reviews.initiated_by_user_id + leads.uploader_id. */
  salespersonIds: (string | null | undefined)[];
  /** The viewer holds a seat in an NBFC the file was sent to. */
  lenderOfFile: boolean;
}): PostSanctionAccess {
  const role = String(f.role ?? "").toLowerCase();
  if (POST_SANCTION_STAFF_ROLES.has(role)) return "manage";
  if (role === "dealer") return f.dealerOfFile ? "upload" : "none";
  if (f.salespersonIds.some((id) => !!id && id === f.userId)) return "upload";
  if (f.lenderOfFile) return "view";
  return "none";
}

/** May this person remove this file? Staff any; others only what they uploaded. */
export function mayRemove(access: PostSanctionAccess, userId: string, uploadedBy: string | null): boolean {
  if (access === "manage") return true;
  return access === "upload" && !!uploadedBy && uploadedBy === userId;
}
