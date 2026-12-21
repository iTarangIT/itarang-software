/** Trontek's dealer verification queue: iTarang's own screen. The API narrows it to the caller's team. */
import DealerVerificationPage from "@/app/(dashboard)/admin/dealer-verification/page";
import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";

export default async function TrontekVerificationPage() {
  await requireRole([...TRONTEK_PAGE_ROLES]);
  return <DealerVerificationPage />;
}
