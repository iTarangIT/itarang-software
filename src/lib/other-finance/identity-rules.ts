/**
 * 31 Dec 2026 — the dealer enters the instalment plan only once the customer's
 * Aadhaar AND PAN are verified. Pure rules; the reads are in ./identity.ts.
 */
export type IdentityCheck = "aadhaar" | "pan";
export const IDENTITY_LABEL: Record<IdentityCheck, string> = { aadhaar: "Aadhaar", pan: "PAN" };

export interface Identity {
  aadhaar: boolean;
  pan: boolean;
}

const PASSED = new Set(["success", "verified", "completed", "accepted", "approved"]);

/** One check: the provider passed it and no reviewer turned it down, or a reviewer accepted it. */
export function checkPassed(r: { status?: string | null; admin_action?: string | null }): boolean {
  if (r.admin_action === "accepted") return true;
  return r.admin_action !== "rejected" && PASSED.has((r.status ?? "").toLowerCase());
}

/** From the customer's own rows (never the co-borrower's), newest first. */
export function identityOf(rows: Array<{ type: string; status: string | null; admin_action: string | null }>): Identity {
  const passed = (t: IdentityCheck) => {
    const r = rows.find((x) => x.type === t);
    return !!r && checkPassed(r);
  };
  return { aadhaar: passed("aadhaar"), pan: passed("pan") };
}

/** "Aadhaar and PAN", "PAN" … or null when both are verified. */
export function identityMissing(i: Identity): string | null {
  const left = (["aadhaar", "pan"] as const).filter((t) => !i[t]).map((t) => IDENTITY_LABEL[t]);
  return left.length ? left.join(" and ") : null;
}

/**
 * What this file still waits for before its plan can be entered (null = nothing).
 * A plan already entered, or a battery that already went out from the lead's
 * Step 5, is never held back.
 */
export function planWaitsFor(
  plan: { status: string; plan_entered_at?: Date | string | null; battery_snapshot?: unknown },
  identity: Identity,
): string | null {
  if (plan.status !== "needs_decision" && plan.status !== "approved") return null;
  if (plan.plan_entered_at) return null;
  if ((plan.battery_snapshot as { source?: string } | null)?.source === "lead_step5_dispatch") return null;
  return identityMissing(identity);
}
