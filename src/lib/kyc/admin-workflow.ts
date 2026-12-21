import { and, desc, eq, inArray, isNull } from "drizzle-orm";

import { db } from "@/lib/db";
import {
  adminVerificationQueue,
  consentRecords,
  couponCodes,
  facilitationPayments,
  kycVerificationMetadata,
  users,
} from "@/lib/db/schema";
import { createClient } from "@/lib/supabase/server";
import { isTrontekRole } from "@/lib/trontek/accessRules";

export const ADMIN_KYC_OPEN_STATUSES = [
  "pending_itarang_verification",
  "in_progress",
  "requested_correction",
  "requested_more_info",
] as const;

export const ADMIN_KYC_TERMINAL_STATUSES = [
  "approved",
  "rejected",
  "cancelled",
] as const;

export const ADMIN_KYC_SUMMARY_STATUSES = [
  "pending_itarang_verification",
  "in_progress",
  "requested_correction",
  "rejected",
  "approved",
] as const;

export type AdminKycQueueStatus =
  | (typeof ADMIN_KYC_OPEN_STATUSES)[number]
  | (typeof ADMIN_KYC_TERMINAL_STATUSES)[number];

export type AdminKycPriority = "high" | "medium" | "normal";
export type AdminKycCaseType = "loan" | "cash";

export type AppUser = {
  id: string;
  role: string;
  name: string | null;
  email: string | null;
  dealer_id: string | null;
};

// ID 119: the admin KYC screens. On one customer file use
// requireAdminAppUserForLead — only admin / ceo / sales_head reach every file.
const ADMIN_ROLES = new Set(["admin", "ceo", "business_head", "sales_head", "sales_manager", "sales_executive"]);
const DEALER_ROLES = new Set(["dealer"]);
const CONSENT_COMPLETE_STATUSES = new Set([
  "verified",
  "digitally_signed",
  "manual_uploaded",
]);

export function createWorkflowId(prefix: string, now = new Date()): string {
  const dateStr = now.toISOString().slice(0, 10).replace(/-/g, "");
  // High-entropy suffix to avoid primary-key collisions. The previous 4-digit
  // random suffix had only 10,000 values/day, so a busy day collided (birthday
  // paradox: ~50% chance after ~118 ids) and the INSERT failed on the PK. We
  // combine the millisecond-of-day with 5 random base36 chars; two calls would
  // have to land in the same millisecond AND draw the same ~60M random value.
  const msOfDay = now.getTime() % 86_400_000;
  const rand = Math.floor(Math.random() * 36 ** 5)
    .toString(36)
    .padStart(5, "0");
  const seq = `${msOfDay.toString(36)}${rand}`;

  return `${prefix}-${dateStr}-${seq}`;
}

export async function getAuthenticatedAppUser(): Promise<AppUser | null> {
  const supabase = await createClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) return null;

  const rows = await db
    .select({
      id: users.id,
      role: users.role,
      name: users.name,
      email: users.email,
      dealer_id: users.dealer_id,
    })
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1);

  if (rows.length > 0) {
    return rows[0];
  }

  if (!user.email) return null;

  const fallbackRows = await db
    .select({
      id: users.id,
      role: users.role,
      name: users.name,
      email: users.email,
      dealer_id: users.dealer_id,
    })
    .from(users)
    .where(eq(users.email, user.email))
    .limit(1);

  return fallbackRows[0] ?? null;
}

export async function requireAdminAppUser(): Promise<AppUser | null> {
  const appUser = await getAuthenticatedAppUser();
  if (!appUser || !ADMIN_ROLES.has(appUser.role)) return null;
  return appUser;
}

/**
 * ID 119 (decided 16 Oct): the per-lead admin KYC routes. ADMIN_ROLES still
 * opens the admin screens, but on ONE customer file only Admin, CEO and Sales
 * Head pass on any file; Business Head, Sales Manager and Sales Executive pass
 * only on files they own (requireLeadAccess backOfficeMayReachLead). Null =
 * refuse, exactly like requireAdminAppUser.
 */
export async function requireAdminAppUserForLead(leadId: string): Promise<AppUser | null> {
  const appUser = await getAuthenticatedAppUser();
  // E-410: a Trontek login passes only for its own dealers' customers (below).
  if (!appUser || !leadId || !(ADMIN_ROLES.has(appUser.role) || isTrontekRole(appUser.role))) return null;
  const { backOfficeMayReachLead } = await import("@/lib/auth/requireLeadAccess");
  return (await backOfficeMayReachLead(appUser, leadId)) ? appUser : null;
}

/**
 * E-410: requireAdminAppUserForLead for a step that CHANGES the customer's KYC.
 * iTarang staff only view a Trontek customer's. Every action route under
 * /api/admin/kyc/[leadId] uses this; loan-stage routes keep the gate above.
 */
export async function requireKycReviewerForLead(leadId: string): Promise<AppUser | null> {
  const appUser = await requireAdminAppUserForLead(leadId);
  if (!appUser) return null;
  const { trontekKycViewOnly } = await import("@/lib/trontek/leads");
  return (await trontekKycViewOnly(appUser.role, leadId)) ? null : appUser;
}

export async function requireDealerAppUser(): Promise<AppUser | null> {
  const appUser = await getAuthenticatedAppUser();
  if (!appUser || !DEALER_ROLES.has(appUser.role)) return null;
  return appUser;
}

export async function isDealerKycEditsLocked(
  leadId: string,
): Promise<boolean> {
  const rows = await db
    .select({ dealer_edits_locked: kycVerificationMetadata.dealer_edits_locked })
    .from(kycVerificationMetadata)
    .where(eq(kycVerificationMetadata.lead_id, leadId))
    .limit(1);

  return rows[0]?.dealer_edits_locked ?? false;
}

export function buildDealerEditLockMessage(): string {
  return "This KYC case has already been submitted for iTarang verification. Dealer edits are locked.";
}

export async function getReservedCouponForLead(leadId: string): Promise<{
  couponCode: string | null;
  couponStatus: string | null;
  paymentMethod: string | null;
}> {
  const [couponRows, paymentRows] = await Promise.all([
    db
      .select({
        couponCode: couponCodes.code,
        couponStatus: couponCodes.status,
      })
      .from(couponCodes)
      .where(eq(couponCodes.used_by_lead_id, leadId))
      .orderBy(desc(couponCodes.validated_at), desc(couponCodes.created_at))
      .limit(1),
    db
      .select({
        couponCode: facilitationPayments.coupon_code,
        paymentMethod: facilitationPayments.payment_method,
      })
      .from(facilitationPayments)
      .where(eq(facilitationPayments.lead_id, leadId))
      .orderBy(desc(facilitationPayments.created_at))
      .limit(1),
  ]);

  const couponRow = couponRows[0];
  const paymentRow = paymentRows[0];

  return {
    couponCode: couponRow?.couponCode ?? paymentRow?.couponCode ?? null,
    couponStatus: couponRow?.couponStatus ?? null,
    paymentMethod: paymentRow?.paymentMethod ?? null,
  };
}

export async function isConsentCompleted(leadId: string): Promise<boolean> {
  const consentRows = await db
    .select({ consent_status: consentRecords.consent_status })
    .from(consentRecords)
    .where(eq(consentRecords.lead_id, leadId))
    .orderBy(
      desc(consentRecords.verified_at),
      desc(consentRecords.signed_at),
      desc(consentRecords.created_at),
    )
    .limit(1);

  const consentStatus = consentRows[0]?.consent_status ?? null;
  return consentStatus ? CONSENT_COMPLETE_STATUSES.has(consentStatus) : false;
}

export function determineCaseType(params: {
  paymentMethod: string | null;
  documentsCount: number;
}): AdminKycCaseType {
  const paymentMethod = params.paymentMethod?.toLowerCase().trim() ?? "";

  if (["finance", "other_finance", "dealer_finance"].includes(paymentMethod)) {
    return "loan";
  }

  return params.documentsCount > 3 ? "loan" : "cash";
}

export function requiredDocumentCount(caseType: AdminKycCaseType): number {
  return caseType === "loan" ? 11 : 3;
}

export function calculateQueuePriority(input: {
  createdAt: Date;
  status: string;
}): AdminKycPriority {
  const ageHours =
    (Date.now() - new Date(input.createdAt).getTime()) / (1000 * 60 * 60);

  if (
    ["requested_correction", "rejected", "approved"].includes(input.status) &&
    ageHours > 12
  ) {
    return "high";
  }

  if (
    ["requested_correction", "rejected", "approved"].includes(input.status) &&
    ageHours > 10
  ) {
    return "medium";
  }

  return "normal";
}

export function formatSlaAge(createdAt: Date): string {
  const elapsedMs = Date.now() - new Date(createdAt).getTime();
  const totalMinutes = Math.max(0, Math.floor(elapsedMs / (1000 * 60)));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  return `${hours}h ${minutes.toString().padStart(2, "0")}m`;
}

export async function getOpenQueueEntryForLead(leadId: string) {
  const rows = await db
    .select()
    .from(adminVerificationQueue)
    .where(
      and(
        eq(adminVerificationQueue.lead_id, leadId),
        inArray(
          adminVerificationQueue.status,
          ADMIN_KYC_OPEN_STATUSES as unknown as string[],
        ),
      ),
    )
    .orderBy(desc(adminVerificationQueue.created_at))
    .limit(1);

  return rows[0] ?? null;
}

// Idempotently make sure an open admin-queue entry exists for the lead so it
// surfaces on /admin/kyc-review. Used by consent finalisation paths (manual
// signed-PDF upload, digital esign sync) — without it the case stays invisible
// to admins until the dealer hits Submit-for-Verification, which itself
// requires admin-verified consent. Returns the entry id (existing or new).
//
// `armSla` (E-246/E-248) starts the auto-approval clock on the row. It is
// OPT-IN because most callers run at consent time, before the documents exist —
// a clock started there could expire before there is anything to review. Pass
// it only from a path that IS the submission moment (the WhatsApp finalize
// step, which has no web Submit button to retro-stamp the row the way
// /api/kyc/[leadId]/submit-verification does). Stamped only while the feature
// is enabled and only where no clock is already running, so a repeat call can
// never push a deadline out.
export async function ensureAdminKycQueueEntry(
  leadId: string,
  opts: { armSla?: boolean } = {},
): Promise<string> {
  const now = new Date();

  // Resolved once; null when the caller did not ask, the feature is off, or the
  // settings read failed — every one of which means "do not touch the clock".
  const slaStamp = await (async () => {
    if (!opts.armSla) return null;
    const { getKycAutoApprovalSettingsForLead, slaStampFor } = await import(
      "@/lib/kyc/auto-approval-settings"
    );
    // 8 Dec 2026: scoped to the lead's finance kind ("Applies to").
    const settings = await getKycAutoApprovalSettingsForLead(leadId);
    const stamp = slaStampFor(now, settings);
    return stamp.sla_due_at ? stamp : null;
  })();

  const existing = await getOpenQueueEntryForLead(leadId);
  if (existing) {
    // Arm the existing row only when its clock has never started AND the sweep
    // has never finalised it — mirroring the guarded retro-stamp in
    // submit-verification.
    if (slaStamp && !existing.sla_due_at && !existing.auto_approved_at) {
      await db
        .update(adminVerificationQueue)
        .set({ ...slaStamp, updated_at: now })
        .where(
          and(
            eq(adminVerificationQueue.id, existing.id),
            isNull(adminVerificationQueue.sla_due_at),
          ),
        );
    }
    return existing.id;
  }

  const id = createWorkflowId("ADMQ", now);
  await db.insert(adminVerificationQueue).values({
    id,
    queue_type: "kyc_verification",
    lead_id: leadId,
    priority: "normal",
    assigned_to: null,
    submitted_by: null,
    status: "pending_itarang_verification",
    submitted_at: now,
    ...(slaStamp ?? {}),
    created_at: now,
    updated_at: now,
  });
  return id;
}
