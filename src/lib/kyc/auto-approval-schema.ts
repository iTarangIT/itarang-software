/** What the KYC auto-approval forms may send: iTarang's and Trontek's. */
import { z } from "zod";

import { MAX_SLA_MINUTES, MIN_SLA_MINUTES } from "@/lib/kyc/auto-approval-settings";

// Every field optional so the form can PATCH a single toggle; the store merges
// over the current value. slaMinutes is bounded here as well as clamped in the
// store — a 400 tells the admin their input was rejected, where a silent clamp
// would leave the form showing a number the server did not keep.
// Per-card window (E-248). `null` is meaningful and must survive validation —
// it is how the form clears one card back to the global window; the store drops
// it rather than storing a null. Bounds match the global window exactly, so a
// card cannot be given a window the case itself could not have.
const CardMinutes = z
    .number()
    .int()
    .min(MIN_SLA_MINUTES)
    .max(MAX_SLA_MINUTES)
    .nullable()
    .optional();

const CardWindows = z
    .object({
        aadhaar: CardMinutes,
        pan: CardMinutes,
        bank: CardMinutes,
        cibil: CardMinutes,
        rc: CardMinutes,
    })
    .optional();

export const kycAutoApprovalPatchSchema = z.object({
    enabled: z.boolean().optional(),
    // 8 Dec 2026 — iTarang Finance / Other-Self Finance / both.
    appliesTo: z
        .object({
            itarangFinance: z.boolean().optional(),
            otherFinance: z.boolean().optional(),
        })
        .optional(),
    slaMinutes: z.number().int().min(MIN_SLA_MINUTES).max(MAX_SLA_MINUTES).optional(),
    cardSlaMinutes: CardWindows,
    autoVerifyConsent: z.boolean().optional(),
    autoApproveCards: z.boolean().optional(),
    autoVerifyRequiredDocs: z.boolean().optional(),
    autoFinalApprove: z.boolean().optional(),
    // 2 Jan 2027 — the co-borrower's own automation. slaMinutes null = follow
    // the customer's windows.
    coBorrower: z
        .object({
            enabled: z.boolean().optional(),
            slaMinutes: CardMinutes,
            cardSlaMinutes: CardWindows,
            autoVerifyConsent: z.boolean().optional(),
            autoApproveCards: z.boolean().optional(),
            autoVerifyDocs: z.boolean().optional(),
        })
        .optional(),
});
