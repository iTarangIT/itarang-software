/**
 * One customer file credited to a Trontek sales executive. Trontek logins only
 * view it (22 Dec 2026): iTarang's Sales Head and CEO review it on the admin KYC
 * screen, and every action API refuses a Trontek login (requireKycReviewerForLead).
 */
import Link from "next/link";
import { notFound } from "next/navigation";

import CaseReview from "@/components/kyc/CaseReview";
import KycTimeline from "@/components/kyc/KycTimeline";
import { requireRole } from "@/lib/auth-utils";
import { isTrontekRole, TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { trontekCoversLead } from "@/lib/trontek/leads";

export const dynamic = "force-dynamic";

export default async function TrontekCustomerReviewPage({ params }: { params: Promise<{ leadId: string }> }) {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const { leadId } = await params;
  if (!(await trontekCoversLead(user, leadId))) notFound();
  const trontek = isTrontekRole(user.role);
  return (
    <div className="mx-auto max-w-7xl p-6">
      <p className="mb-3 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm text-indigo-900">
        {trontek ? (
          "iTarang reviews this customer's KYC and sends the file to the lender. You can follow its progress here."
        ) : (
          <>
            View only here.{" "}
            <Link href={`/admin/kyc-review/${encodeURIComponent(leadId)}`} className="font-semibold underline">
              Review it on the KYC review screen
            </Link>
            .
          </>
        )}
      </p>
      <KycTimeline leadId={leadId} />
      <CaseReview leadId={leadId} canRegenerateConsent={false} queueHref="/trontek/customer-kyc" showLenderTab={false} readOnly />
    </div>
  );
}
