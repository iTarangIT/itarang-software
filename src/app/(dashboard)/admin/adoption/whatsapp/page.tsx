import { requireRole } from "@/lib/auth-utils";
import { WaAdoptionView } from "./_components/WaAdoptionView";

export const dynamic = "force-dynamic";

// 7 Dec 2026 — "WhatsApp Assistant – Adoption Report": per employee, per day,
// on both company numbers. Management only; same list as the API and the
// middleware row for /admin/adoption.
export default async function WaAdoptionPage() {
    await requireRole(["admin", "ceo", "sales_head", "business_head"]);

    return (
        <div className="px-6 md:px-8 py-6 space-y-5 max-w-[1400px]">
            <header>
                <h1 className="text-2xl font-semibold tracking-tight text-ink">WhatsApp adoption</h1>
                <p className="mt-1 text-sm text-ink-muted">
                    Who used the AI Assistant number and the Onboarding number, how many sessions, for how long, and what they
                    asked — per employee, per day. Phone numbers and codes in the text are masked.
                </p>
            </header>
            <WaAdoptionView />
        </div>
    );
}
