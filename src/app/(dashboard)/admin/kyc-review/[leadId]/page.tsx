import CaseReview from "@/components/kyc/CaseReview";
import ProductReviewLinkBanner from "@/components/kyc/ProductReviewLinkBanner";
import PushToDealerPanel from "@/components/kyc/PushToDealerPanel";
import DealerCheckBanner from "@/components/leads/DealerCheckBanner";
import SchemePickCard from "@/components/leads/SchemePickCard";
import ResumeRejectedPanel from "@/components/leads/ResumeRejectedPanel";
import ActForDealerPanel from "@/components/kyc/ActForDealerPanel";
import KycTimeline from "@/components/kyc/KycTimeline";
import DealerPaymentChip from "@/components/loans/DealerPaymentChip";
import PostSanctionDocsCard from "@/components/leads/PostSanctionDocsCard";
import OtherFinancePanel from "@/components/other-finance/OtherFinancePanel";
import { getSessionUser } from "@/lib/nbfc/tenant";
import { isActForDealerRole } from "@/lib/leads/actForDealer";
import { TRONTEK_KYC_VIEW_ONLY, trontekKycViewOnly } from "@/lib/trontek/leads";

export default async function CaseReviewPage({
  params,
}: {
  params: Promise<{ leadId: string }>;
}) {
  const { leadId } = await params;
  // ID 183 (18 Oct): only Admin / Sales Head may re-issue a consent (send-consent refuses the CEO).
  const role = (await getSessionUser())?.role ?? null;
  const canActForDealer = isActForDealerRole(role);
  // E-410: Trontek reviews its own dealers' customers; the loan panels stay iTarang's.
  const viewOnly = await trontekKycViewOnly(role, leadId);

  return (
    <div className="p-6 max-w-7xl mx-auto">
      {viewOnly && (
        <p className="mb-3 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm text-indigo-900">{TRONTEK_KYC_VIEW_ONLY}</p>
      )}
      <ProductReviewLinkBanner leadId={leadId} />
      {/* E-298 — renders only once the loan is disbursed and the dealer was asked. */}
      <div className="mb-3 empty:hidden">
        <DealerPaymentChip leadId={leadId} />
      </div>
      {/* E-390: the dealer-assignment check, while it is open or rejected. */}
      <div className="mb-3 empty:hidden">
        <DealerCheckBanner leadId={leadId} admin />
      </div>
      {/* 23 Nov 2026 — NBFC rejected the file: resume it after corrected
          documents (same dealer, or a new case for another dealer). */}
      <ResumeRejectedPanel leadId={leadId} />
      {/* E-394 — admin / sales head choose the NBFC scheme before the file goes out. */}
      <SchemePickCard leadId={leadId} />
      {/* ID 33: Push to dealer (Admin / Sales Head) + push history. */}
      {!viewOnly && <PushToDealerPanel leadId={leadId} />}
      {/* ID 183: Act for dealer (Admin / Sales Head) — renders nothing for others. */}
      {!viewOnly && <ActForDealerPanel leadId={leadId} />}
      {/* E-404 — Other/Self Finance (dealer-managed instalments): verification, credit report, decision. Renders nothing otherwise. */}
      <OtherFinancePanel leadId={leadId} className="mb-4" />
      {/* E-399 — post-sanction documents (after the NBFC sanctions). */}
      <PostSanctionDocsCard leadId={leadId} className="mb-4" />
      {/* KYC history: who did what on this file's KYC, and when. */}
      <KycTimeline leadId={leadId} />
      <CaseReview leadId={leadId} canRegenerateConsent={canActForDealer} readOnly={viewOnly} />
    </div>
  );
}
