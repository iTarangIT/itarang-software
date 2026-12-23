/**
 * Monthly targets of Trontek's sales executives (23 Dec 2026). Trontek management
 * sets them and sends them straight to the executive; the sales manager (own team) and
 * iTarang only view. The API enforces it.
 */
import { Suspense } from "react";

import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { TargetsView } from "../../admin/targets/TargetsView";
import TargetTabs from "./TargetTabs";

export const dynamic = "force-dynamic";
export const metadata = { title: "Trontek targets" };

const INTRO: Record<string, string> = {
  trontek_management:
    "Set each sales executive's monthly targets and send them. They go straight to the sales executive, and their sales manager can view them.",
  trontek_manager:
    "View only. Trontek management sets your team's monthly targets and sends them to each sales executive.",
};

export default async function TrontekTargetsPage() {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  return (
    <main className="mx-auto max-w-[1500px] space-y-5 p-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Targets</h1>
        <p className="mt-1 text-sm text-slate-500">
          {INTRO[(user.role ?? "").toLowerCase()] ??
            "View only. Trontek management sets these targets and sends them to the sales executives."}
        </p>
      </div>
      <TargetTabs active="targets" />
      <Suspense fallback={null}>
        <TargetsView trontek />
      </Suspense>
    </main>
  );
}
