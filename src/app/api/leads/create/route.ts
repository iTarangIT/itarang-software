import { NextResponse } from 'next/server';
import { safeEqual } from "@/lib/cron-auth";
import crypto from 'crypto';
import { db } from '@/lib/db';
import { leads, personalDetails, auditLogs, accounts, leadProducts, users } from '@/lib/db/schema';
import { successResponse, errorResponse, withErrorHandler, generateId } from '@/lib/api-utils';
import { requireRole } from '@/lib/auth-utils';
import { recordLeadCapture } from '@/lib/leads/lead-registry';
import { capabilitiesFor } from '@/lib/dealer/dealer-capabilities';
import { notifyLeadCreated } from '@/lib/notifications/events';
import { dealerDisplayName } from '@/lib/notifications/emit';
import { findActiveDealerById, findActiveDealerByMobile, houseDealerCode, type PushTargetDealer } from '@/lib/leads/dealerByMobile';
import {
    canUsePushToDealer,
    checkPush,
    isHouseLogin,
    ITARANG_TEAM_PUSH_REASON,
    NO_ACTIVE_DEALER_MESSAGE,
} from '@/lib/leads/pushToDealer';
import {
    dealerDisplayNames,
    detachAuditChanges,
    detachFromOldDealer,
    LEAD_PUSHED_TO_DEALER,
    logPushCouponRelease,
    pushedBeforeLeadIds,
    signedConsentLeadIds,
    type DetachResult,
} from '@/lib/leads/pushGuards';
import { dealerMayActOnLead, resolveDealerCode } from '@/lib/auth/requireLeadAccess';
import { dealerOwnsLead } from '@/lib/auth/leadAccessRules';
import { gateLeadActor, recordActorStep, stampDealerAction, type LeadActor } from '@/lib/leads/actForDealerGuard';
import { z } from 'zod';
import { eq, and, sql, desc } from 'drizzle-orm';
import {
    dealerOnboardingApplications,
    dealers,
} from '@/lib/db/schema';

// Generates a human-readable, sequential lead reference (e.g. "#IT-2026-0000123").
// Restored after a refactor dropped the definition while leaving the call site intact.
async function generateLeadReference() {
    const year = new Date().getFullYear();
    const prefix = `#IT-${year}`;
    const [lastRecord] = await db.select({ reference_id: leads.reference_id })
        .from(leads)
        .where(sql`${leads.reference_id} LIKE ${prefix + '-%'}`)
        .orderBy(desc(leads.reference_id))
        .limit(1);

    let sequenceNum = 1;
    if (lastRecord?.reference_id) {
        const lastSeq = lastRecord.reference_id.split('-').pop();
        if (lastSeq) sequenceNum = parseInt(lastSeq) + 1;
    }
    return `${prefix}-${sequenceNum.toString().padStart(7, '0')}`;
}

// [E-105] Lead-creation dealer-status gate (Sync Audit G-10).
// Returns a structured 403 response with a stable string error code so the
// dealer-portal UI can localise messages without parsing message text.
function gateError(
    code: 'DEALER_NOT_ACTIVE' | 'FINANCE_NOT_ENABLED' | 'DEALER_TYPE_NOT_PERMITTED',
    message: string,
    extra: Record<string, unknown> = {}
) {
    return NextResponse.json(
        { success: false, error: code, message, ...extra },
        { status: 403 }
    );
}

/**
 * [E-105] Validate that the calling dealer is permitted to create a lead.
 *
 * Two pre-insert guards (BRD §F.1):
 *  1. dealer.onboarding_status === 'active' (always)
 *  2. dealer.finance_enabled === true        (finance-path only)
 *
 * NBFC routing is intentionally NOT checked here. A lead doesn't need an
 * NBFC to be captured / KYC'd — under the auto-enroll routing model, NBFC
 * candidates are computed at Section G from `nbfc_loan_products` geography
 * declarations minus any admin exclusions; there is no per-dealer enabling
 * gate to pre-check.
 *
 * paymentMethod is treated as finance-path when it is anything other than the
 * cash-equivalent values ('cash' / legacy 'upfront'). When paymentMethod is
 * undefined (e.g. initializeDraft mode where payment hasn't been chosen yet)
 * only the onboarding_status guard runs — the finance-enabled guard applies
 * at commit.
 *
 * Returns null on pass, or a NextResponse with the structured 403 body on
 * fail.
 */
async function checkDealerStatusGate(
    dealerCode: string,
    paymentMethod: string | null | undefined
): Promise<NextResponse | null> {
    const [dealer] = await db
        .select({
            id: dealers.id,
            onboarding_status: dealers.onboarding_status,
            finance_enabled: dealers.finance_enabled,
            dealer_type: dealers.dealer_type,
        })
        .from(dealers)
        .where(eq(dealers.dealer_id, dealerCode))
        .limit(1);

    if (!dealer) {
        // No canonical dealers row yet — the account is in some pre-activation
        // state (still in dealer_onboarding_applications). Treat as not active.
        return gateError(
            'DEALER_NOT_ACTIVE',
            'Your dealer account is not yet active. Current status: not_onboarded.',
            { currentStatus: 'not_onboarded' }
        );
    }

    if (dealer.onboarding_status !== 'active') {
        return gateError(
            'DEALER_NOT_ACTIVE',
            `Your dealer account is not yet active. Current status: ${dealer.onboarding_status}.`,
            { currentStatus: dealer.onboarding_status }
        );
    }

    // E-202 — a SCRAP dealer trades only in old batteries. Lead capture is the
    // front of the new-battery sales funnel, so it is not a module they have;
    // their portal shows no "Lead Management" at all. Enforced here as well as
    // in the UI so the menu being hidden is a presentation detail, not the only
    // thing standing between a scrap login and a lead it should never own.
    if (!capabilitiesFor(dealer.dealer_type).newBattery) {
        return gateError(
            'DEALER_TYPE_NOT_PERMITTED',
            'Lead creation is not available for scrap dealers. Your account is set up for battery buyback.',
            { dealerType: dealer.dealer_type }
        );
    }

    // Finance-path detection. The form / Zod schema accepts both BRD-cased
    // values ('Cash', 'Other finance', 'Dealer finance') and the lower-cased
    // legacy values ('cash', 'upfront', 'other_finance', 'dealer_finance'),
    // so we normalise here.
    if (!paymentMethod) return null; // payment not yet chosen → skip finance guards
    const pm = String(paymentMethod).toLowerCase().trim();
    const isCashLike = pm === 'cash' || pm === 'upfront';
    if (isCashLike) return null;

    if (dealer.finance_enabled === false) {
        return gateError(
            'FINANCE_NOT_ENABLED',
            'Finance-path leads require Finance Enablement to be active. Please contact iTarang to activate.'
        );
    }

    return null;
}

const step1Schema = z.object({
    full_name: z.string().optional().nullable(),
    phone: z.string().optional().nullable(),
    // Customer email → leads.owner_email. Optional at capture; only the format
    // is checked in the commit block. It is still the Digio loan-agreement
    // e-sign signer id (§11.3), which is enforced at the e-sign step instead.
    email: z.string().optional().nullable(),
    father_or_husband_name: z.string().optional().nullable(),
    dob: z.string().optional().nullable(),
    current_address: z.string().optional().nullable(),
    permanent_address: z.string().optional().nullable(),
    is_current_same: z.boolean().optional(),
    // Structured location — feeds the BRE's Section G geo match.
    // Strings are sourced client-side from `country-state-city` so they
    // align with nbfc_loan_products.active_locations declarations.
    state: z.string().max(100).optional().nullable(),
    city: z.string().max(100).optional().nullable(),
    primary_product_id: z.string().optional().nullable(),
    product_category_id: z.string().optional().nullable(),
    product_type_id: z.string().optional().nullable(),
    interest_level: z.enum(['hot', 'warm', 'cold']).optional().nullable(),
    vehicle_rc: z.string().optional().nullable(),
    vehicle_ownership: z.string().optional().nullable(),
    vehicle_owner_name: z.string().optional().nullable(),
    vehicle_owner_phone: z.string().optional().nullable(),
    interested_in: z.array(z.string()).optional(),
    payment_method: z.enum(['upfront', 'finance', 'cash', 'other_finance', 'dealer_finance']).optional().nullable(),
    // E-130 / Addendum §3.2, §3.3 — captured at Step 1 for finance leads;
    // strict 'required for finance' check runs in the commitStep block below.
    // The Step-1 form initializes this to '' (unanswered). An empty string is not
    // a valid enum member, so a partial Save Draft would fail Zod — coerce '' → null.
    resident_status: z.preprocess(
        (v) => (v === '' ? null : v),
        z.enum(['owned', 'rented']).optional().nullable(),
    ),
    has_health_insurance: z.boolean().optional().nullable(),
    has_life_insurance: z.boolean().optional().nullable(),
    initializeDraft: z.boolean().optional(),
    saveDraft: z.boolean().optional(),
    fresh: z.boolean().optional(),
    commitStep: z.boolean().optional(),
    leadId: z.string().optional().nullable(),
    lead_score: z.number().optional().nullable(),
    additional_products: z.array(
        z.object({
            product_id: z.string(),
            category_id: z.string().optional().nullable(),
            category_slug: z.string().optional().nullable(),
            asset_type: z.string().optional().nullable(),
        }).passthrough(),
    ).optional(),
    asset_model: z.string().optional().nullable(),
    asset_model_label: z.string().optional().nullable(),
    asset_type: z.string().optional().nullable(),
    is_vehicle_category: z.boolean().optional(),
    // Tracker ID 33 — iTarang-team submissions only: the mobile of the
    // onboarded dealer this customer file belongs to. Blank = keep it with
    // the house dealer (iTarang House).
    push_to_dealer_mobile: z.string().max(20).optional().nullable(),
    // 14 Oct: or the dealer code picked from the name/mobile search. Wins
    // over push_to_dealer_mobile when both are sent.
    push_to_dealer_id: z.string().max(80).optional().nullable(),
    // 14 Oct: the lead's updated_at when the editor loaded it (Step-1 GET).
    expected_updated_at: z.string().max(40).optional().nullable(),
}).passthrough();

// Compute the next reference sequence by taking the NUMERIC max of the trailing
// segment — not a lexical sort. Lexical `ORDER BY reference_id DESC` is unsafe:
// any historical row whose suffix isn't exactly 7 zero-padded digits can make
// the "last" row differ from the numerically-highest, resetting the counter to
// a value that already exists (→ duplicate key on leads_reference_id_key).
async function nextReferenceSequence(prefix: string): Promise<number> {
    const [row] = await db
        .select({
            maxSeq: sql<number | null>`MAX(CAST(NULLIF(REGEXP_REPLACE(SPLIT_PART(${leads.reference_id}, '-', 3), '[^0-9]', '', 'g'), '') AS INTEGER))`,
        })
        .from(leads)
        .where(sql`${leads.reference_id} LIKE ${prefix + '-%'}`);
    return (row?.maxSeq ?? 0) + 1;
}

function formatReference(prefix: string, sequenceNum: number) {
    return `${prefix}-${sequenceNum.toString().padStart(7, '0')}`;
}

const normalizePhone = (phone?: string | null) => {
    if (!phone) return null;
    let clean = phone.replace(/[^0-9]/g, '');
    if (clean.length === 12 && clean.startsWith('91')) clean = clean.substring(2);
    if (clean.length === 10) return `+91${clean}`;
    return phone.startsWith('+') ? phone : `+91${clean}`;
};

// lead_products.product_id is a uuid column — a non-uuid value would abort the
// whole Step-1 commit transaction with a Postgres 22P02. Extra-product rows
// without a real product UUID are dropped, same as half-filled rows.
const UUID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// [E-105] Test-only auth bypass — mirrors src/app/api/admin/nbfc/route.ts
// pattern (triple-guarded). Lets API tests stand up dealers + assignments and
// exercise the dealer-status gate without spinning up a full Supabase session.
function isTestBypassAllowed() {
    return (
        process.env.NODE_ENV !== 'production' &&
        (process.env.NBFC_TEST_BYPASS === '1' ||
            process.env.PLAYWRIGHT_TEST === '1' ||
            process.env.NEXT_PUBLIC_NBFC_TEST_MODE === '1')
    );
}

function tryTestBypass(req: Request): { id: string; name: string; email: string; role: string; dealer_id: string | null } | null {
    if (!isTestBypassAllowed()) return null;
    const secretHeader = req.headers.get('x-test-admin-secret');
    const dealerCode = req.headers.get('x-test-dealer-code');
    const userId = req.headers.get('x-test-user-id');
    // ID 130: no default secret (an unset env used to accept "test-bypass"),
    // and a timing-safe compare.
    const expected = process.env.NBFC_TEST_BYPASS_SECRET;
    if (!expected || !secretHeader || !safeEqual(secretHeader, expected)) return null;
    if (!dealerCode || !userId) return null;
    return {
        id: userId,
        name: 'Test Dealer',
        email: `${userId}@test.local`,
        role: 'dealer',
        dealer_id: dealerCode,
    };
}

/**
 * 14 Oct: may this user save Step 1 of lead `leadId`? The person who created
 * it, the dealer that has the file now, or the iTarang house on a file it
 * pushed out (dealerMayActOnLead). Returns the refusal, or null to go on.
 * "Not found" and "not yours" answer alike.
 */
async function step1AccessDenied(
    user: { id: string; role: string; dealer_id: string | null },
    leadId: string,
    /** 14 Oct: the version the editor loaded; a newer save by someone else refuses. */
    expectedUpdatedAt?: string | null,
): Promise<Response | null> {
    const [row] = await db
        .select({ dealerId: leads.dealer_id, uploaderId: leads.uploader_id, updatedAt: leads.updated_at })
        .from(leads)
        .where(eq(leads.id, leadId))
        .limit(1);
    if (!row) return errorResponse('Lead not found', 404);
    const mine = row.uploaderId === user.id || (await dealerMayActOnLead(user, row.dealerId, leadId));
    if (!mine) return errorResponse('Lead not found', 404);
    // ID 183 (16 Oct): the dealer's action wins a clash. The file's own dealer
    // is never refused as "stale" — their save goes through, stamps their
    // action and clears any iTarang "being worked by" note. Anyone else (the
    // house on a file it pushed out) is held to the stale check and the note.
    if (dealerOwnsLead(row.dealerId, await resolveDealerCode(user))) {
        await stampDealerAction(leadId, user.id);
        return null;
    }
    // 16 Oct (ID 183): the creator too — the house login that created a file
    // and pushed it to a dealer only sees it now (the gate refuses).
    if (row.dealerId) {
        const gate = await gateLeadActor(user, { id: leadId, dealer_id: row.dealerId }, { write: true });
        if (!gate.ok) return errorResponse(gate.message, gate.status);
    }
    // Refuse a save made on a stale copy instead of silently overwriting the
    // dealer's changes.
    const expected = expectedUpdatedAt ? Date.parse(expectedUpdatedAt) : NaN;
    const current = row.updatedAt ? new Date(row.updatedAt).getTime() : NaN;
    if (Number.isFinite(expected) && Number.isFinite(current) && current - expected > 1000) {
        const [last] = await db
            .select({ by: users.name, byId: auditLogs.performed_by })
            .from(auditLogs)
            .leftJoin(users, eq(users.id, auditLogs.performed_by))
            .where(and(eq(auditLogs.entity_type, 'lead'), eq(auditLogs.entity_id, leadId)))
            .orderBy(desc(auditLogs.timestamp))
            .limit(1);
        const who = last?.byId && last.byId !== user.id ? last.by || 'someone else' : 'someone else';
        const when = new Date(current).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' });
        return NextResponse.json(
            {
                success: false,
                error: {
                    code: 'STALE_EDIT',
                    message: `This file was changed by ${who} at ${when} after you opened it. Reload to see their changes, then make yours.`,
                },
            },
            { status: 409 },
        );
    }
    return null;
}

/** ID 182: the file moved to another dealer between the push check and the write. */
class Step1PushMovedError extends Error {}

/**
 * ID 183: the house login saving Step 1 of a file it pushed out (not the
 * file's dealer) — the actor whose step is recorded "Done by <name> for
 * <dealer>". Null for the dealer's own save.
 */
async function step1HouseActor(
    user: { id: string; role: string; dealer_id: string | null; name?: string | null },
    leadId: string,
): Promise<LeadActor | null> {
    const [row] = await db.select({ dealerId: leads.dealer_id }).from(leads).where(eq(leads.id, leadId)).limit(1);
    if (!row?.dealerId || dealerOwnsLead(row.dealerId, await resolveDealerCode(user))) return null;
    const gate = await gateLeadActor(user, { id: leadId, dealer_id: row.dealerId });
    return gate.ok && gate.actor.kind !== 'dealer' ? gate.actor : null;
}

/** The lead's current updated_at (ISO), for the editor's next save. */
async function leadVersion(leadId: string): Promise<string | null> {
    const [r] = await db.select({ u: leads.updated_at }).from(leads).where(eq(leads.id, leadId)).limit(1);
    return r?.u ? new Date(r.u).toISOString() : null;
}

export const POST = withErrorHandler(async (req: Request) => {
    const bypassed = tryTestBypass(req);
    const user = bypassed ?? (await requireRole(['dealer']));
    let dealer_id = user.dealer_id;

    // Resolve dealer_id: first from user record, then from onboarding application
    if (!dealer_id) {
        try {
            const onboardingRows = await db.select({ dealerCode: dealerOnboardingApplications.dealer_code })
                .from(dealerOnboardingApplications)
                .where(eq(dealerOnboardingApplications.dealer_user_id, user.id))
                .orderBy(desc(dealerOnboardingApplications.updated_at))
                .limit(1);

            if (onboardingRows[0]?.dealerCode) {
                dealer_id = onboardingRows[0].dealerCode;
            }
        } catch (err) {
            console.error("[leads/create] Onboarding lookup failed:", err);
        }
    }

    if (!dealer_id) return errorResponse('User not associated with a dealer. Please contact admin.', 403);

    // Ensure the account row exists (auto-create if missing for approved dealers)
    try {
        const accRows = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, dealer_id)).limit(1);
        if (accRows.length === 0) {
            let bizName = user.name || "Dealer Business";
            let contactName = user.name || "Dealer";
            let contactEmail: string | null = user.email || null;
            let gstin = "PENDING";

            try {
                const onbRows = await db.select()
                    .from(dealerOnboardingApplications)
                    .where(eq(dealerOnboardingApplications.dealer_user_id, user.id))
                    .orderBy(desc(dealerOnboardingApplications.updated_at))
                    .limit(1);
                const onb = onbRows[0];
                if (onb) {
                    bizName = onb.company_name || bizName;
                    contactName = onb.owner_name || contactName;
                    contactEmail = onb.owner_email || contactEmail;
                    gstin = onb.gst_number || gstin;
                }
            } catch { /* use defaults */ }

            await db.insert(accounts).values({
                id: dealer_id,
                business_entity_name: bizName,
                gstin,
                dealer_code: dealer_id,
                contact_name: contactName,
                contact_email: contactEmail,
                status: "active",
                onboarding_status: "approved",
            });
            console.log("[leads/create] Auto-created account:", dealer_id);
        }
    } catch (err) {
        console.error("[leads/create] Account auto-create failed:", err);
        return errorResponse("Failed to verify dealer account. Please try again.", 500);
    }

    const body = await req.json();
    const result = step1Schema.safeParse(body);
    if (!result.success) {
        console.error('[leads/create] Zod validation failed:', JSON.stringify(result.error.issues));
        return NextResponse.json({
            success: false,
            error: {
                message: 'Validation failed',
                details: result.error.issues.map(i => ({ path: i.path.join('.'), message: i.message, received: i.code }))
            }
        }, { status: 400 });
    }
    const data = result.data;

    // [E-105] Dealer-status gate — must run BEFORE any leads row is inserted
    // or updated. payment_method is unknown in initializeDraft mode, so only
    // the DEALER_NOT_ACTIVE guard fires there; finance guards run on commit.
    // Draft saves are also exempt from the finance-enabled guard (the payment
    // method may still change before commit) — only the active check applies.
    const gatePaymentMethod = (data.initializeDraft || data.saveDraft) ? null : data.payment_method;
    const gateBlock = await checkDealerStatusGate(dealer_id, gatePaymentMethod);
    if (gateBlock) return gateBlock;

    // MODE 1: INITIALIZE DRAFT
    if (data.initializeDraft) {
        try {
            const isFresh = data.fresh === true;

            // If fresh, mark old incomplete drafts as ABANDONED
            if (isFresh) {
                await db.update(leads)
                    .set({ status: 'ABANDONED', updated_at: new Date() })
                    .where(
                        and(
                            eq(leads.uploader_id, user.id),
                            eq(leads.status, 'INCOMPLETE')
                        )
                    );
            } else {
                // Resume existing incomplete draft for this user
                const [existing] = await db.select().from(leads).where(
                    and(
                        eq(leads.uploader_id, user.id),
                        eq(leads.status, 'INCOMPLETE')
                    )
                ).limit(1);

                if (existing) {
                    return successResponse({
                        leadId: existing.id,
                        referenceId: existing.reference_id,
                        resumed: true,
                        formData: {
                            full_name: existing.full_name,
                            phone: existing.phone,
                            email: existing.owner_email ?? '',
                            current_address: existing.current_address,
                            permanent_address: existing.permanent_address,
                            is_current_same: existing.is_current_same,
                            state: existing.state ?? '',
                            city: existing.city ?? '',
                            product_category_id: existing.product_category_id,
                            product_type_id: existing.product_type_id,
                            primary_product_id: existing.primary_product_id,
                            interest_level: existing.interest_level,
                            dob: existing.dob ? new Date(existing.dob).toISOString().split('T')[0] : '',
                            father_or_husband_name: existing.father_or_husband_name,
                            vehicle_rc: existing.vehicle_rc,
                            vehicle_ownership: existing.vehicle_ownership,
                            vehicle_owner_name: existing.vehicle_owner_name,
                            vehicle_owner_phone: existing.vehicle_owner_phone,
                            interested_in: existing.interested_in || [],
                            payment_method: existing.payment_method,
                            // Addendum §3.2, §3.3 — surface saved finance-only fields on draft resume.
                            resident_status: existing.resident_status || '',
                            has_health_insurance: existing.has_health_insurance,
                            has_life_insurance: existing.has_life_insurance,
                        }
                    });
                }
            }

            const leadId = await generateId('LEAD', leads);
            const referenceId = await generateLeadReference();

            await db.transaction(async (tx) => {
                await tx.insert(leads).values({
                    id: leadId,
                    reference_id: referenceId,
                    dealer_id,
                    uploader_id: user.id,
                    status: 'INCOMPLETE',
                    workflow_step: 1,
                    lead_source: 'dealer_referral', // Default for dealer portal
                    owner_name: 'DRAFT',
                    owner_contact: 'DRAFT',
                });
                await tx.insert(personalDetails).values({
                    id: crypto.randomUUID(),
                    lead_id: leadId,
                    dob: null,
                    father_husband_name: null
                });
            });

            return successResponse({ leadId, referenceId }, 201);
        } catch (err) {
            console.error("Draft initialization failed:", err);
            return errorResponse("Failed to initialize or load your draft. Please try again.", 500);
        }
    }

    // MODE 1.5: SAVE DRAFT — persist partial Step-1 progress WITHOUT the strict
    // commit validation, so a dealer can stop midway and resume later from
    // "My Drafts". The lead stays INCOMPLETE / workflow_step 1 and gets
    // kyc_status='draft' so it surfaces in the drafts list.
    if (data.saveDraft) {
        if (!data.leadId) return errorResponse('leadId required to save draft', 400);
        // 14 Oct: who may save — the creator, the dealer that has the file, or
        // the house on a file it pushed out (step1AccessDenied).
        const draftDenied = await step1AccessDenied(user, data.leadId, data.expected_updated_at);
        if (draftDenied) return draftDenied;

        const normPhone = data.phone ? normalizePhone(data.phone) : null;
        const _isFinanceLead = data.payment_method === 'finance'
            || data.payment_method === 'other_finance'
            || data.payment_method === 'dealer_finance';

        try {
            await db.transaction(async (tx) => {
                await tx.update(leads).set({
                    full_name: data.full_name?.trim() || null,
                    phone: normPhone,
                    // owner_name/owner_contact are NOT NULL — surface the entered
                    // values so the draft shows a real name in "My Drafts", else
                    // keep the 'DRAFT' placeholder.
                    owner_name: data.full_name?.trim() || 'DRAFT',
                    owner_contact: normPhone || 'DRAFT',
                    owner_email: data.email?.trim() || null,
                    mobile: normPhone,
                    // kyc_status='draft' is what surfaces the lead in the "My Drafts"
                    // list (Source 1). status stays INCOMPLETE so Resume knows to
                    // reopen the Step-1 wizard rather than the KYC flow.
                    kyc_status: 'draft',
                    current_address: data.current_address?.trim() || null,
                    permanent_address: data.is_current_same ? data.current_address?.trim() : (data.permanent_address?.trim() || null),
                    is_current_same: data.is_current_same || false,
                    state: data.state?.trim() || null,
                    city: data.city?.trim() || null,
                    dob: data.dob ? new Date(data.dob) : null,
                    father_or_husband_name: data.father_or_husband_name?.trim() || null,
                    product_category_id: data.product_category_id || null,
                    product_type_id: data.product_type_id || null,
                    primary_product_id: data.primary_product_id || null,
                    asset_type: data.asset_type ?? null,
                    interest_level: data.interest_level || null,
                    vehicle_rc: data.vehicle_rc?.toUpperCase().trim() || null,
                    vehicle_ownership: data.vehicle_ownership || null,
                    vehicle_owner_name: data.vehicle_owner_name?.trim() || null,
                    vehicle_owner_phone: data.vehicle_owner_phone ? normalizePhone(data.vehicle_owner_phone) : null,
                    interested_in: data.interested_in || [],
                    payment_method: data.payment_method || null,
                    resident_status: _isFinanceLead ? data.resident_status : null,
                    has_health_insurance: _isFinanceLead ? data.has_health_insurance : null,
                    has_life_insurance: _isFinanceLead ? data.has_life_insurance : null,
                    status: 'INCOMPLETE',
                    workflow_step: 1,
                    updated_at: new Date(),
                }).where(eq(leads.id, data.leadId!));

                // Keep the lead's extra-product rows in sync on draft save too.
                await tx.delete(leadProducts).where(eq(leadProducts.lead_id, data.leadId!));
                const extras = (data.additional_products ?? []).filter(
                    (p) => typeof p.product_id === 'string' && UUID_RE.test(p.product_id.trim()),
                ).map((p) => ({ ...p, product_id: p.product_id.trim() }));
                if (extras.length > 0) {
                    await tx.insert(leadProducts).values(
                        extras.map((p) => ({
                            lead_id: data.leadId!,
                            product_id: p.product_id,
                            product_category_id: p.category_id ?? null,
                            category_slug: p.category_slug ?? null,
                            asset_type: p.asset_type ?? null,
                        })),
                    );
                }
            });

            return successResponse({ success: true, leadId: data.leadId, saved: true, updatedAt: await leadVersion(data.leadId!) });
        } catch (err) {
            console.error('Draft save failed:', err);
            return errorResponse('Could not save draft. Please try again.', 500);
        }
    }

    // MODE 2: COMMIT STEP 1
    if (data.commitStep) {
        if (!data.leadId) return errorResponse('leadId required for commit', 400);
        // 14 Oct: the commit had no ownership check — any dealer could overwrite
        // any file's Step 1 by id. Same rule as every lead route now.
        const denied = await step1AccessDenied(user, data.leadId, data.expected_updated_at);
        if (denied) return denied;
        const step1Actor = await step1HouseActor(user, data.leadId);

        // Server-side strict validation
        if (!data.full_name || data.full_name.trim().length < 2) return errorResponse('Full name required', 400);
        if (!data.phone || data.phone.length < 10) return errorResponse('Valid phone required', 400);
        if (!data.dob) return errorResponse('Date of birth required', 400);

        const birth = new Date(data.dob);
        const age = new Date().getFullYear() - birth.getFullYear();
        if (age < 18) return errorResponse('Age must be at least 18', 400);

        if (!data.product_category_id) return errorResponse('Product category required', 400);
        // The product itself is optional here since 8 Dec 2026 — it is chosen
        // on Step 4 / 5 with the cart.
        if (!data.interest_level) return errorResponse('Interest level required', 400);

        const isVehicle = ['2W', '3W', '4W'].includes(data.product_category_id || '');
        if (isVehicle && data.vehicle_rc?.trim()) {
            if (!data.vehicle_ownership || !data.vehicle_owner_name || !data.vehicle_owner_phone) {
                return errorResponse('Owner details required for vehicle registration', 400);
            }
        }

        // State + City are mandatory for EVERY lead. Email is OPTIONAL — only
        // its format is checked when supplied. It still doubles as the Digio
        // e-sign signer id, so the agreement route rejects a finance lead that
        // reaches e-sign with no email on file.
        const email = data.email?.trim();
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return errorResponse('Enter a valid customer email address', 400);
        }
        if (!data.state?.trim()) {
            return errorResponse('State required', 400);
        }
        if (!data.city?.trim()) {
            return errorResponse('City required', 400);
        }

        // Addendum §3.2, §3.3 — these three remain required for finance leads only.
        const _isFinanceLead = data.payment_method === 'finance'
            || data.payment_method === 'other_finance'
            || data.payment_method === 'dealer_finance';
        if (_isFinanceLead) {
            if (data.resident_status !== 'owned' && data.resident_status !== 'rented') {
                return errorResponse('Resident status required for finance cases', 400);
            }
            if (typeof data.has_health_insurance !== 'boolean') {
                return errorResponse('Existing Health Insurance answer required for finance cases', 400);
            }
            if (typeof data.has_life_insurance !== 'boolean') {
                return errorResponse('Existing Life Insurance answer required for finance cases', 400);
            }
        }

        // Tracker ID 33 — an iTarang-team submission (house-dealer login) can
        // name the onboarded dealer this file belongs to. The lead is then
        // created under that dealer; uploader_id stays the team member so they
        // can still finish KYC. Blank keeps it with the house dealer.
        let pushTarget: PushTargetDealer | null = null;
        // ID 182: the dealer the file had when checked (lost-update guard) and its name.
        let pushFrom: { dealerId: string; name: string } | null = null;
        const pushMobile = data.push_to_dealer_mobile?.trim();
        const pushDealerId = data.push_to_dealer_id?.trim();
        if (pushMobile || pushDealerId) {
            const house = await houseDealerCode();
            if (!canUsePushToDealer({ role: user.role, dealerId: dealer_id, houseDealerCode: house })) {
                return errorResponse('Only the iTarang team can submit a lead for another dealer.', 403);
            }
            const [current] = await db
                .select({ dealerId: leads.dealer_id, paymentMethod: leads.payment_method })
                .from(leads)
                .where(eq(leads.id, data.leadId!))
                .limit(1);
            if (!current) return errorResponse('Lead not found', 404);
            let target: PushTargetDealer | null;
            if (pushDealerId) {
                target = await findActiveDealerById(pushDealerId);
                if (!target) {
                    return errorResponse(`${NO_ACTIVE_DEALER_MESSAGE}. Clear the dealer to keep this lead with iTarang House.`, 422);
                }
            } else {
                const found = await findActiveDealerByMobile(pushMobile!);
                if (found.status !== 'found') {
                    const why = found.status === 'invalid_mobile'
                        ? 'Enter a 10-digit dealer mobile number'
                        : found.status === 'ambiguous'
                            ? 'More than one active dealer uses this number'
                            : NO_ACTIVE_DEALER_MESSAGE;
                    return errorResponse(`${why}. Clear the dealer mobile to keep this lead with iTarang House.`, 422);
                }
                target = found.dealer;
            }
            if (_isFinanceLead && !target.financeEnabled) {
                return errorResponse(
                    `${target.name} is not enabled for finance leads. Choose cash, or clear the dealer to keep this lead with iTarang House.`,
                    422,
                );
            }
            // ID 33 / 182: the same push rule as every other path — consent
            // gate, one push per file (16 Oct: never a second push from here,
            // a second move is Admin's in the CRM), a dealer's own lead never
            // moves, not to the dealer it is already with.
            const [signed, pushed, names] = await Promise.all([
                signedConsentLeadIds([data.leadId!]),
                pushedBeforeLeadIds([data.leadId!]),
                dealerDisplayNames(current.dealerId ? [current.dealerId] : []),
            ]);
            const fromName = current.dealerId ? names.get(current.dealerId) ?? current.dealerId : '';
            const verdict = checkPush({
                actorRole: user.role,
                actorIsHouseLogin: isHouseLogin({ role: user.role, dealerId: dealer_id, houseDealerCode: house }),
                via: 'step1_dealer_mobile',
                currentDealerId: current.dealerId,
                currentDealerName: fromName,
                houseDealerCode: house ?? '',
                consentSigned: signed.has(data.leadId!),
                pushedBefore: pushed.has(data.leadId!),
                paymentMethod: data.payment_method || current.paymentMethod,
                target,
            });
            if (!verdict.ok) return errorResponse(verdict.message, verdict.status);
            pushTarget = target;
            pushFrom = { dealerId: current.dealerId!, name: fromName };
        }

        const normPhone = normalizePhone(data.phone)!;
        const normOwnerPhone = normalizePhone(data.vehicle_owner_phone);
        const score = data.interest_level === 'hot' ? 90 : data.interest_level === 'warm' ? 60 : 30;
        const isUpfront = data.payment_method === 'upfront';
        // BRD §2.1 — both `cash` (form value) and legacy `upfront` skip KYC.
        const isCashLike = isUpfront || data.payment_method === 'cash';
        const isHot = data.interest_level === 'hot';

        // ID 33: what a Step-1 push took off the house dealer (coupon, salesperson).
        let pushDetached = null as DetachResult | null;
        try {
            await db.transaction(async (tx) => {
                await tx.update(leads).set({
                    full_name: data.full_name?.trim(),
                    phone: normPhone,
                    owner_name: data.full_name?.trim()!,
                    owner_contact: normPhone,
                    owner_email: data.email?.trim() || null,
                    mobile: normPhone,
                    current_address: data.current_address?.trim(),
                    permanent_address: data.is_current_same ? data.current_address?.trim() : data.permanent_address?.trim(),
                    is_current_same: data.is_current_same || false,
                    state: data.state?.trim() || null,
                    city: data.city?.trim() || null,
                    dob: new Date(data.dob!),
                    father_or_husband_name: data.father_or_husband_name?.trim(),
                    product_category_id: data.product_category_id,
                    // 8 Dec 2026: the Step-1 form no longer picks the product, so these
                    // arrive as '' — store NULL (leads_primary_product_id_fkey rejects '').
                    product_type_id: data.product_type_id || null,
                    primary_product_id: data.primary_product_id || null,
                    asset_type: data.asset_type ?? null,
                    interest_level: data.interest_level!,
                    lead_score: score,
                    vehicle_rc: data.vehicle_rc?.toUpperCase().trim(),
                    vehicle_ownership: data.vehicle_ownership,
                    vehicle_owner_name: data.vehicle_owner_name?.trim(),
                    vehicle_owner_phone: normOwnerPhone,
                    interested_in: data.interested_in || [],
                    payment_method: data.payment_method || 'finance',
                    // Addendum §3.2, §3.3 — null for cash leads, validated above for finance.
                    resident_status: _isFinanceLead ? data.resident_status : null,
                    has_health_insurance: _isFinanceLead ? data.has_health_insurance : null,
                    has_life_insurance: _isFinanceLead ? data.has_life_insurance : null,
                    kyc_status: isCashLike ? 'not_required' : 'not_started',
                    // Post-Step-1 routing matrix (BRD §2.1):
                    //   Hot + Cash         → workflow_step 4 (auto-nav to Product Selection)
                    //   Hot + Non-Cash     → 1 (KYC opens; Step 2 will advance it)
                    //   Warm/Cold + any    → 1 (parked; cash flag stored, no Step 4 yet)
                    workflow_step: isCashLike && isHot ? 4 : 1,
                    status: 'ACTIVE',
                    lead_status: 'new',
                    // ID 33 — E-264 columns record who pushed it and when.
                    ...(pushTarget
                        ? {
                            dealer_id: pushTarget.dealerId,
                            assignment_status: 'assigned',
                            dealer_assigned_at: new Date(),
                            dealer_assigned_by: user.id,
                            // 14 Oct: the receiving dealer starts with it on their list.
                            deleted_by_dealer_at: null,
                            deleted_by_dealer_user: null,
                        }
                        : {}),
                    updated_at: new Date()
                }).where(
                    // ID 182: lost-update guard — a push only lands while the
                    // file is still with the dealer it was checked against.
                    pushFrom
                        ? and(eq(leads.id, data.leadId!), eq(leads.dealer_id, pushFrom.dealerId))
                        : eq(leads.id, data.leadId!),
                ).returning({ id: leads.id }).then((rows) => {
                    if (pushFrom && !rows.length) throw new Step1PushMovedError();
                });

                await tx.update(personalDetails).set({
                    dob: new Date(data.dob!),
                    father_husband_name: data.father_or_husband_name?.trim(),
                    local_address: data.current_address?.trim()
                }).where(eq(personalDetails.lead_id, data.leadId!));

                // E-116 — replace the lead's extra ("Add Another Product") rows.
                // delete + insert keeps re-commit / edit idempotent (no dupes).
                await tx.delete(leadProducts).where(eq(leadProducts.lead_id, data.leadId!));
                const extras = (data.additional_products ?? []).filter(
                    (p) => typeof p.product_id === 'string' && UUID_RE.test(p.product_id.trim()),
                ).map((p) => ({ ...p, product_id: p.product_id.trim() }));
                if (extras.length > 0) {
                    await tx.insert(leadProducts).values(
                        extras.map((p) => ({
                            lead_id: data.leadId!,
                            product_id: p.product_id,
                            product_category_id: p.category_id ?? null,
                            category_slug: p.category_slug ?? null,
                            asset_type: p.asset_type ?? null,
                        })),
                    );
                }

                await tx.insert(auditLogs).values({
                    id: `AUDIT-${Date.now()}`,
                    entity_type: 'lead',
                    entity_id: data.leadId!,
                    action: 'LEAD_CREATED_STEP1',
                    changes: data,
                    performed_by: user.id,
                    timestamp: new Date()
                });

                if (pushTarget && pushFrom) {
                    const detached = await detachFromOldDealer(tx, data.leadId!);
                    pushDetached = detached;
                    await tx.insert(auditLogs).values({
                        id: `AUDIT-${Date.now()}-push`,
                        entity_type: 'lead',
                        entity_id: data.leadId!,
                        action: LEAD_PUSHED_TO_DEALER,
                        changes: {
                            from_dealer_id: pushFrom.dealerId,
                            from_dealer_name: pushFrom.name,
                            to_dealer_id: pushTarget.dealerId,
                            to_dealer_name: pushTarget.name,
                            // ID 182: automatic reason + the person's own login.
                            reason: ITARANG_TEAM_PUSH_REASON,
                            by_name: user.name ?? null,
                            by_role: user.role,
                            via: 'step1_dealer_mobile',
                            ...detachAuditChanges(detached),
                        },
                        performed_by: user.id,
                        timestamp: new Date()
                    });
                }
            });

            // E-179 — first moment this lead has a real name + phone (Step 1 commit).
            await recordLeadCapture({
                leadType: 'customer',
                name: data.full_name,
                phone: normPhone,
                sourceChannel: 'web',
                sourceTable: 'leads',
                sourceId: data.leadId!,
            });

            // Tell the admins a real lead now exists. Deliberately here and not
            // in MODE 1 (draft init): a dealer opening the wizard and walking
            // away is not news, and MODE 1 rows are literal 'DRAFT' placeholders
            // with no name or phone. Best-effort — never blocks the commit.
            await notifyLeadCreated({
                leadId: data.leadId!,
                customerName: data.full_name?.trim() || null,
                paymentMethod: data.payment_method || 'finance',
                source: 'portal',
                dealerName: await dealerDisplayName(pushTarget?.dealerId ?? dealer_id),
            });

            // ID 33 — tell the dealer on WhatsApp the lead is now theirs; it is
            // listed under Save Drafts in their console. Best-effort, never throws.
            if (pushTarget) {
                if (pushDetached) await logPushCouponRelease(pushDetached, data.leadId!, user.id, pushTarget.name);
                // E-390 — Battery Pool diagram 1: the dealer an iTarang salesperson
                // named goes to the iTarang House dealer check before the file
                // can reach a lender. "Your dealers" = the accounts the sales person
                // linked to this house login owns. Best-effort, never throws.
                // 20 Nov: the dealer is told only after the house approves
                // (notifyDealerUnlessHeld; dealer-assignment.decideDealerReview).
                {
                    const da = await import('@/lib/leads/dealer-assignment');
                    const staff = await da.staffUserForInitiator({ loginUserId: user.id });
                    const owned = await da.eligibleDealersForStaff(staff).catch(() => []);
                    const review = await da.openDealerReview({
                        leadId: data.leadId!,
                        dealerId: pushTarget.dealerId,
                        reasonKind: da.kindForSalespersonPick({
                            eligibleCount: owned.length,
                            pickedFromOwned: owned.some((d) => d.dealerId === pushTarget!.dealerId),
                        }),
                        candidates: owned.map((d) => ({ dealerId: d.dealerId, name: d.name })),
                        channel: 'web',
                        initiator: { userId: user.id, name: user.name ?? null },
                    });
                    await da.notifyDealerUnlessHeld(data.leadId!, review, {
                        reason: ITARANG_TEAM_PUSH_REASON,
                        fromDealerId: pushFrom?.dealerId ?? null,
                    });
                }
            } else if (step1Actor) {
                // ID 183: the house saved Step 1 of a file it pushed out.
                await recordActorStep(step1Actor, 'saved the customer details (Step 1)');
            } else if (data.leadId) {
                // ID 201 #4: the dealer's own Step 1 save, as a plain line in the file's history.
                const { recordKycEvent } = await import('@/lib/kyc/kycEventLog');
                await recordKycEvent({
                    leadId: data.leadId,
                    action: 'Saved the customer details (Step 1)',
                    actor: { id: user.id, name: user.name ?? null, role: user.role, channel: 'web' },
                    notify: false,
                });
            }

            // 7 Dec 2026 — Other Finance (E-404): the dealer finances the customer
            // and iTarang verifies. Open the file now so the consent step can move
            // it on; no-op for every other payment method.
            const otherFinance = await (await import('@/lib/other-finance/hooks')).afterLeadSaved({
                leadId: data.leadId,
                dealerCode: pushTarget?.dealerId ?? dealer_id,
                paymentMethod: data.payment_method,
                userId: user.id,
                channel: 'web',
            });

            return successResponse({
                success: true,
                leadId: data.leadId,
                ...(pushTarget ? { pushedTo: { dealerId: pushTarget.dealerId, name: pushTarget.name } } : {}),
                ...(otherFinance ? { otherFinance } : {}),
            });
        } catch (err) {
            if (err instanceof Step1PushMovedError) {
                return errorResponse('This file changed while you were pushing it. Reload and try again.', 409);
            }
            console.error("Lead commit failed:", err);
            return errorResponse("Something went wrong while saving the lead. Please try again.", 500);
        }
    }

    return errorResponse('Invalid action', 400);
});
