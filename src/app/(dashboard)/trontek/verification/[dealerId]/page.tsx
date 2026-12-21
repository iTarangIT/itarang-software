/** One Trontek dealer: iTarang's own review screen. Every API it calls checks the team. */
import DealerReviewPage from "@/app/(dashboard)/admin/dealer-verification/[dealerId]/page";
import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";

export default async function TrontekReviewPage() {
  await requireRole([...TRONTEK_PAGE_ROLES]);
  return <DealerReviewPage />;
}
