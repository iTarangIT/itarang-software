/**
 * E-403 — the review loop's bell / email rows. Submitted → the ASM's manager
 * (reporting line) + Sales Head / Business Head with one-click Approve (a
 * send-back needs a note, so that button opens the page). Decided → the ASM.
 * Never throws: a notification miss must not undo a submit.
 */
import { emit } from "@/lib/notifications/emit";
import { adminParty } from "@/lib/notifications/provenance";
import { REVIEW_LABEL, weekLabel, type ReviewStatus } from "./pjpRules";
import { managersOf, planOwnerName } from "./pjpReview";
import type { PlanRow } from "./pjpStore";

export const TEAM_PJP_PAGE = "/leads/team/pjp/summary";
export const PJP_SUBMIT_NOTIFY_ROLES = ["sales_head", "business_head"] as const;

export async function notifyWeekSubmitted(plan: PlanRow, counts: { stops: number; days: number }, submitter: { id: string; name?: string | null }): Promise<void> {
    try {
        const who = submitter.name?.trim() || (await planOwnerName(plan.owner_user_id)) || "An ASM";
        const label = weekLabel(plan.period_start);
        const href = `${TEAM_PJP_PAGE}?week=${plan.period_start}&member=${encodeURIComponent(plan.owner_user_id)}`;
        const actions = [
            { label: "Approve", endpoint: `/api/pjp/plans/${plan.id}/review`, method: "POST" as const, body: { action: "approved" }, variant: "primary" as const, successLabel: "Approved", confirm: `Approve ${who}'s plan for ${label}?` },
            { label: "Send back", endpoint: href, opensHref: true, variant: "neutral" as const },
        ];
        const managers = (await managersOf(plan.owner_user_id)).filter((m) => m.id !== submitter.id);
        const to: Parameters<typeof emit>[0]["to"] = managers.map((m) => ({
            audience: { kind: "user" as const, userId: m.id },
            as: adminParty(m.name),
            href,
            actions,
            title: `${who} submitted the PJP for ${label}`,
            message: `${counts.stops} stops over ${counts.days} days. Approve, or open it and send it back with a note.`,
        }));
        to.push({
            audience: { kind: "roles", roles: [...PJP_SUBMIT_NOTIFY_ROLES] },
            as: adminParty(),
            href,
            actions,
            message: `${who} submitted their dealer visit plan for ${label}: ${counts.stops} stops over ${counts.days} days. Their manager or you can approve it or send it back.`,
        });
        await emit({
            type: "pjp.week_submitted",
            title: `PJP submitted: ${who} · ${label}`,
            message: `${counts.stops} stops over ${counts.days} days, waiting for review.`,
            stage: "PJP",
            from: adminParty(who),
            actorUserId: submitter.id,
            exceptUserIds: [submitter.id],
            data: { plan_id: plan.id, owner_user_id: plan.owner_user_id, week_start: plan.period_start, stops: counts.stops, days: counts.days },
            to,
        });
    } catch (e) {
        console.error("[pjp] notify submitted failed:", e);
    }
}

export async function notifyWeekReviewed(plan: PlanRow, decision: Extract<ReviewStatus, "approved" | "changes_requested">, note: string | null, reviewer: { id: string; name?: string | null }): Promise<void> {
    try {
        const by = reviewer.name?.trim() || "Your manager";
        const label = weekLabel(plan.period_start);
        const approved = decision === "approved";
        await emit({
            type: approved ? "pjp.week_approved" : "pjp.week_sent_back",
            title: approved ? `PJP approved · ${label}` : `PJP sent back · ${label}`,
            message: approved
                ? `${by} approved your plan for ${label}.${note ? ` Note: ${note}` : ""}`
                : `${by} sent your plan for ${label} back: ${note ?? ""} Update the stops and submit again.`,
            stage: "PJP",
            from: adminParty(by),
            actorUserId: reviewer.id,
            data: { plan_id: plan.id, week_start: plan.period_start, review_status: decision, note },
            to: [{ audience: { kind: "user", userId: plan.owner_user_id }, as: adminParty(await planOwnerName(plan.owner_user_id)), href: `/asm/pjp?week=${plan.period_start}` }],
        });
    } catch (e) {
        console.error("[pjp] notify reviewed failed:", e, REVIEW_LABEL[decision]);
    }
}
