/**
 * Dealer validation for Trontek managers and management: iTarang's own queue,
 * view only (22 Dec 2026). The API lists only dealers credited to the caller's
 * team; iTarang's Sales Head verifies and approves them.
 */
import DealerVerificationPage from "@/app/(dashboard)/admin/dealer-verification/page";
import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";

export const metadata = { title: "Trontek dealer validation" };

export default async function TrontekVerificationPage() {
  await requireRole([...TRONTEK_PAGE_ROLES]);
  return <DealerVerificationPage />;
}
