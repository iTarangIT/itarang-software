import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { kycVerifications, kycDocuments, leads, couponCodes, adminVerificationQueue, consentRecords, kycVerificationMetadata } from '@/lib/db/schema';
import { eq, and, desc, isNull } from 'drizzle-orm';
import { validateDocument, verifyBankAccount } from '@/lib/decentro';
import { createWorkflowId, determineCaseType, getOpenQueueEntryForLead } from '@/lib/kyc/admin-workflow';
import { notifyKycSubmitted } from '@/lib/notifications/events';
import { dealerDisplayName } from '@/lib/notifications/emit';
import { getKycAutoApprovalSettings, scopedToLead, slaStampForLead } from '@/lib/kyc/auto-approval-settings';
import { requireLeadAccess } from "@/lib/auth/requireLeadAccess";
import { isMaskedPan } from "@/lib/kyc/panMask";
import { requireLeadWriter } from "@/lib/leads/actForDealerGuard";
import { recordKycMilestone } from "@/lib/kyc/kycEventLog";

const VERIFICATION_LABELS: Record<string, string> = {
    aadhaar: 'Aadhaar Verification',
    pan: 'PAN Verification',
    bank: 'Bank Verification',
    address: 'Address Proof',
    rc: 'RC Verification',
    mobile: 'Mobile Number',
};

async function upsertVerification(leadId: string, type: string, values: Record<string, unknown>) {
    const now = new Date();
    const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
    const seq = Math.floor(Math.random() * 10000).toString().padStart(4, '0');

    // submit-verification is the dealer-side primary submit flow — always
    // scope the upsert by applicant='primary' so it cannot collide with or
    // overwrite a co-borrower row for the same lead/type.
    const existing = await db.select({ id: kycVerifications.id })
        .from(kycVerifications)
        .where(and(
            eq(kycVerifications.lead_id, leadId),
            eq(kycVerifications.verification_type, type),
            eq(kycVerifications.applicant, 'primary'),
        ))
        .limit(1);

    if (existing.length > 0) {
        await db.update(kycVerifications).set({ ...values, updated_at: now })
            .where(eq(kycVerifications.id, existing[0].id));
        return existing[0].id;
    } else {
        const id = `KYCVER-${dateStr}-${seq}`;
        await db.insert(kycVerifications).values({
            id,
            lead_id: leadId,
            verification_type: type,
            applicant: 'primary',
            submitted_at: now,
            created_at: now,
            updated_at: now,
            ...values,
        });
        return id;
    }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ leadId: string }> }) {
    // ID 118: signed in, and this lead is the caller's to touch (a dealer's own lead, or back office).
    const leadGate = await requireLeadAccess((await params).leadId);
    if (!leadGate.ok) return leadGate.response;
    // ID 183: the dealer, or iTarang acting for the dealer (permission,
    // "being worked by", dealer wins). Recorded "Done by <name> for <dealer>".
    const gate = await requireLeadWriter((await params).leadId, req, leadGate.user);
    if (!gate.ok) return gate.response;
    try {
        const { leadId } = await params;
        const { couponCode, pan_number: sentPan, account_number, ifsc, account_holder_name } = await req.json();

        const lead = await db.select().from(leads).where(eq(leads.id, leadId)).limit(1);
        if (!lead.length) {
            return NextResponse.json({ success: false, error: { message: 'Lead not found' } }, { status: 404 });
        }
        // ID 119 / 166: a role that may not see the full PAN was shown a mask;
        // verify the stored PAN then, never the mask.
        const draftPan = (lead[0].kyc_draft_data as any)?.borrowerForm?.pan_no;
        const pan_number = isMaskedPan(sentPan)
            ? (typeof draftPan === 'string' && !isMaskedPan(draftPan) ? draftPan : null)
            : sentPan;

        // Server-side precondition gate: admin must have verified the customer
        // consent AND every required document must be uploaded. (10 Dec 2026 —
        // the coupon step is gone from this page; the Other/Self Finance
        // wallet balance check below is the only payment gate.) The client mirrors this; we recheck so a forged request
        // can't bypass it. Optional docs (cheques, bank statement, RC for
        // non-vehicle leads) are never required.
        // Look at the LATEST PRIMARY consent — matching the consent/status endpoint
        // the UI reads (consent_for='primary', newest first). A lead can accumulate
        // several consent rows (re-generate / reject / re-verify cycles); without the
        // filter+ordering this picked an arbitrary stale row and falsely reported the
        // consent unverified even though the latest one is admin-verified.
        const consentRows = await db
            .select({ status: consentRecords.consent_status })
            .from(consentRecords)
            .where(and(eq(consentRecords.lead_id, leadId), eq(consentRecords.consent_for, 'primary')))
            .orderBy(desc(consentRecords.updated_at))
            .limit(1);
        const consentStatusVal = (consentRows[0]?.status || lead[0].consent_status || '').toLowerCase();
        const consentAdminVerified =
            ['admin_verified', 'manual_verified', 'verified'].includes(consentStatusVal);

        const docRows = await db
            .select({ doc_type: kycDocuments.doc_type, file_url: kycDocuments.file_url })
            .from(kycDocuments)
            .where(eq(kycDocuments.lead_id, leadId));
        const uploadedTypes = new Set(
            docRows.filter((d) => d.file_url).map((d) => d.doc_type),
        );

        // E-392 — the documents the iTarang sales head asks for: Aadhaar
        // front/back + PAN always, the rest per Settings › Customer KYC
        // documents. An asked document is met by an upload, or (never for
        // Aadhaar / PAN) a skip with a reason.
        const { getCustomerDocConfig, askedDocs, listSkips, docsSatisfied } = await import('@/lib/kyc/customer-doc-config');
        const [docConfig, docSkips] = await Promise.all([getCustomerDocConfig(), listSkips(leadId)]);
        const docsAllUploaded = docsSatisfied({
            asked: askedDocs(docConfig),
            uploaded: uploadedTypes,
            skipped: docSkips.map((s) => s.docType),
        });

        if (!consentAdminVerified || !docsAllUploaded) {
            const missing: string[] = [];
            if (!consentAdminVerified) missing.push('consent must be admin-verified before submission');
            if (!docsAllUploaded) missing.push('every asked document must be uploaded or skipped with a reason (Aadhaar and PAN cannot be skipped)');
            return NextResponse.json(
                {
                    success: false,
                    error: { message: `Cannot submit yet — ${missing.join('; ')}` },
                },
                { status: 409 },
            );
        }

        // 8 Dec 2026 — Other/Self Finance: the wallet must cover the document
        // verification (processing) charge before the file is submitted.
        {
            const { kycSubmitWalletGate } = await import('@/lib/other-finance/kyc-submit-gate');
            const walletGate = await kycSubmitWalletGate({ id: lead[0].id, dealer_id: lead[0].dealer_id, payment_method: lead[0].payment_method ?? null });
            if (walletGate.applies && !walletGate.ok) {
                return NextResponse.json(
                    { success: false, error: { message: walletGate.message, code: 'wallet_short' }, walletGate },
                    { status: 402 },
                );
            }
            // E-408 — freeze the dealer's charge mode on the file; in full-file
            // mode take the one-time fee now (idempotent, never refunded).
            if (walletGate.applies) {
                const { freezeModeAndChargeAtSubmit, FullFileChargeError } = await import('@/lib/other-finance/verification-charge');
                try {
                    await freezeModeAndChargeAtSubmit(leadId, gate.actor.userId ?? null);
                } catch (err) {
                    if (err instanceof FullFileChargeError) {
                        return NextResponse.json(
                            { success: false, error: { message: err.message, code: 'wallet_short' }, walletGate },
                            { status: 402 },
                        );
                    }
                    throw err;
                }
            }
        }

        const now = new Date();

        // Resolve the coupon attached to this lead (either passed in the body or already reserved on the lead)
        const activeCouponCode = (couponCode || lead[0].coupon_code || '').toString().toUpperCase().trim();

        // Mark coupon as used in the coupons table (skip for the hardcoded free coupon)
        if (activeCouponCode && activeCouponCode !== 'ITARANG-FREE') {
            await db.update(couponCodes)
                .set({ status: 'used', used_by_lead_id: leadId, used_at: now })
                .where(and(eq(couponCodes.code, activeCouponCode), eq(couponCodes.status, 'reserved')));
        }

        // Persist coupon_status = 'used' on the lead so the UI stays on the
        // "submitted" view across reloads. Set with or without a coupon — it is
        // the lead's "submitted for verification" marker (admin queue, cancel-
        // verification and push guards all read it).
        await db.update(leads)
            .set({ coupon_status: 'used', updated_at: now })
            .where(eq(leads.id, leadId));

        // Mirror coupon/submission state into kyc_verification_metadata. The
        // admin queue and case-review pages read coupon_status from this table
        // (not from leads) to decide whether to surface documents and
        // verification cards. Without this upsert the admin sees "Awaiting
        // Dealer Submission" even though the dealer has clicked Submit.
        {
            const docCount = docRows.filter((d) => d.file_url).length;
            const caseType = determineCaseType({
                paymentMethod: lead[0].payment_method ?? null,
                documentsCount: docCount,
            });
            const metadataPayload = {
                submission_timestamp: now,
                case_type: caseType,
                coupon_code: activeCouponCode || null,
                coupon_status: 'used',
                documents_count: docCount,
                consent_verified: true,
                dealer_edits_locked: true,
                updated_at: now,
            };
            const existingMetadata = await db
                .select({ lead_id: kycVerificationMetadata.lead_id })
                .from(kycVerificationMetadata)
                .where(eq(kycVerificationMetadata.lead_id, leadId))
                .limit(1);
            if (existingMetadata.length > 0) {
                await db.update(kycVerificationMetadata)
                    .set(metadataPayload)
                    .where(eq(kycVerificationMetadata.lead_id, leadId));
            } else {
                await db.insert(kycVerificationMetadata).values({
                    lead_id: leadId,
                    ...metadataPayload,
                    created_at: now,
                });
            }
        }

        const vehicleSlugs = ['2w', '3w', '4w', 'commercial'];
        const assetModel = (lead[0].asset_model || '').toLowerCase();
        const isVehicle = vehicleSlugs.some(s => assetModel.startsWith(s));

        // Other/Self Finance: runAutoVerification (below) runs every check and writes
        // the rows; a placeholder here would undo a result on a second Submit.
        const { isOtherFinance } = await import('@/lib/leads/payment-method');
        const isOf = isOtherFinance(lead[0].payment_method);

        // ── 1. PAN Verification (auto if pan_number provided) ──────────────
        if (isOf) {
            // see above
        } else if (pan_number) {
            try {
                const panRes = await validateDocument({
                    document_type: 'PAN',
                    id_number: pan_number.toUpperCase().trim(),
                });
                const panOk = (panRes.responseStatus || panRes.status || '').toUpperCase() === 'SUCCESS'
                    || panRes.message?.toLowerCase().includes('retrieved successfully');
                await upsertVerification(leadId, 'pan', {
                    status: panOk ? 'success' : 'failed',
                    api_provider: 'decentro',
                    api_request: { pan_number },
                    api_response: panRes,
                    failed_reason: panOk ? null : (panRes.message || 'PAN verification failed'),
                    completed_at: now,
                });
            } catch {
                await upsertVerification(leadId, 'pan', {
                    status: 'failed',
                    api_provider: 'decentro',
                    failed_reason: 'API call failed',
                });
            }
        } else {
            // The PAN comes on the customer's DigiLocker link, with the Aadhaar.
            // A second Submit must not undo what DigiLocker already gave.
            const [had] = await db.select({ status: kycVerifications.status, provider: kycVerifications.api_provider })
                .from(kycVerifications)
                .where(and(eq(kycVerifications.lead_id, leadId), eq(kycVerifications.verification_type, 'pan'), eq(kycVerifications.applicant, 'primary')))
                .limit(1);
            const keep = had?.status === 'in_progress' || (had?.provider === 'decentro_digilocker' && had.status !== 'initiating');
            if (!keep) {
                await upsertVerification(leadId, 'pan', {
                    status: 'initiating',
                    api_provider: 'decentro',
                });
            }
        }

        // ── 2. Bank Account Verification (auto if account details provided) ─
        if (isOf) {
            // see above
        } else if (account_number && ifsc) {
            try {
                const bankRes = await verifyBankAccount({
                    account_number,
                    ifsc: ifsc.toUpperCase().trim(),
                    name: account_holder_name,
                    perform_name_match: !!account_holder_name,
                });
                const bankOk = (bankRes.responseStatus || bankRes.status || '').toUpperCase() === 'SUCCESS'
                    || bankRes.message?.toLowerCase().includes('successfully');
                await upsertVerification(leadId, 'bank', {
                    status: bankOk ? 'success' : 'failed',
                    api_provider: 'decentro',
                    api_request: { account_number, ifsc },
                    api_response: bankRes,
                    failed_reason: bankOk ? null : (bankRes.message || 'Bank verification failed'),
                    completed_at: now,
                });
            } catch {
                await upsertVerification(leadId, 'bank', {
                    status: 'failed',
                    api_provider: 'decentro',
                    failed_reason: 'API call failed',
                });
            }
        } else {
            await upsertVerification(leadId, 'bank', {
                status: 'initiating',
                api_provider: 'decentro',
            });
        }

        // ── 3. Aadhaar — mark for OTP flow (dealer does this separately) ───
        if (!isOf) await upsertVerification(leadId, 'aadhaar', {
            status: 'initiating',
            api_provider: 'decentro',
        });

        // ── 4. Other checks (address, rc) — mark initiating ────────────────
        const otherTypes = isOf ? [] : ['address', ...(isVehicle ? ['rc'] : [])];
        for (const type of otherTypes) {
            await upsertVerification(leadId, type, {
                status: 'initiating',
                api_provider: type === 'rc' ? 'surepass' : 'decentro',
            });
        }

        // Update lead KYC status
        await db.update(leads)
            .set({ kyc_status: 'in_progress', updated_at: now })
            .where(eq(leads.id, leadId));

        // Add the lead to the admin verification queue so it surfaces on the
        // admin KYC review page. Idempotent — re-submitting reuses the open
        // entry instead of inserting duplicates.
        const existingQueueEntry = await getOpenQueueEntryForLead(leadId);
        if (!existingQueueEntry) {
            // E-246 — start the auto-approval SLA clock. Resolved here, at
            // submit, rather than read by the sweep at expiry, so the deadline a
            // case was admitted under cannot be changed retroactively by editing
            // the setting. Null while the feature is off, and the sweep skips
            // null, so turning it on never reaches back to older cases.
            // 8 Dec 2026: and null when this file's finance kind (iTarang /
            // Other-Self Finance) is not ticked under "Applies to".
            const autoApproval = scopedToLead(await getKycAutoApprovalSettings(), lead[0].payment_method);

            await db.insert(adminVerificationQueue).values({
                id: createWorkflowId('ADMQ', now),
                queue_type: 'kyc_verification',
                lead_id: leadId,
                priority: 'normal',
                assigned_to: null,
                submitted_by: null,
                status: 'pending_itarang_verification',
                submitted_at: now,
                // E-248 — case deadline, per-card snapshot and the sweep's
                // pointer, all resolved together so they cannot disagree.
                ...(await slaStampForLead(leadId, now, autoApproval)),
                created_at: now,
                updated_at: now,
            });

            // Fresh arrival in the verification queue. Goes to the KYC review
            // team AND to any NBFC already routed to this lead — they review the
            // same file and previously learned nothing when it arrived.
            // Best-effort: emit() never throws, so the dealer's submission is
            // never at risk.
            await notifyKycSubmitted({
                leadId,
                customerName: lead[0].owner_name?.trim() || null,
                dealerName: await dealerDisplayName(lead[0].dealer_id),
            });
        } else if (!existingQueueEntry.sla_due_at) {
            // E-246 gap: the queue row usually already exists by now. Consent
            // finalisation creates one through `ensureAdminKycQueueEntry()` so
            // the case is visible to admins before the dealer submits, and that
            // helper cannot stamp a deadline — at consent time there are no
            // documents yet, and a clock started there could expire before the
            // dealer has finished. The insert above therefore almost never runs
            // and, until this branch, real cases reached the queue with
            // `sla_due_at` NULL: the sweep skips NULL, so the card half of the
            // automation silently never armed for anybody.
            //
            // THIS is the moment the SLA is meant to start — the dealer has
            // submitted. Stamped only when still NULL, so a resubmission cannot
            // push an already-running deadline out, and `slaDueAtFrom` still
            // returns null while the feature is off, which keeps "enabling it
            // never reaches back to older cases" true.
            const autoApproval = scopedToLead(await getKycAutoApprovalSettings(), lead[0].payment_method);
            const stamp = await slaStampForLead(leadId, now, autoApproval);
            if (stamp.sla_due_at) {
                await db
                    .update(adminVerificationQueue)
                    .set({ ...stamp, updated_at: now })
                    .where(
                        and(
                            eq(adminVerificationQueue.id, existingQueueEntry.id),
                            isNull(adminVerificationQueue.sla_due_at),
                        ),
                    );
            }
        }

        // Return current verification state
        const allVers = await db.select().from(kycVerifications).where(eq(kycVerifications.lead_id, leadId));
        const verifications = allVers.map(v => ({
            type: v.verification_type,
            label: VERIFICATION_LABELS[v.verification_type] || v.verification_type,
            status: v.status,
            last_update: v.updated_at?.toISOString() || null,
            failed_reason: v.failed_reason,
        }));

        await recordKycMilestone(gate.actor, 'submitted the KYC for verification');
        // E-408 — Other/Self Finance: verification starts on its own (DigiLocker
        // link to the customer, PAN / Bank / RC, credit report). Background —
        // the dealer sees the link card fill in on the next screen.
        let otherFinanceAuto = false;
        {
            if (isOf) {
                otherFinanceAuto = true;
                let callbackBase: string | null = null;
                try {
                    const { publicOrigin } = await import('@/lib/public-origin');
                    callbackBase = publicOrigin({ req });
                } catch { callbackBase = null; }
                const { runAutoVerification } = await import('@/lib/other-finance/auto-verify');
                void runAutoVerification(leadId, { callbackBase }).catch((err) =>
                    console.error(`[other-finance] auto verification for ${leadId} failed:`, err),
                );
            }
        }
        // 23 Nov: dealer-check people are alerted (email + WhatsApp) on Submit only.
        {
            const { noticeDealerCheckSubmitted } = await import('@/lib/leads/dealer-check-notify');
            await noticeDealerCheckSubmitted(leadId);
        }
        return NextResponse.json({
            success: true,
            verificationsInitiated: allVers.length,
            estimatedTime: '1-3 minutes for pending checks',
            verifications,
            otherFinanceAuto,
        });
    } catch (error) {
        console.error('Submit verification error:', error);
        return NextResponse.json({ success: false, error: { message: 'Server error' } }, { status: 500 });
    }
}
