import { requireRole } from "@/lib/auth-utils";
import { LEADS_PAGE_ROLES } from "@/lib/leads/access";
import { hasTransferRequests } from "@/lib/leads/transferRequests";
import { TransferRequestsView } from "./TransferRequestsView";

export const dynamic = "force-dynamic";

// E-402 — lead transfer requests. An ASM (or ISR) asked for a lead someone
// else owns, usually from the PJP plan. The owner, the Sales Head, Admin and
// CEO see the open asks here and approve (the lead is reassigned to the
// requester) or decline (5 Dec: no Partner / manager level). Everyone sees
// their own asks under "My requests".
export default async function TransferRequestsPage({ searchParams }: { searchParams: Promise<{ scope?: string }> }) {
    const user = await requireRole([...LEADS_PAGE_ROLES]);
    const sp = await searchParams;
    const on = await hasTransferRequests();
    return (
        <div className="px-4 sm:px-6 md:px-8 py-6 space-y-5 max-w-[1200px]">
            <header className="m-hide">
                <h1 className="text-2xl font-semibold tracking-tight text-gray-900">Lead transfer requests</h1>
                <p className="mt-1 text-sm text-gray-500">
                    Someone wants a lead that is with another person. The lead&apos;s owner, the Sales Head, Admin or CEO can approve (the lead moves to
                    them, with the usual transfer note) or decline.
                </p>
            </header>
            {!on ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                    Transfer requests are not set up on this server yet (migration E-402). Ask IT to apply <code>drizzle/E-402_lead_transfer_requests.sql</code>.
                </div>
            ) : (
                <TransferRequestsView me={user.id} initialTab={sp.scope === "mine" ? "mine" : "decide"} />
            )}
        </div>
    );
}
