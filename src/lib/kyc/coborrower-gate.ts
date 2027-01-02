/**
 * Holds a KYC approval until the co-borrower the policy asks for is in, and
 * sends the request by itself when nobody has asked yet. Runs inside
 * `applyKycFinalDecision`, so the admin's Approve button and the auto-approval
 * sweep behave the same. Not for Other/Self Finance, where a co-borrower is the
 * dealer's choice.
 */
import { and, eq, inArray, isNotNull } from "drizzle-orm";

import { db } from "@/lib/db";
import {
    adminVerificationQueue,
    coBorrowerDocuments,
    coBorrowerRequests,
    coBorrowers,
} from "@/lib/db/schema";
import { ADMIN_KYC_OPEN_STATUSES } from "@/lib/kyc/admin-workflow";
import { evaluateAutoCoBorrower } from "@/lib/kyc/coborrower-auto-rules";
import { decideCoBorrowerGate } from "@/lib/kyc/coborrower-gate-rules";
import { requestCoBorrowerForLead } from "@/lib/kyc/coborrower-request";
import { recordKycEvent } from "@/lib/kyc/kycEventLog";
import { notifyStep3DealerActionRequired } from "@/lib/notifications";

export type CoBorrowerHold = { message: string; requested: boolean };

/** Null = nothing holds the approval back. */
export async function holdForPolicyCoBorrower(
    leadId: string,
    actor: { id: string | null; source: "admin" | "system" },
): Promise<CoBorrowerHold | null> {
    const verdict = await evaluateAutoCoBorrower(leadId);
    if (!verdict.required || !verdict.reason) return null;

    const [[row], docs, open] = await Promise.all([
        db.select().from(coBorrowers).where(eq(coBorrowers.lead_id, leadId)).limit(1),
        db
            .select({ id: coBorrowerDocuments.id })
            .from(coBorrowerDocuments)
            .where(and(eq(coBorrowerDocuments.lead_id, leadId), isNotNull(coBorrowerDocuments.document_url))),
        db
            .select({ id: coBorrowerRequests.id })
            .from(coBorrowerRequests)
            .where(and(eq(coBorrowerRequests.lead_id, leadId), eq(coBorrowerRequests.status, "open")))
            .limit(1),
    ]);

    const gate = decideCoBorrowerGate(
        true,
        row
            ? {
                  submitted: Boolean(row.verification_submitted_at),
                  hasDetails: Boolean(row.full_name?.trim() && row.phone?.trim()),
                  documentCount: docs.length,
                  requestOpen: open.length > 0,
              }
            : null,
    );
    if (gate.action === "pass") return null;
    if (gate.action === "wait") return { message: gate.message, requested: false };

    const request = await requestCoBorrowerForLead(leadId, {
        reason: verdict.reason,
        adminUserId: actor.id,
    });
    if (!request) return { message: "Lead not found", requested: false };

    // It is the dealer's turn now; the co-borrower's submission puts the file
    // back in the review queue.
    await db
        .update(adminVerificationQueue)
        .set({ status: "requested_correction", updated_at: new Date() })
        .where(
            and(
                eq(adminVerificationQueue.lead_id, leadId),
                inArray(adminVerificationQueue.status, ADMIN_KYC_OPEN_STATUSES as unknown as string[]),
            ),
        );

    await recordKycEvent({
        leadId,
        action: `Co-borrower requested: ${verdict.reason}`,
        actor: { id: actor.id, name: null, role: actor.source === "system" ? "system" : null },
    });
    notifyStep3DealerActionRequired({
        leadId,
        leadStatus: request.lead_status,
        notes: `${verdict.reason} Fill in the co-borrower's details, upload the documents and submit. The file is approved after that.`,
    }).catch(() => {});

    return {
        message: `${verdict.reason} The request has been sent to the dealer. The file can be approved once the co-borrower's details and documents are submitted`,
        requested: true,
    };
}
