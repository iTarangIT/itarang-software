import { Suspense } from "react";
import { requireRole } from "@/lib/auth-utils";
import { LEADS_PAGE_ROLES } from "@/lib/leads/access";
import { hasPjp } from "@/lib/pjp/pjpStore";
import { TeamTabs } from "../TeamViews";
import { PjpTrackingView } from "./PjpTrackingView";

export const dynamic = "force-dynamic";

// 5 Dec — PJP tracking: every change to a plan or a stop (added, moved,
// cancelled with reason, purpose changed, visit verified, day off…) across
// weeks, filtered by date range, ASM, dealer name, change type and channel,
// with a CSV download. An ASM sees their own plan; Sales Head / Partner / CEO
// see every ASM and pick one.
export default async function PjpTrackingPage() {
    const user = await requireRole([...LEADS_PAGE_ROLES]);
    const on = await hasPjp();
    return (
        <div className="px-4 sm:px-6 md:px-8 py-6 space-y-5 max-w-[1400px]">
            <header className="space-y-3">
                <div className="m-hide">
                    <h1 className="text-2xl font-semibold tracking-tight text-gray-900">PJP tracking</h1>
                    <p className="mt-1 text-sm text-gray-500">
                        Who changed what on the dealer plan, and when. Pick a date range and a dealer to see one day&apos;s story, or download the CSV.
                    </p>
                </div>
                <TeamTabs active="pjp" />
            </header>
            {!on ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                    PJP is not set up on this server yet (migration E-401). Ask IT to apply <code>drizzle/E-401_pjp_plans.sql</code>.
                </div>
            ) : (
                <Suspense>
                    <PjpTrackingView me={user.id} isAsm={user.role === "asm"} />
                </Suspense>
            )}
        </div>
    );
}
