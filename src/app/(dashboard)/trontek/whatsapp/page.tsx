/** Trontek's WhatsApp activity: iTarang's own screens. Every API narrows them to the caller's team. */
import { Suspense } from "react";

import { WhatsAppOnboardingTabs } from "@/app/(dashboard)/admin/whatsapp-onboarding/_components/WhatsAppOnboardingTabs";
import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_ROLES } from "@/lib/trontek/accessRules";

export const dynamic = "force-dynamic";

export default async function TrontekWhatsappPage() {
  // iTarang staff have their own page, which already lists everyone.
  const user = await requireRole([...TRONTEK_ROLES]);
  return (
    <div className="mx-auto max-w-7xl space-y-5 p-6">
      <header>
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">WhatsApp</h1>
        <p className="mt-1 text-sm text-slate-500">
          {user.role === "trontek_manager"
            ? "What your sales executives, their dealers and customers are doing on WhatsApp."
            : "What Trontek sales executives, their dealers and customers are doing on WhatsApp."}
        </p>
      </header>
      <Suspense fallback={<p className="py-10 text-sm text-slate-500">Loading…</p>}>
        <WhatsAppOnboardingTabs viewerRole={user.role} trontek />
      </Suspense>
    </div>
  );
}
