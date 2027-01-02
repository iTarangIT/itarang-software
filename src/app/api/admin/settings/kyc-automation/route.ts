/**
 * GET / PUT the KYC auto-approval settings (E-246).
 *
 * Kept out of the `/api/admin/settings` bundle for the same reason
 * `/api/admin/notification-access` is: the bundle is the BRD §0.11/§0.12
 * assignment / holiday / territory triple, and folding an unrelated singleton
 * into it would make every consumer of the bundle re-fetch on a change here.
 */

import { requireRole } from "@/lib/auth-utils";
import { successResponse, withErrorHandler } from "@/lib/api-utils";
import { kycAutoApprovalPatchSchema } from "@/lib/kyc/auto-approval-schema";
import {
    getKycAutoApprovalSettings,
    setKycAutoApprovalSettings,
    scopeIsEmpty,
} from "@/lib/kyc/auto-approval-settings";

export const dynamic = "force-dynamic";

const EDITOR_ROLES = ["admin", "sales_head"];

export const GET = withErrorHandler(async () => {
    await requireRole(EDITOR_ROLES);
    const settings = await getKycAutoApprovalSettings();
    return successResponse({ settings });
});

export const PUT = withErrorHandler(async (req: Request) => {
    await requireRole(EDITOR_ROLES);
    const patch = kycAutoApprovalPatchSchema.parse(await req.json());
    const settings = await setKycAutoApprovalSettings(patch);
    if (settings.enabled && scopeIsEmpty(settings.appliesTo)) {
        // Saved as sent (the admin may be mid-edit), but say so: with nothing
        // ticked the switch is on and no file will ever be admitted.
        return successResponse({
            settings,
            warning: "Auto-approval is on but applies to neither iTarang Finance nor Other/Self Finance — tick at least one.",
        });
    }
    return successResponse({ settings });
});
