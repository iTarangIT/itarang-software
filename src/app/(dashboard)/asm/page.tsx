import { requireRole } from "@/lib/auth-utils";
import { EcofyMyLeadsCard } from "@/components/ecofy/pages";
import { AsmQueueView } from "./_components/AsmQueueView";
import { exportsOwnLeadsOnly } from "@/lib/leads/access";
import { getTeamMemberIds, getTeamPeople } from "@/lib/users/team";
import { DealerVisitsBooked } from "@/components/visits/DealerVisitsBooked";
import Link from "next/link";
import { CalendarCheck, Wallet } from "lucide-react";
import { hasPjp } from "@/lib/pjp/pjpStore";
import { isExecutiveUser } from "@/lib/trontek/executiveUser";
import { hasTrontekTables } from "@/lib/trontek/tables";

export const dynamic = "force-dynamic";

// ASM workspace — replaces the Module 0 stub. Real queue + tabs in the client
// component below; this server page just gates the role and threads the user
// id down for the "you" indicators and owner-only action enablement.
export default async function AsmQueuePage() {
    const user = await requireRole([
        "asm",
        "admin",
        "ceo",
        "sales_manager",
        "sales_head",
        "business_head",
    ]);
    // ID 199: a manager's direct reports, for the Team member pick.
    const teamPeople = exportsOwnLeadsOnly(user.role) ? await getTeamPeople(user.id) : [];
    // E-401: the week plan lives on its own page; the link shows once the tables exist.
    const pjpOn = user.role === "asm" && (await hasPjp());
    // 22 Dec 2026: a Trontek sales executive's ASM login also has their incentives and vouchers.
    const trontekExec = user.role === "asm" && (await hasTrontekTables()) && (await isExecutiveUser(user.id));

    return (
        <div className="px-4 sm:px-6 md:px-8 py-6 space-y-5 max-w-[1600px]">
            <header className="flex items-start justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-semibold tracking-tight text-gray-900">
                        My visits
                    </h1>
                    <p className="mt-1 text-sm text-gray-600">Plan visits for your leads and close deals at the shop.</p>
                </div>
                <div className="flex shrink-0 flex-wrap justify-end gap-2">
                {trontekExec ? (
                    <Link
                        href="/asm/incentives"
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-brand-sky shadow-sm hover:bg-gray-50"
                    >
                        <Wallet className="h-4 w-4" /> My incentives
                    </Link>
                ) : null}
                {pjpOn ? (
                    <Link
                        href="/asm/pjp"
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-brand-sky shadow-sm hover:bg-gray-50"
                    >
                        <CalendarCheck className="h-4 w-4" /> PJP · this week
                    </Link>
                ) : null}
                </div>
            </header>
            {/* E-307 — Ecofy leads the Sales Head assigned to this rep. */}
            <EcofyMyLeadsCard href="/asm/ecofy-leads" />
            {/* ID 241-2: next visits booked on existing dealers (hidden when there are none). */}
            <DealerVisitsBooked viewerId={user.id} teamIds={exportsOwnLeadsOnly(user.role) ? await getTeamMemberIds(user.id) : []} />
            {/* ID 244: the Showing pick and the numbers strip live in the view, so one pick drives
                the strip, the tab counts and the list together. */}
            <AsmQueueView viewerId={user.id} viewerRole={user.role} teamPeople={teamPeople} viewerName={user.name ?? null} />
        </div>
    );
}
