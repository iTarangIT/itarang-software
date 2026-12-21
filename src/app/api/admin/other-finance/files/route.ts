/**
 * GET /api/admin/other-finance/files?status=open|decided|all
 * The KYC-review "Other Finance" tab: one row per file with the dealer, wallet
 * chip, credit-report state, and how long it has waited for a decision.
 */
import { desc, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { otherFinancePlans } from "@/lib/db/schema";
import { adminCaller, dealerNames, ofRoute, ok } from "@/lib/other-finance/api";
import { PRE_DECISION_STATUSES } from "@/lib/other-finance/files";
import { fileRows } from "@/lib/other-finance/views";
import { allWallets, n } from "@/lib/other-finance/wallet";
import { trontekDealerViewOnly } from "@/lib/trontek/accessRules";
import { trontekAccountsOf } from "@/lib/trontek/leads";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (req: Request) => {
  const admin = await adminCaller();
  const tab = new URL(req.url).searchParams.get("status") ?? "open";
  const statuses =
    tab === "open" ? [...PRE_DECISION_STATUSES, "needs_decision"] : tab === "decided" ? ["approved", "rejected", "active", "closed", "cancelled"] : null;
  const plans = await db
    .select()
    .from(otherFinancePlans)
    .where(statuses ? inArray(otherFinancePlans.status, statuses) : undefined)
    .orderBy(desc(otherFinancePlans.updated_at))
    .limit(500);
  const [rows, names, wallets, trontekDealers] = await Promise.all([fileRows(plans), dealerNames(plans.map((p) => p.dealer_code)), allWallets(), trontekAccountsOf(plans.map((p) => p.dealer_code))]);
  const balance = new Map(wallets.map((w) => [w.dealer_code, n(w.balance)]));
  const now = Date.now();
  const files = rows.map((r) => {
    const d = names.get(r.dealer_code);
    const trontek = trontekDealers.has(r.dealer_code);
    const since = r.status === "needs_decision" && r.results_ready_at ? r.results_ready_at : r.created_at;
    return {
      ...r,
      dealer_name: d?.company ?? r.dealer_code,
      dealer_owner: d?.owner ?? null,
      trontek,
      view_only: trontek && trontekDealerViewOnly(admin.role),
      wallet_balance: balance.get(r.dealer_code) ?? 0,
      waiting_hours: Math.max(0, Math.round((now - new Date(since).getTime()) / 36e5)),
    };
  });
  const counts = { open: 0, needs_decision: 0, waiting_wallet: 0, report_pending: 0 };
  for (const f of files) {
    if ([...PRE_DECISION_STATUSES, "needs_decision"].includes(f.status)) counts.open += 1;
    if (f.status === "needs_decision") counts.needs_decision += 1;
    if (f.status === "waiting_wallet") counts.waiting_wallet += 1;
    if (f.status === "report_pending") counts.report_pending += 1;
  }
  return ok({ files, counts, tab });
});
