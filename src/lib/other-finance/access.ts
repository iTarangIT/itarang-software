/**
 * Other Finance — access period (doc §6.2, §11 "Access period ends in 30 days ·
 * ended", §13 Phase 3 "Renewal after 12 months").
 */
import { and, eq, gte, isNull, lt, lte, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { otherFinancePlans } from "@/lib/db/schema";
import { accessState, renewedUntil, ACCESS_WARN_DAYS, type AccessState } from "./access-rules";
import { OfError, conflict, forbidden } from "./errors";
import { requirePlan, type PlanRow } from "./files";
import { notifyAccessEnded, notifyAccessEnding, notifyAccessRenewed } from "./notify";
import { effectivePrices } from "./settings";
import { postDealerCharge } from "./wallet";

export { accessState, renewedUntil, ACCESS_WARN_DAYS, type AccessState } from "./access-rules";

/** Throw 403 when the file's access period has ended (battery view, off-requests, reminders). */
export function assertFullAccess(plan: PlanRow, now: Date = new Date()): AccessState {
  const a = accessState(plan, now);
  if (a.read_only) throw forbidden("The access period for this file has ended. Renew the file to use battery features again.");
  return a;
}

/** Phase 3 — renew: charge `renewal_charge` (0 = free) and extend access_until by `access_months`. */
export async function renewAccess(planId: string, args: { dealerCode: string; by: string | null }) {
  const plan = await requirePlan(planId);
  if (plan.dealer_code !== args.dealerCode) throw forbidden("Not your file");
  if (!["active", "closed"].includes(plan.status) || !plan.access_until) throw conflict("Only a dispatched file can be renewed.");
  const a = accessState(plan);
  if (!a.renewable) throw conflict(`Access runs until ${a.until?.toLocaleDateString("en-IN")} — renewal opens ${ACCESS_WARN_DAYS} days before it ends.`);
  const prices = await effectivePrices(plan.dealer_code);
  const until = renewedUntil(plan.access_until, prices.access_months);
  const out = await db.transaction(async (tx) => {
    let ledgerId: string | null = null;
    if (prices.renewal_charge > 0) {
      const led = await postDealerCharge({
        tx,
        dealerCode: plan.dealer_code,
        chargeType: "renewal",
        amount: prices.renewal_charge,
        planId: plan.id,
        leadId: plan.lead_id,
        postedBy: args.by,
        description: `Access renewed ${prices.access_months} months · ${plan.file_no}`,
      });
      ledgerId = led?.id ?? null;
    }
    const [updated] = await tx
      .update(otherFinancePlans)
      .set({
        access_until: until,
        access_warned_at: null,
        access_ended_notified_at: null,
        renewed_count: sql`${otherFinancePlans.renewed_count} + 1`,
        renewal_ledger_id: ledgerId,
        updated_at: new Date(),
      })
      .where(eq(otherFinancePlans.id, plan.id))
      .returning();
    return { plan: updated, charged: prices.renewal_charge, ledgerId };
  });
  void notifyAccessRenewed(out.plan, { until, charged: out.charged });
  return { ...out, access: accessState(out.plan) };
}

/** Cron: 30-day warnings and "ended" notices, once each per file. */
export async function runAccessNotices(now: Date = new Date()) {
  const soon = new Date(now.getTime() + ACCESS_WARN_DAYS * 86_400_000);
  const ending = await db
    .select()
    .from(otherFinancePlans)
    .where(and(eq(otherFinancePlans.status, "active"), isNull(otherFinancePlans.access_warned_at), gte(otherFinancePlans.access_until, now), lte(otherFinancePlans.access_until, soon)));
  for (const p of ending) {
    await db.update(otherFinancePlans).set({ access_warned_at: now }).where(and(eq(otherFinancePlans.id, p.id), isNull(otherFinancePlans.access_warned_at)));
    await notifyAccessEnding(p, accessState(p, now));
  }
  const ended = await db
    .select()
    .from(otherFinancePlans)
    .where(and(eq(otherFinancePlans.status, "active"), isNull(otherFinancePlans.access_ended_notified_at), lt(otherFinancePlans.access_until, now)));
  for (const p of ended) {
    await db.update(otherFinancePlans).set({ access_ended_notified_at: now }).where(and(eq(otherFinancePlans.id, p.id), isNull(otherFinancePlans.access_ended_notified_at)));
    await notifyAccessEnded(p);
  }
  return { warned: ending.length, ended: ended.length };
}

export { OfError };
