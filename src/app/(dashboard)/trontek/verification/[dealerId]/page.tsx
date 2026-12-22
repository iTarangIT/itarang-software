/**
 * One dealer, on iTarang's own review screen, view only (22 Dec 2026): actions
 * are hidden, and every action API refuses a Trontek login. Another team's
 * dealer reads as not found (requireDealerValidationReader).
 */
import DealerReviewPage from "@/app/(dashboard)/admin/dealer-verification/[dealerId]/page";
import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";

export default async function TrontekDealerReviewPage() {
  await requireRole([...TRONTEK_PAGE_ROLES]);
  return <DealerReviewPage />;
}
