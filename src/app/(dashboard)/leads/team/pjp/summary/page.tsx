import { Suspense } from "react";
import { requireRole } from "@/lib/auth-utils";
import { LEADS_PAGE_ROLES } from "@/lib/leads/access";
import { hasPjp } from "@/lib/pjp/pjpStore";
import { hasPjpReview } from "@/lib/pjp/pjpReview";
import { TeamTabs } from "../../TeamViews";
import { TeamPjpSummaryView } from "./TeamPjpSummaryView";

export const dynamic = "force-dynamic";

// E-403 (7 Dec) — the manager's PJP summary (E): one row per ASM for a week —
// review status with Approve / Send back, planned vs target with red flags,
// new vs repeat, outcomes; each row opens day by day with every stop's
// previous visit, visit comments, planned purpose vs actual outcome and what
// happened on the lead that day — without opening a single lead.
export default async function TeamPjpSummaryPage() {
    const user = await requireRole([...LEADS_PAGE_ROLES]);
    const on = await hasPjp();
    const reviewOn = on ? await hasPjpReview() : false;
    return (
        <div className="px-4 sm:px-6 md:px-8 py-6 space-y-5 max-w-[1500px]">
            <header className="space-y-3">
                <div className="m-hide">
                    <h1 className="text-2xl font-semibold tracking-tight text-gray-900">Team PJP</h1>
                    <p className="mt-1 text-sm text-gray-500">
                        Every ASM&apos;s week at a glance: submitted or not, planned against the daily target, new and repeat visits, and what each visit achieved.
                        Open a row for the day-wise stops.
                    </p>
                </div>
                <TeamTabs active="pjp-summary" />
            </header>
            {!on ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                    PJP is not set up on this server yet (migration E-401). Ask IT to apply <code>drizzle/E-401_pjp_plans.sql</code>.
                </div>
            ) : (
                <>
                    {!reviewOn ? (
                        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                            The review loop and visit reports need migration E-403 (<code>drizzle/E-403_pjp_review_visit_report.sql</code>). Until it is applied the rest of this page works, but
                            nothing can be submitted or approved.
                        </div>
                    ) : null}
                    <Suspense>
                        <TeamPjpSummaryView me={user.id} />
                    </Suspense>
                </>
            )}
        </div>
    );
}
