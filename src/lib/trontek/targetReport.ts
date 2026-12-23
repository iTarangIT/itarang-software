/** Trontek target report and the incentives given for it. Server only. Rules: targetReportRules.ts. */
import { and, desc, eq, inArray, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { partnerMembers, partnerTargetRewards, users } from "@/lib/db/schema";
import { emit } from "@/lib/notifications/emit";
import { ADMIN_PARTY } from "@/lib/notifications/provenance";
import { listTargets, workingDayContext } from "@/lib/targets/service";
import { inr } from "./incentiveRules";
import { executivesOf } from "./performance";
import type { TrontekScope } from "./scopeRules";
import { hasTargetRewards, hasTrontekTables } from "./tables";
import { resultOf, targetMet, type ReportRow, type Reward, type RewardInput } from "./targetReportRules";
import { TeamError } from "./team";

export const REPORT_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** This month in India, as YYYY-MM. */
export const currentMonth = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 7);

export const monthLabel = (month: string) =>
  new Date(`${month.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

/** Newest first, so the first one per executive and month is in force. */
async function rewardRows(where: SQL | undefined) {
  const r = partnerTargetRewards;
  const rows = await db
    .select({
      executiveId: r.executive_id, month: r.month, amount: r.amount, voucherCode: r.voucher_code,
      voucherLink: r.voucher_link, details: r.details, by: users.name, at: r.created_at,
    })
    .from(r)
    .leftJoin(users, eq(users.id, r.created_by))
    .where(where)
    .orderBy(desc(r.month), desc(r.created_at));
  return rows.map((x) => ({
    ...x, amount: Number(x.amount), month: String(x.month).slice(0, 7), voucherHidden: false, at: new Date(x.at).toISOString(),
  }));
}

/** Every executive in scope whose manager has sent them targets for the month. */
export async function targetReport(scope: TrontekScope, month: string): Promise<{ rows: ReportRow[]; rewardsReady: boolean; monthOver: boolean }> {
  if (!(await hasTrontekTables())) return { rows: [], rewardsReady: false, monthOver: false };
  const executives = await executivesOf(scope);
  const ids = executives.map((e) => e.id);
  const [targets, ctx, rewardsReady] = await Promise.all([
    // "member": only what the executive was actually sent, at the version in force.
    listTargets({ month, userIds: ids, viewer: "member" }),
    workingDayContext(month),
    hasTargetRewards(),
  ]);
  const monthOver = ctx.working_days_total > 0 && ctx.working_days_elapsed >= ctx.working_days_total;
  const rewards = new Map<string, Reward>();
  if (rewardsReady && ids.length) {
    const t = partnerTargetRewards;
    for (const r of await rewardRows(and(inArray(t.executive_id, ids), eq(t.month, `${month}-01`)))) {
      if (!rewards.has(r.executiveId)) rewards.set(r.executiveId, r);
    }
  }
  const rows = executives.flatMap((e): ReportRow[] => {
    const mine = targets
      .filter((t) => t.user_id === e.id && t.final_target > 0)
      .map((t) => {
        const x = {
          label: t.metric_label, target: t.final_target, actual: t.progress.actual,
          perDay: t.kind === "per_day", money: t.kind === "money", unit: t.unit,
        };
        return { ...x, met: targetMet(x, monthOver) };
      });
    const reward = rewards.get(e.id) ?? null;
    if (!mine.length && !reward) return [];
    return [{ executiveId: e.id, name: e.name, managerName: e.managerName ?? "No manager", targets: mine, ...resultOf(mine), reward }];
  });
  rows.sort((a, b) => a.managerName.localeCompare(b.managerName) || a.name.localeCompare(b.name));
  return { rows, rewardsReady, monthOver };
}

/** Assign, or change, the incentive for one executive's month. The caller checks the role. */
export async function saveTargetReward(p: { executiveId: string; month: string; input: RewardInput; by: string }): Promise<void> {
  if (!(await hasTargetRewards())) throw new TeamError("Target incentives are not set up on this environment yet (E-413).", 503);
  const [member] = await db
    .select({ orgId: partnerMembers.org_id })
    .from(partnerMembers)
    .where(and(eq(partnerMembers.id, p.executiveId), eq(partnerMembers.kind, "executive")));
  if (!member) throw new TeamError("That sales executive is not in the Trontek team.", 404);

  const { rows } = await targetReport({ kind: "all" }, p.month);
  const row = rows.find((r) => r.executiveId === p.executiveId);
  // One already given can always be corrected, even if a later figure drops below the target.
  if (!row || (row.met === 0 && !row.reward)) {
    throw new TeamError(`No target has been achieved for ${monthLabel(p.month)} yet, so there is no incentive to give.`, 409);
  }
  await db.insert(partnerTargetRewards).values({
    org_id: member.orgId, executive_id: p.executiveId, month: `${p.month}-01`, amount: p.input.amount.toFixed(2),
    voucher_code: p.input.voucherCode, voucher_link: p.input.voucherLink, details: p.input.details,
    targets_met: row.met, targets_total: row.total, created_by: p.by,
  });
  console.log(`[trontek/targets] ${p.by} set the ${p.month} incentive of ${p.executiveId} to ${p.input.amount}`);
  try {
    await emit({
      type: "targets.reward",
      title: row.reward ? "Your target incentive was updated" : "You earned a target incentive",
      message: `${inr(p.input.amount)} for your ${monthLabel(p.month)} targets. Open My incentives to see the details.`,
      from: ADMIN_PARTY,
      email: false,
      to: [{ audience: { kind: "user", userId: p.executiveId }, as: ADMIN_PARTY, href: "/asm/incentives" }],
    });
  } catch (e) {
    console.error("[trontek/targets] incentive saved, but the executive was not notified", e);
  }
}

/** One executive's own incentives for targets, newest month first. */
export async function myTargetRewards(executiveId: string): Promise<Array<Reward & { month: string }>> {
  if (!(await hasTargetRewards())) return [];
  const seen = new Set<string>();
  return (await rewardRows(eq(partnerTargetRewards.executive_id, executiveId))).filter((r) => !seen.has(r.month) && !!seen.add(r.month));
}
