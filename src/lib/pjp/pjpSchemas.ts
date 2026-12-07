/**
 * PJP request shapes — shared by the /api/pjp routes and the WhatsApp
 * Assistant tools, so both channels accept exactly the same input.
 */
import { z } from "zod";
import { ACHIEVED, DROP_REASONS, ISO_DATE_RE, OFF_REASONS, PJP_PURPOSES } from "./pjpRules";

export const isoDate = z.string().regex(ISO_DATE_RE, "Date must be YYYY-MM-DD");
export const purposeSchema = z.enum(PJP_PURPOSES);
export const dropReasonSchema = z.enum(DROP_REASONS);
export const offReasonSchema = z.enum(OFF_REASONS);

const dealerRef = {
    account_id: z.string().min(1).max(255).nullish(),
    dealer_lead_id: z.string().min(1).max(255).nullish(),
    /** An unowned lead in the ASM's territory: claim it, then plan it. */
    claim_lead_id: z.string().min(1).max(255).nullish(),
    dealer_name: z.string().trim().max(200).nullish(),
};

export const addStopSchema = z
    .object({
        planned_date: isoDate,
        ...dealerRef,
        purpose: purposeSchema,
        remark: z.string().trim().max(500).nullish(),
        force: z.boolean().optional(),
    })
    .refine((v) => v.account_id || v.dealer_lead_id || v.claim_lead_id, { message: "Pick a dealer (account, lead or unowned lead)." });
export type AddStopBody = z.infer<typeof addStopSchema>;

export const saveWeekSchema = z.object({
    week_start: isoDate,
    stops: z
        .array(
            z
                .object({
                    planned_date: isoDate,
                    ...dealerRef,
                    purpose: purposeSchema,
                    remark: z.string().trim().max(500).nullish(),
                })
                .refine((v) => v.account_id || v.dealer_lead_id || v.claim_lead_id, { message: "Each stop needs a dealer." }),
        )
        .max(60),
    days_off: z.array(z.object({ date: isoDate, reason: offReasonSchema })).max(6).optional(),
});
export type SaveWeekBody = z.infer<typeof saveWeekSchema>;

export const patchStopSchema = z.discriminatedUnion("op", [
    z.object({ op: z.literal("drop"), reason: dropReasonSchema, remark: z.string().trim().max(500).nullish() }),
    z.object({ op: z.literal("move"), to_date: isoDate }),
    z.object({ op: z.literal("purpose"), purpose: purposeSchema, remark: z.string().trim().max(500).nullish() }),
    z.object({ op: z.literal("remark"), remark: z.string().trim().max(500) }),
    z.object({ op: z.literal("outcome"), answers: z.record(z.string(), z.unknown()), next_visit_date: isoDate.nullish() }),
    // E-403 — the typed (web) visit report; the AI extraction runs on the server.
    z.object({ op: z.literal("visit_report"), text: z.string().trim().min(3).max(2000), achieved: z.enum(ACHIEVED).nullish() }),
]);
export type PatchStopBody = z.infer<typeof patchStopSchema>;

export const dayOffSchema = z.object({ date: isoDate, reason: offReasonSchema.nullable() });
export type DayOffBody = z.infer<typeof dayOffSchema>;

// E-403 — review loop.
export const submitWeekSchema = z.object({ week_start: isoDate });
export const reviewPlanSchema = z.object({
    action: z.enum(["approved", "changes_requested"]),
    note: z.string().trim().max(1000).nullish(),
});
export type ReviewPlanBody = z.infer<typeof reviewPlanSchema>;
