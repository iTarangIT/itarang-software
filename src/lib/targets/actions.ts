/**
 * The register's actions, shared by /api/admin/targets and /api/trontek/targets.
 * Who may do what is enforced in ./service.ts; the Trontek route first refuses
 * actions its caller's role does not have and targets outside their team.
 */
import { z } from "zod";

import {
    addMetric,
    addPersonToMonth,
    postTargets,
    removeTarget,
    sendToMember,
    setManualActual,
    updateTarget,
    type TargetActor,
} from "@/lib/targets/service";

const MONTH = /^\d{4}-\d{2}$/;

export const TargetBodySchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("add_person"), month: z.string().regex(MONTH), user_id: z.string().min(1).max(64) }),
    z.object({
        action: z.literal("update"),
        id: z.string().uuid(),
        ceo_target: z.number().optional(),
        stretch: z.number().optional(),
        stretch_note: z.string().max(1000).nullable().optional(),
        // Old clients: the add-on is the stretch; the E-342 number is refused by the service.
        admin_addon: z.number().optional(),
        sales_head_target: z.number().nullable().optional(),
    }),
    z.object({ action: z.enum(["post", "submit", "send_for_review"]), ids: z.array(z.string().uuid()).max(500) }),
    z.object({ action: z.enum(["approve_push", "send_to_member"]), ids: z.array(z.string().uuid()).max(500) }),
    z.object({
        action: z.literal("add_metric"),
        month: z.string().regex(MONTH),
        user_id: z.string().min(1).max(64),
        metric: z.string().max(40).optional(),
        custom: z.object({ label: z.string().max(80), unit: z.string().max(20).nullish() }).optional(),
        target: z.number().optional(),
    }),
    z.object({ action: z.literal("remove"), id: z.string().uuid() }),
    z.object({ action: z.literal("set_actual"), id: z.string().uuid(), value: z.number().nullable() }),
]);

export type TargetBody = z.infer<typeof TargetBodySchema>;

/** The targets and the person a call touches, for a caller limited to some people. */
export function targetsTouched(body: TargetBody): { ids: string[]; userId: string | null } {
    return {
        ids: "ids" in body ? body.ids : "id" in body ? [body.id] : [],
        userId: "user_id" in body ? body.user_id : null,
    };
}

export async function runTargetAction(body: TargetBody, actor: TargetActor) {
    switch (body.action) {
        case "add_person":
            return await addPersonToMonth(body.month, body.user_id, actor);
        case "update":
            await updateTarget(
                body.id,
                {
                    ceo_target: body.ceo_target,
                    stretch: body.stretch,
                    stretch_note: body.stretch_note,
                    admin_addon: body.admin_addon,
                    sales_head_target: body.sales_head_target,
                },
                actor,
            );
            return { ok: true };
        case "post":
        case "submit":
        case "send_for_review":
            return await postTargets(body.ids, actor);
        case "approve_push":
        case "send_to_member":
            return await sendToMember(body.ids, actor);
        case "add_metric":
            return await addMetric(
                { month: body.month, userId: body.user_id, metric: body.metric, custom: body.custom, target: body.target },
                actor,
            );
        case "remove":
            return await removeTarget(body.id, actor);
        case "set_actual":
            return await setManualActual(body.id, body.value, actor);
    }
}
