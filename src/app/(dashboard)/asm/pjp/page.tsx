import { requireRole } from "@/lib/auth-utils";
import { PJP_VIEW_ROLES } from "@/lib/pjp/pjpRoute";
import { istToday, weekOf, ISO_DATE_RE } from "@/lib/pjp/pjpRules";
import { hasPjp } from "@/lib/pjp/pjpStore";
import { PjpTab } from "./_components/PjpTab";

export const dynamic = "force-dynamic";

// E-401 — PJP (Pre-Journey Plan): the ASM plans the week dealer by dealer, day
// by day; Check-in opens the GPS + photo capture; the plan is locked from
// midnight of each day (cancel with a reason only). Managers may look.
// Design: docs/pjp-whatsapp-crm-plan.html §8.1 / §8.1-M.
export default async function PjpPage({ searchParams }: { searchParams: Promise<{ week?: string }> }) {
    const user = await requireRole([...PJP_VIEW_ROLES]);
    const sp = await searchParams;
    const today = istToday();
    const anchor = sp.week && ISO_DATE_RE.test(sp.week) ? sp.week : today;
    const on = await hasPjp();
    return (
        <div className="px-4 sm:px-6 md:px-8 py-6 space-y-4 max-w-[1600px]">
            <header className="flex items-start justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-semibold tracking-tight text-gray-900">PJP · week plan</h1>
                    <p className="mt-1 text-sm text-gray-600">
                        Plan which dealer you visit on which day. Check-in from the stop at the shop. Today&apos;s plan is locked – cancel only.
                    </p>
                </div>
            </header>
            {!on ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                    PJP is not set up on this server yet (migration E-401). Ask IT to apply <code>drizzle/E-401_pjp_plans.sql</code>.
                </div>
            ) : (
                <PjpTab canEdit={user.role === "asm"} todayIst={today} initialWeek={weekOf(anchor).start} />
            )}
        </div>
    );
}
