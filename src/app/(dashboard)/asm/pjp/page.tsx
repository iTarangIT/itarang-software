import { requireRole } from "@/lib/auth-utils";
import { PJP_VIEW_ROLES, viewedOwner } from "@/lib/pjp/pjpRoute";
import { istToday, weekOf, ISO_DATE_RE } from "@/lib/pjp/pjpRules";
import { hasPjp } from "@/lib/pjp/pjpStore";
import { trackingPeople } from "@/lib/pjp/pjpTracking";
import { PjpTab } from "./_components/PjpTab";

export const dynamic = "force-dynamic";

// E-401 — PJP (Pre-Journey Plan): the ASM plans the week dealer by dealer, day
// by day; Check-in opens the GPS + photo capture; the plan is locked from
// midnight of each day (cancel with a reason only). Managers may look.
// 5 Dec — team PJP: `?owner=<user id>` shows a team member's plan, read only.
// The picker lists the viewer and every ASM with a plan in their team scope
// (direct reports; Sales Head / Partner / CEO / Admin: every ASM).
// Design: docs/pjp-whatsapp-crm-plan.html §8.1 / §8.1-M.
export default async function PjpPage({ searchParams }: { searchParams: Promise<{ week?: string; owner?: string }> }) {
    const user = await requireRole([...PJP_VIEW_ROLES]);
    const sp = await searchParams;
    const today = istToday();
    const anchor = sp.week && ISO_DATE_RE.test(sp.week) ? sp.week : today;
    const on = await hasPjp();
    const v = on ? await viewedOwner(user, sp.owner) : { ownerId: user.id, own: true, scope: null };
    const planned = on && v.scope ? await trackingPeople(v.scope) : [];
    // A manager has no plan of their own: with no `owner` picked, open the first team member's.
    const ownerId = user.role !== "asm" && !sp.owner && planned[0] ? planned[0].id : v.ownerId;
    const own = ownerId === user.id;
    const myName = ((user as { name?: string | null; email?: string | null }).name ?? "").trim() || (user as { email?: string | null }).email || "Me";
    // The viewer first (an ASM is always in the list, plan or not), then the team's ASMs with a plan.
    const people = user.role === "asm" && !planned.some((p) => p.id === user.id) ? [{ id: user.id, name: myName }, ...planned] : planned;
    const viewing = people.find((p) => p.id === ownerId);
    return (
        <div className="px-4 sm:px-6 md:px-8 py-6 space-y-4 max-w-[1600px]">
            <header className="m-hide flex items-start justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-semibold tracking-tight text-gray-900">PJP · week plan</h1>
                    <p className="mt-1 text-sm text-gray-600">
                        {own
                            ? "Plan which dealer you visit on which day. Check-in from the stop at the shop. Today's stops can be cancelled or added to, not moved."
                            : `${viewing?.name ?? "A team member"}'s plan — read only. Pick a name to see another team member, or yourself to plan.`}
                    </p>
                </div>
            </header>
            {!on ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                    PJP is not set up on this server yet (migration E-401). Ask IT to apply <code>drizzle/E-401_pjp_plans.sql</code>.
                </div>
            ) : (
                <PjpTab canEdit={own && user.role === "asm"} todayIst={today} initialWeek={weekOf(anchor).start} me={user.id} owner={ownerId} people={people} />
            )}
        </div>
    );
}
