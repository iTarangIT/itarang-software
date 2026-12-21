/** One Trontek customer: iTarang's own review screen. Every API it calls checks the team. */
import { notFound } from "next/navigation";

import CaseReview from "@/components/kyc/CaseReview";
import KycTimeline from "@/components/kyc/KycTimeline";
import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { TRONTEK_KYC_VIEW_ONLY, trontekCoversLead, trontekKycViewOnly } from "@/lib/trontek/leads";

export const dynamic = "force-dynamic";

export default async function TrontekCustomerReviewPage({ params }: { params: Promise<{ leadId: string }> }) {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const { leadId } = await params;
  if (!(await trontekCoversLead(user, leadId))) notFound();
  const viewOnly = await trontekKycViewOnly(user.role, leadId);
  return (
    <div className="mx-auto max-w-7xl p-6">
      {viewOnly && (
        <p className="mb-3 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm text-indigo-900">{TRONTEK_KYC_VIEW_ONLY}</p>
      )}
      <KycTimeline leadId={leadId} />
      <CaseReview leadId={leadId} canRegenerateConsent={false} queueHref="/trontek/customer-kyc" showLenderTab={false} readOnly={viewOnly} />
    </div>
  );
}
