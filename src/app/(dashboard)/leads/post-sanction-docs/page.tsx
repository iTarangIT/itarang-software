import { requireRole } from "@/lib/auth-utils";
import { POST_SANCTION_PAGE_ROLES } from "@/lib/leads/post-sanction-docs-rules";
import { InfoTip } from "@/components/ui/info-tip";

import PostSanctionDocsView from "./PostSanctionDocsView";

export const dynamic = "force-dynamic";

// E-399 (28 Nov 2026) — Leads › Post-sanction docs. The iTarang salesperson
// who sent a file (ASM / ISR) uploads its installation photos, invoice and
// other lender documents here after the NBFC sanctions; Admin / Sales Head see
// every sanctioned file. The WhatsApp sanction prompt links here.
export default async function PostSanctionDocsPage({
  searchParams,
}: {
  searchParams: Promise<{ lead?: string }>;
}) {
  await requireRole([...POST_SANCTION_PAGE_ROLES]);
  const { lead } = await searchParams;
  return (
    <div className="px-4 sm:px-6 md:px-8 py-6 space-y-5 max-w-[1100px]">
      <header className="m-hide">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Post-sanction documents</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Sanctioned files: upload the battery installation photos and the invoice.{" "}
          <InfoTip>
            The dealer can upload the same documents from Step 5 or WhatsApp; either upload counts. The lender, the
            dealer and iTarang are told on the bell, by email and on WhatsApp.
          </InfoTip>
        </p>
      </header>
      <PostSanctionDocsView focusLeadId={lead ?? null} />
    </div>
  );
}
