// Customer-lead data layer for the post-approval WhatsApp "dealer console".
//
// Once a dealer is admin-approved, the same WhatsApp number switches from the
// onboarding state machine (orchestrator.ts) to a console where the dealer can
// create customer leads. The orchestrator owns all messaging; this module owns
// the data: resolving the dealer behind a wa_phone and writing the lead.
//
// Auth note: there is NO Supabase session on a WhatsApp turn. The web lead route
// (POST /api/dealer/leads) authenticates the dealer via the browser session and
// uses users.dealer_id as leads.dealer_id. We can't do that here, so we resolve
// the same identity directly off the approved onboarding application — after
// approval it carries dealer_code (= accounts.id = leads.dealer_id FK target)
// and dealer_user_id (= the Supabase auth uuid = leads.uploader_id). See the
// approve route (admin/dealer-verifications/[dealerId]/approve) for the wiring.

import { and, desc, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql } from "drizzle-orm";

import { generateId } from "@/lib/api-utils";
import { db } from "@/lib/db/index";
import { nextReference } from "@/lib/leads/draftService";
import { visibleToDealerSql } from "@/lib/leads/dealer-check-visibility";
// E-278 — best-effort history stream; both imports swallow their own errors.
import { actorOf, recordLeadFlowEvent } from "./lead-events";
import { notifyLeadCreated } from "@/lib/notifications/events";
import { checkPush, ITARANG_TEAM_PUSH_REASON } from "@/lib/leads/pushToDealer";
import {
  adminVerificationQueue,
  auditLogs,
  dealerOnboardingApplications,
  dealerSalespersons,
  dealers,
  inventory,
  leads,
  paraphernaliaStock,
  personalDetails,
  products,
  users,
} from "@/lib/db/schema";
import {
  DRAFT_KYC_STATUSES,
  PUSHED_DRAFT_KYC_STATUSES,
  isOpenDraftStatus,
} from "./pushedLeads";

type Application = typeof dealerOnboardingApplications.$inferSelect;

/**
 * E-277 — WHO is actually driving the console this turn. Absent (the default
 * everywhere ActiveDealer is built today) means the dealer themselves.
 * A salesperson runs the SAME console with the dealer's identity (dealerCode /
 * uploaderId — they have no users row), but their leads are stamped with
 * salespersonId and their list/read scope is narrowed to those leads.
 */
export interface ActorContext {
  role: "dealer" | "salesperson";
  /** dealer_salespersons.id — set only when role === 'salesperson'. */
  salespersonId?: string;
  /** Salesperson display name, for greetings ("Hi Ramesh (Acme Motors)"). */
  displayName?: string;
}

/** The minimum identity needed to create a lead as an approved dealer. */
export interface ActiveDealer {
  /** dealer_code — the leads.dealer_id FK target (accounts.id for non-branch). */
  dealerCode: string;
  /** Supabase auth uuid — written as leads.uploader_id (NOT NULL). */
  uploaderId: string;
  /** Display name for greetings ("Hi Acme Motors"). */
  dealerName: string;
  /**
   * Whether this dealer may create finance-path leads. Sourced from
   * `dealers.finance_enabled` — the SAME column /api/leads/create's E-105 gate
   * reads — and deliberately NOT from the onboarding application's flag: during
   * post-approval finance enablement the application flag flips to true the
   * moment the agreement is initiated, while finance must stay off until the
   * agreement is actually signed and activate-finance runs.
   */
  financeEnabled: boolean;
  /** E-277 — who is driving the console. Absent = the dealer themselves. */
  actor?: ActorContext;
  /**
   * ID 33: set when an iTarang operator named this dealer for a customer KYC
   * on WhatsApp. createCustomerLead then records the push (E-264 columns +
   * LEAD_PUSHED_TO_DEALER audit) and tells the dealer.
   */
  pushedBy?: {
    fromDealerCode: string;
    byUserId: string | null;
    byName: string;
    /** ID 182: the operator's users.role, for the push history. */
    byRole?: string | null;
    /** E-390 — open the iTarang admin's dealer check when the lead is created. */
    dealerCheck?: { reasonKind: string; candidates: Array<{ dealerId: string; name: string }>; waPhone: string | null };
  };
  /** E-412 — a Trontek customer with no dealer: the salesperson the new lead is credited to. */
  trontekDirectBy?: string;
}

/**
 * Look up the canonical `dealers.finance_enabled` for a dealer code. Defaults
 * to false when the row is missing — a dealer we can't verify never gets the
 * finance path.
 */
export async function resolveDealerFinanceEnabled(
  dealerCode: string,
): Promise<boolean> {
  if (!dealerCode) return false;
  const [row] = await db
    .select({ financeEnabled: dealers.finance_enabled })
    .from(dealers)
    .where(eq(dealers.dealer_id, dealerCode))
    .limit(1);
  if (!row) {
    // Failing closed is right — we can't verify the dealer may finance — but a
    // missing dealers row also silently turns the console cash-only, which
    // looks like a bug from the outside. Say so. (For the house dealer this
    // means provision-house-dealer.mjs hasn't been run on this environment.)
    console.warn(
      "[WhatsApp/customer-lead] no dealers row for dealer_code " +
        `${dealerCode} — treating as cash-only.`,
    );
    return false;
  }
  return Boolean(row.financeEnabled);
}

/**
 * Resolve an active (admin-approved) dealer from the onboarding application
 * linked to a WhatsApp session. Returns null when the application is not yet
 * approved or is missing the post-approval identity columns — in which case the
 * caller keeps the dealer in the onboarding flow.
 */
export async function resolveActiveDealer(
  application: Application | null | undefined,
): Promise<ActiveDealer | null> {
  if (!application) return null;
  const approved =
    application.onboarding_status === "approved" &&
    application.dealer_account_status === "active";
  if (!approved) return null;
  if (!application.dealer_code || !application.dealer_user_id) return null;
  return {
    dealerCode: application.dealer_code,
    uploaderId: application.dealer_user_id,
    dealerName:
      application.owner_name || application.company_name || "there",
    financeEnabled: await resolveDealerFinanceEnabled(application.dealer_code),
  };
}

/** Email of the fixed "house" dealer that owns WhatsApp customer-onboarding
 *  leads (entry-chooser option 2). Overridable via env. */
const HOUSE_DEALER_EMAIL =
  process.env.WHATSAPP_HOUSE_DEALER_EMAIL?.trim().toLowerCase() ||
  "dealer@itarang.com";

/**
 * Resolve the house dealer (dealer@itarang.com) as an ActiveDealer so a customer
 * self-onboarding over WhatsApp gets their lead attributed to that account. The
 * mapping mirrors an approved dealer: dealer_code = users.dealer_id
 * (= accounts.id = leads.dealer_id FK target); uploader_id = users.id. Returns
 * null when the account is missing, inactive, or not wired to a dealer_id — the
 * caller degrades gracefully instead of creating an orphan lead.
 */
export async function resolveHouseDealer(): Promise<ActiveDealer | null> {
  const [u] = await db
    .select({ id: users.id, dealerId: users.dealer_id })
    .from(users)
    .where(
      and(
        eq(sql`lower(${users.email})`, HOUSE_DEALER_EMAIL),
        eq(users.is_active, true),
      ),
    )
    .limit(1);
  if (!u || !u.dealerId) return null;
  return {
    dealerCode: u.dealerId,
    uploaderId: u.id,
    dealerName: "iTarang",
    financeEnabled: await resolveDealerFinanceEnabled(u.dealerId),
  };
}

/**
 * ID 33: an onboarded dealer as the ActiveDealer for an operator-run customer
 * KYC. uploader_id is the dealer's own login (users.dealer_id = code), so the
 * lead is fully theirs; with no login row it falls back to the house uploader.
 * Null when the house dealer is missing (the caller then stays with nothing).
 */
export async function resolvePushedCustomerDealer(target: {
  dealerCode: string;
  name: string;
  byUserId: string | null;
  byName: string;
  check?: { reasonKind: string; candidates: Array<{ dealerId: string; name: string }>; waPhone: string | null };
  trontekExecutiveId?: string;
}): Promise<ActiveDealer | null> {
  // E-411: checked on every message, so a dealer moved to another salesperson
  // stops being reachable. The file is the dealer's own from the start.
  if (target.trontekExecutiveId) {
    const { companyDealers, dealerLoginId } = await import("@/lib/trontek/whatsappTeam");
    const { trontekDirectDealer, TRONTEK_DIRECT } = await import("@/lib/trontek/direct");
    const direct = target.dealerCode === TRONTEK_DIRECT;
    const own = direct
      ? await trontekDirectDealer(target.trontekExecutiveId)
      : (await companyDealers(target.trontekExecutiveId, { code: target.dealerCode }))[0];
    const uploaderId = own ? await dealerLoginId(own.dealerId) : null;
    if (!own || !uploaderId) return null;
    return {
      dealerCode: own.dealerId,
      uploaderId,
      dealerName: own.name,
      financeEnabled: own.financeEnabled,
      actor: { role: "dealer", displayName: `${target.byName} (Trontek)` },
      ...(direct ? { trontekDirectBy: target.trontekExecutiveId } : {}),
    };
  }
  const house = await resolveHouseDealer();
  if (!house) return null;
  const financeEnabled = await resolveDealerFinanceEnabled(target.dealerCode);
  // ID 33 / 182: the same push rule as every other path. The lead is new and
  // starts with the house, so this only ever refuses a push to the house itself.
  const verdict = checkPush({
    actorRole: "operator",
    via: "whatsapp_operator",
    currentDealerId: house.dealerCode,
    currentDealerName: house.dealerName,
    houseDealerCode: house.dealerCode,
    consentSigned: false,
    pushedBefore: false,
    paymentMethod: null,
    target: { dealerId: target.dealerCode, name: target.name, financeEnabled },
  });
  if (!verdict.ok) return null;
  const [u] = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.dealer_id, target.dealerCode),
        eq(users.role, "dealer"),
        eq(users.is_active, true),
      ),
    )
    .orderBy(users.created_at)
    .limit(1);
  const [op] = target.byUserId
    ? await db.select({ role: users.role }).from(users).where(eq(users.id, target.byUserId)).limit(1)
    : [];
  return {
    dealerCode: target.dealerCode,
    uploaderId: u?.id ?? house.uploaderId,
    dealerName: target.name,
    financeEnabled,
    pushedBy: {
      fromDealerCode: house.dealerCode,
      byUserId: target.byUserId,
      byName: target.byName,
      byRole: op?.role ?? null,
      dealerCheck: target.check,
    },
  };
}

export type InterestLevel = "hot" | "warm" | "cold";
/** Canonical leads.payment_method values (must match the web Step-1 form). */
export type PaymentMethod = "finance" | "cash" | "other_finance";

/** Payment methods that (with a Hot lead) unlock the KYC consent flow. */
const FINANCE_METHODS: PaymentMethod[] = ["finance", "other_finance"];

/** True when this interest + payment combo requires the customer KYC consent. */
export function requiresConsent(
  interest: InterestLevel,
  paymentMethod: PaymentMethod,
): boolean {
  return interest === "hot" && FINANCE_METHODS.includes(paymentMethod);
}

export interface CreateCustomerLeadParams {
  dealer: ActiveDealer;
  /** Customer mobile, digits only (10) or +91 form — normalized to +91xxxx. */
  mobile: string;
  /** Customer name, if already known. Usually omitted on the WhatsApp console —
   *  the dealer is not asked to type it; it's extracted from the PAN / Aadhaar
   *  later and overwrites the placeholder stored here. */
  customerName?: string;
  /** Both optional: a lead PARKED as a draft before the dealer classified it
   *  is inserted with only a mobile, and filled in on resume
   *  (`classifyCustomerLead`). The live flow always passes both. */
  interest?: InterestLevel;
  paymentMethod?: PaymentMethod;
  /** False for a parked draft — the admin bell rings when the lead is
   *  classified, not when a dealer types a mobile number and walks away. */
  notify?: boolean;
}

/** Placeholder owner_name until the real name is read from the PAN / Aadhaar. */
const PENDING_CUSTOMER_NAME = "Customer";

/** Normalize a 10-digit / +91 mobile to the leads owner_contact "+91xxxxxxxxxx". */
export function normalizeMobile(raw: string): string | null {
  let digits = (raw ?? "").replace(/\D/g, "");
  // Accept the +91 / 91 country-code form by dropping the leading 91, but
  // otherwise require exactly 10 digits — reject anything longer or shorter
  // instead of silently keeping the last 10.
  if (digits.length === 12 && digits.startsWith("91")) {
    digits = digits.slice(2);
  }
  if (digits.length !== 10) return null;
  return `+91${digits}`;
}

/**
 * Insert a customer lead (+ a stub personal_details row to receive extracted
 * KYC fields later). Mirrors the columns the web POST /api/dealer/leads sets so
 * the lead surfaces identically on the dealer/admin dashboards. Returns the new
 * lead id.
 */
export async function createCustomerLead(
  params: CreateCustomerLeadParams,
): Promise<string> {
  const { dealer, mobile, customerName, interest, paymentMethod } = params;
  const name = (customerName ?? "").trim() || PENDING_CUSTOMER_NAME;
  const leadId = await generateId("LEAD", leads);
  // Same #IT-<year>-<7 digits> reference as web/draft leads so the lead shows a
  // proper Lead ID (not the #IT-XXXX-XXXXXXX placeholder) when opened on the web.
  const referenceId = await nextReference();

  await db.transaction(async (tx) => {
    await tx.insert(leads).values({
      id: leadId,
      reference_id: referenceId,
      dealer_id: dealer.dealerCode,
      owner_name: name,
      owner_contact: mobile,
      mobile,
      // The web Step-1 form reads the customer number off leads.phone; mirror it
      // here (web PATCH keeps phone/owner_contact/mobile in lockstep) so the
      // WhatsApp lead's Phone field isn't blank when opened for editing.
      phone: mobile,
      lead_type: interest ?? null,
      lead_source: "dealer_referral",
      // Explicit null, not the column default ('cold'): an unclassified draft
      // must come back as "not yet asked" on resume, not as a cold lead.
      interest_level: interest ?? null,
      payment_method: paymentMethod ?? null,
      lead_status: "new",
      status: "ACTIVE",
      // Marks the lead as WhatsApp-originated (E-174). Web-dealer leads share
      // lead_source='dealer_referral', so this is the reliable discriminator the
      // admin KYC review uses to unlock documents without a coupon.
      source_channel: "whatsapp",
      uploader_id: dealer.uploaderId,
      // E-277 — the salesperson who created this lead, when a team member (not
      // the dealer) is driving the console. uploader_id above stays the
      // dealer's users.id: salespersons have no login row.
      salesperson_id: dealer.actor?.salespersonId ?? null,
      state: "Unknown",
      city: "Unknown",
      // ID 33: an operator named this dealer — same E-264 stamp as a CRM push.
      ...(dealer.pushedBy
        ? {
            assignment_status: "assigned",
            dealer_assigned_at: new Date(),
            dealer_assigned_by: dealer.pushedBy.byUserId,
          }
        : {}),
    });

    await tx.insert(personalDetails).values({
      id: crypto.randomUUID(),
      lead_id: leadId,
    });

    if (dealer.trontekDirectBy) {
      const { creditDirectLead } = await import("@/lib/trontek/direct");
      await creditDirectLead(tx, leadId, dealer.trontekDirectBy);
    }

    if (dealer.pushedBy) {
      await tx.insert(auditLogs).values({
        id: `AUDIT-${Date.now()}-push`,
        entity_type: "lead",
        entity_id: leadId,
        action: "LEAD_PUSHED_TO_DEALER",
        changes: {
          from_dealer_id: dealer.pushedBy.fromDealerCode,
          from_dealer_name: "iTarang",
          to_dealer_id: dealer.dealerCode,
          to_dealer_name: dealer.dealerName,
          // ID 182: automatic reason + the operator's own name and role.
          reason: ITARANG_TEAM_PUSH_REASON,
          by_name: dealer.pushedBy.byName,
          by_role: dealer.pushedBy.byRole ?? null,
          via: "whatsapp_operator",
        },
        performed_by: dealer.pushedBy.byUserId,
        timestamp: new Date(),
      });
    }
  });

  // E-390 — Battery Pool diagram 1: an "uncertain" dealer goes to the iTarang
  // House dealer check before the file can reach a lender. An operator
  // (iTarang salesperson) naming the dealer, or a dealer sales-team member.
  // Never throws (openDealerReview is best-effort).
  // ID 33: the dealer is told the lead is theirs — 20 Nov: only after the
  // house approves the dealer (notifyDealerUnlessHeld / decideDealerReview).
  {
    const { openDealerReview, isDealerCheckKind, notifyDealerUnlessHeld } = await import("@/lib/leads/dealer-assignment");
    const chk = dealer.pushedBy?.dealerCheck;
    if (dealer.pushedBy) {
      const review = await openDealerReview({
        leadId,
        dealerId: dealer.dealerCode,
        reasonKind: chk && isDealerCheckKind(chk.reasonKind) ? chk.reasonKind : "manual_pick",
        candidates: chk?.candidates ?? [],
        channel: "whatsapp",
        initiator: { userId: dealer.pushedBy.byUserId, name: dealer.pushedBy.byName, waPhone: chk?.waPhone ?? null },
      });
      await notifyDealerUnlessHeld(leadId, review, { reason: ITARANG_TEAM_PUSH_REASON });
    } else if (dealer.actor?.role === "salesperson") {
      await openDealerReview({
        leadId,
        dealerId: dealer.dealerCode,
        reasonKind: "dealer_salesperson",
        channel: "whatsapp",
        initiator: { userId: null, name: dealer.actor.displayName ?? "Dealer sales team", waPhone: null },
      });
    }
  }

  // E-278 — the "created by X" line of the lead's history. Explicit rather than
  // left to the console choke point, which cannot see parkCurrentLead's
  // unclassified-draft mint (that turn ends at DC_MENU with ctx.lead cleared).
  await recordLeadFlowEvent({
    leadId,
    dealerCode: dealer.dealerCode,
    action: "created",
    ...actorOf(dealer),
  });

  // A WhatsApp lead is real the moment it is inserted — unlike the web wizard
  // there is no draft placeholder stage — so the admin bell fires here.
  // Best-effort: emit() never throws, so it cannot fail the lead creation.
  if (params.notify !== false && paymentMethod) {
    await notifyLeadCreated({
      leadId,
      customerName: name === PENDING_CUSTOMER_NAME ? null : name,
      paymentMethod,
      source: "whatsapp",
      dealerName: dealer.actor?.displayName
        ? `${dealer.dealerName || dealer.dealerCode} · ${dealer.actor.displayName}`
        : dealer.dealerName || dealer.dealerCode,
      createdBy: dealer.pushedBy?.byName ?? null,
    });
  }

  return leadId;
}

/**
 * Fill in the classification on a lead that was parked before it had one.
 *
 * The admin bell fires here when the payment method lands — that is the
 * moment the lead becomes what `createCustomerLead` normally notifies about.
 */
export async function classifyCustomerLead(
  leadId: string,
  dealer: ActiveDealer,
  patch: { interest?: InterestLevel; paymentMethod?: PaymentMethod },
): Promise<void> {
  const set: Record<string, unknown> = { updated_at: new Date() };
  if (patch.interest) {
    set.interest_level = patch.interest;
    set.lead_type = patch.interest;
  }
  if (patch.paymentMethod) set.payment_method = patch.paymentMethod;
  await db.update(leads).set(set).where(eq(leads.id, leadId));

  if (patch.paymentMethod) {
    const [row] = await db
      .select({ owner_name: leads.owner_name })
      .from(leads)
      .where(eq(leads.id, leadId))
      .limit(1);
    const name = row?.owner_name ?? null;
    await notifyLeadCreated({
      leadId,
      customerName: name && name !== PENDING_CUSTOMER_NAME ? name : null,
      paymentMethod: patch.paymentMethod,
      source: "whatsapp",
      dealerName: dealer.actor?.displayName
        ? `${dealer.dealerName || dealer.dealerCode} · ${dealer.actor.displayName}`
        : dealer.dealerName || dealer.dealerCode,
      createdBy: dealer.pushedBy?.byName ?? null,
    });
  }
}

/**
 * A lead already in process with iTarang (submitted for KYC review). Returned by
 * the document-identity duplicate check below. (Mobile number is NOT a uniqueness
 * key — the same number may be reused; finance uniqueness is on the documents.)
 */
export interface ExistingFinanceLead {
  leadId: string;
  referenceId: string | null;
  createdAt: Date | null;
}

/**
 * Find a DIFFERENT lead that's already in process with iTarang (submitted for
 * KYC review) whose extracted identity matches the given PAN and/or Aadhaar.
 * Returns the most recent match, or null.
 *
 * Used when a dealer uploads customer documents over WhatsApp: if the PAN /
 * Aadhaar read off the uploaded docs already belongs to a submitted lead, a new
 * lead must not be created for the same person.
 */
export async function findInProcessLeadByIdentity(opts: {
  pan?: string | null;
  aadhaar?: string | null;
  excludeLeadId: string;
}): Promise<ExistingFinanceLead | null> {
  const idMatches = [];
  if (opts.pan) idMatches.push(eq(personalDetails.pan_no, opts.pan));
  if (opts.aadhaar) idMatches.push(eq(personalDetails.aadhaar_no, opts.aadhaar));
  if (idMatches.length === 0) return null;

  const [row] = await db
    .select({
      leadId: leads.id,
      referenceId: leads.reference_id,
      createdAt: leads.created_at,
    })
    .from(personalDetails)
    .innerJoin(leads, eq(leads.id, personalDetails.lead_id))
    .innerJoin(
      adminVerificationQueue,
      eq(adminVerificationQueue.lead_id, leads.id),
    )
    .where(and(or(...idMatches), ne(leads.id, opts.excludeLeadId)))
    .orderBy(desc(leads.created_at))
    .limit(1);
  return row ?? null;
}

// ── Dealer console: drafts ───────────────────────────────────────────────────

/** A WhatsApp-created customer lead that hasn't yet been submitted to iTarang
 *  for KYC review (no admin verification-queue entry). */
export interface DealerDraft {
  leadId: string;
  customerName: string;
  mobile: string;
  interest: InterestLevel | null;
  paymentMethod: PaymentMethod | null;
  updatedAt: Date | null;
  // ---- Where the dealer left off. Read by resumeDraft so a draft re-opens at
  // the first step that has not been answered, whatever the payment path. ----
  /** A real name is on the row (not the "Customer" placeholder). */
  hasName: boolean;
  vehicleRc: string | null;
  /** The finance product step (DC_LEAD_PRODUCT) has been answered. */
  productTagged: boolean;
}

/**
 * ID 33 — the WhatsApp console lists its own leads plus web leads the iTarang
 * team pushed to this dealer (leads.dealer_assigned_at is set only by that
 * push). Draft rules live in ./pushedLeads.
 */
const inConsoleScope = () =>
  or(eq(leads.source_channel, "whatsapp"), isNotNull(leads.dealer_assigned_at));

/**
 * List this dealer's open WhatsApp drafts — leads created over WhatsApp that
 * have NOT yet been pushed to the admin KYC queue (the WhatsApp "submitted"
 * marker, see ensureAdminKycQueueEntry). Newest first, capped to `limit`
 * (WhatsApp interactive lists allow ≤10 rows).
 */
export async function listDealerDrafts(
  dealerCode: string,
  limit = 10,
  // E-277 — when a SALESPERSON is driving the console, narrow to leads they
  // created. The dealer passes undefined and sees the whole dealership.
  salespersonId?: string,
  // 23 Nov — hide files waiting for the iTarang House dealer check. True for
  // the real dealer; false when an iTarang operator drives this dealer's
  // console (they made the file and must be able to finish it).
  hideDealerCheckHolds = false,
): Promise<DealerDraft[]> {
  // Lead ids already submitted for KYC review — excluded from the draft list.
  const submitted = await db
    .selectDistinct({ leadId: adminVerificationQueue.lead_id })
    .from(adminVerificationQueue)
    .where(isNotNull(adminVerificationQueue.lead_id));
  const submittedIds = submitted
    .map((r) => r.leadId)
    .filter((id): id is string => !!id);

  const conds = [
    eq(leads.dealer_id, dealerCode),
    // ID 33 — plus web leads iTarang pushed to this dealer.
    inConsoleScope(),
    // E-285 — the dealer deleted it from their dashboard; "My Leads" is the
    // same list over WhatsApp, so it must not offer the lead back to them.
    isNull(leads.deleted_by_dealer_at),
    or(
      isNull(leads.kyc_status),
      inArray(leads.kyc_status, DRAFT_KYC_STATUSES),
      and(
        isNotNull(leads.dealer_assigned_at),
        inArray(leads.kyc_status, PUSHED_DRAFT_KYC_STATUSES),
      ),
    ),
  ];
  if (salespersonId) {
    conds.push(eq(leads.salesperson_id, salespersonId));
  }
  if (hideDealerCheckHolds) conds.push(visibleToDealerSql());
  if (submittedIds.length) {
    // notInArray → `leads.id not in ($1, …)`. (A hand-rolled `sql\`... <> all()\``
    // splats the JS array into a tuple `all(($1,$2,…))`, which Postgres rejects
    // because ALL requires an array, not a parenthesized list.)
    conds.push(notInArray(leads.id, submittedIds));
  }

  const rows = await db
    .select({
      id: leads.id,
      ownerName: leads.owner_name,
      fullName: leads.full_name,
      ownerContact: leads.owner_contact,
      mobile: leads.mobile,
      interest: leads.interest_level,
      paymentMethod: leads.payment_method,
      updatedAt: leads.updated_at,
      vehicleRc: leads.vehicle_rc,
      productTypeId: leads.product_type_id,
    })
    .from(leads)
    .where(and(...conds))
    .orderBy(desc(leads.updated_at))
    .limit(limit);

  return rows.map(toDealerDraft);
}

type DraftRow = {
  id: string;
  ownerName: string | null;
  fullName: string | null;
  ownerContact: string | null;
  mobile: string | null;
  interest: string | null;
  paymentMethod: string | null;
  updatedAt: Date | null;
  vehicleRc: string | null;
  productTypeId: string | null;
};

function toDealerDraft(r: DraftRow): DealerDraft {
  const realName =
    (r.ownerName && r.ownerName !== PENDING_CUSTOMER_NAME ? r.ownerName : null) ||
    r.fullName ||
    null;
  return {
    leadId: r.id,
    customerName: realName ?? "Customer",
    mobile: r.mobile || r.ownerContact || "—",
    interest: (r.interest as InterestLevel | null) ?? null,
    paymentMethod: (r.paymentMethod as PaymentMethod | null) ?? null,
    updatedAt: r.updatedAt ?? null,
    hasName: !!realName,
    vehicleRc: r.vehicleRc ?? null,
    productTagged: !!r.productTypeId,
  };
}

/** Load one draft by id, scoped to the dealer so a dealer can only resume their
 *  own leads. Returns null if not found / not theirs / already submitted. */
export async function getDealerDraft(
  dealerCode: string,
  leadId: string,
  salespersonId?: string,
): Promise<DealerDraft | null> {
  const row = await loadDealerLeadRow(dealerCode, leadId, salespersonId);
  if (!row) return null;
  if (!isOpenDraftStatus(row.kycStatus, row.pushed)) return null;
  return toDealerDraft(row);
}

/**
 * Same shape as getDealerDraft but WITHOUT the "still a draft" filter — for a
 * lead that has already been submitted and is parked mid-journey (co-borrower,
 * lender pick, offers, dispatch). Save Drafts needs a name and mobile for the
 * row; the resume position comes from the parked session snapshot, not the DB.
 * Still scoped to the dealer.
 */
export async function getDealerLeadSummary(
  dealerCode: string,
  leadId: string,
  salespersonId?: string,
): Promise<DealerDraft | null> {
  const row = await loadDealerLeadRow(dealerCode, leadId, salespersonId);
  return row ? toDealerDraft(row) : null;
}

async function loadDealerLeadRow(
  dealerCode: string,
  leadId: string,
  // E-277 — salesperson scope: only leads they created. Undefined = dealer,
  // whole dealership.
  salespersonId?: string,
): Promise<(DraftRow & { kycStatus: string | null; pushed: boolean }) | null> {
  const [row] = await db
    .select({
      id: leads.id,
      ownerName: leads.owner_name,
      fullName: leads.full_name,
      ownerContact: leads.owner_contact,
      mobile: leads.mobile,
      interest: leads.interest_level,
      paymentMethod: leads.payment_method,
      updatedAt: leads.updated_at,
      vehicleRc: leads.vehicle_rc,
      productTypeId: leads.product_type_id,
      kycStatus: leads.kyc_status,
      // ID 33 — pushed to this dealer from the web (see PUSHED_DRAFT_KYC_STATUSES).
      pushed: sql<boolean>`${leads.dealer_assigned_at} IS NOT NULL`,
    })
    .from(leads)
    .where(
      and(
        eq(leads.id, leadId),
        eq(leads.dealer_id, dealerCode),
        ...(salespersonId ? [eq(leads.salesperson_id, salespersonId)] : []),
      ),
    )
    .limit(1);
  return row ?? null;
}

// ── Dealer console: team leads (E-278) ───────────────────────────────────────

/** A dealership WhatsApp lead with its E-277 creator attribution, for the
 *  dealer-only "Team Leads" / "History" pickers. */
export interface TeamLeadListItem extends DealerDraft {
  /** dealer_salespersons.id — null when the dealer created it themselves. */
  salespersonId: string | null;
  /** Creator's display name (survives via the join; null = the dealer). */
  salespersonName: string | null;
  kycStatus: string | null;
}

/**
 * The dealership's WhatsApp leads with creator attribution, newest activity
 * first. Default scope is TEAM leads only (salesperson_id set) — the Team
 * Leads picker; `includeOwn` widens to the dealer's own leads too — the
 * History picker. Deliberately no kyc_status filter: the dealer may take over
 * (or inspect) a lead at any stage, pre- or post-submit.
 */
export async function listTeamLeads(
  dealerCode: string,
  opts: { includeOwn?: boolean; limit?: number } = {},
): Promise<TeamLeadListItem[]> {
  const conds = [
    eq(leads.dealer_id, dealerCode),
    // ID 33 — History (includeOwn) also shows web leads iTarang pushed here.
    inConsoleScope(),
    // 23 Nov — not until iTarang House approves this dealer (dealer-only list).
    visibleToDealerSql(),
  ];
  if (!opts.includeOwn) conds.push(isNotNull(leads.salesperson_id));

  const rows = await db
    .select({
      id: leads.id,
      ownerName: leads.owner_name,
      fullName: leads.full_name,
      ownerContact: leads.owner_contact,
      mobile: leads.mobile,
      interest: leads.interest_level,
      paymentMethod: leads.payment_method,
      updatedAt: leads.updated_at,
      vehicleRc: leads.vehicle_rc,
      productTypeId: leads.product_type_id,
      kycStatus: leads.kyc_status,
      salespersonId: leads.salesperson_id,
      salespersonName: dealerSalespersons.display_name,
    })
    .from(leads)
    .leftJoin(dealerSalespersons, eq(dealerSalespersons.id, leads.salesperson_id))
    .where(and(...conds))
    .orderBy(desc(leads.updated_at))
    .limit(opts.limit ?? 30);

  return rows.map((r) => ({
    ...toDealerDraft(r),
    salespersonId: r.salespersonId ?? null,
    salespersonName: r.salespersonName ?? null,
    kycStatus: r.kycStatus ?? null,
  }));
}

// ── Dealer console: inventory ────────────────────────────────────────────────

export interface DealerStockRow {
  label: string;
  category: string;
  available: number;
}

export interface DealerStockSummary {
  rows: DealerStockRow[];
  totalAvailable: number;
}

// Serialized inventory statuses that count as on-hand available stock. Mirrors
// getInventorySummary()/the dealer inventory route so the numbers agree.
const AVAILABLE_STATUSES = ["available", "transferred_in"];

/** A pickable product for the WhatsApp lead "Product details" step — one row
 *  per distinct product the dealer has available stock of, with the catalogue
 *  ids needed to populate the lead the same way the web form does. */
export interface DealerProductOption {
  productId: string;
  categoryId: string;
  name: string;
  assetType: string | null;
  available: number;
}

/**
 * Products the dealer has AVAILABLE serialized stock of (battery / charger),
 * grouped by product, with the catalogue ids. Used to build the WhatsApp
 * "pick a product" list and write product_type_id / product_category_id /
 * asset_type / asset_model onto the lead — matching the web Step-1 product cascade.
 */
export async function getDealerProductOptions(
  dealerCode: string,
): Promise<DealerProductOption[]> {
  const rows = await db
    .select({
      productId: products.id,
      categoryId: products.category_id,
      name: products.name,
      assetType: products.asset_type,
      available: sql<number>`count(*)::int`,
    })
    .from(inventory)
    .innerJoin(products, eq(inventory.product_id, products.id))
    .where(
      and(
        eq(inventory.dealer_id, dealerCode),
        inArray(inventory.status, AVAILABLE_STATUSES),
        sql`${inventory.inventory_type} is distinct from 'paraphernalia_lot'`,
      ),
    )
    .groupBy(products.id, products.category_id, products.name, products.asset_type)
    .orderBy(sql`count(*) desc`);
  return rows.filter((r) => r.available > 0);
}

/** Write the chosen product onto the lead (mirrors the web Step-1 product fields). */
export async function setLeadProduct(
  leadId: string,
  option: {
    productId: string;
    categoryId: string;
    name: string;
    assetType: string | null;
  },
): Promise<void> {
  await db
    .update(leads)
    .set({
      product_type_id: option.productId,
      product_category_id: option.categoryId,
      asset_type: option.assetType ?? null,
      asset_model: option.name,
      updated_at: new Date(),
    })
    .where(eq(leads.id, leadId));
}

/**
 * Per-product AVAILABLE stock for a dealer, for the WhatsApp "Inventory" view.
 * Serialized batteries/chargers are counted one-per-`inventory` row (excluding
 * paraphernalia_lot invoice receipts); paraphernalia comes from the
 * paraphernalia_stock ledger's available_qty. Empty/zero products are omitted.
 */
export async function getDealerAvailableStock(
  dealerCode: string,
): Promise<DealerStockSummary> {
  const rows: DealerStockRow[] = [];

  // Serialized stock (battery / charger), grouped by product/model.
  const serial = await db
    .select({
      label: sql<string>`coalesce(${products.name}, ${inventory.model_type}, 'Unnamed product')`,
      category: sql<string>`coalesce(${inventory.asset_type}, ${inventory.asset_category}, 'Other')`,
      available: sql<number>`count(*)::int`,
    })
    .from(inventory)
    .leftJoin(products, eq(inventory.product_id, products.id))
    .where(
      and(
        eq(inventory.dealer_id, dealerCode),
        inArray(inventory.status, AVAILABLE_STATUSES),
        sql`${inventory.inventory_type} is distinct from 'paraphernalia_lot'`,
      ),
    )
    .groupBy(
      sql`coalesce(${products.name}, ${inventory.model_type}, 'Unnamed product')`,
      sql`coalesce(${inventory.asset_type}, ${inventory.asset_category}, 'Other')`,
    );
  for (const r of serial) {
    if (r.available > 0) {
      rows.push({ label: r.label, category: r.category, available: r.available });
    }
  }

  // Paraphernalia stock from its ledger.
  const para = await db
    .select({
      label: paraphernaliaStock.item_label,
      available: sql<number>`coalesce(sum(${paraphernaliaStock.available_qty}), 0)::int`,
    })
    .from(paraphernaliaStock)
    .where(eq(paraphernaliaStock.dealer_id, dealerCode))
    .groupBy(paraphernaliaStock.item_label);
  for (const r of para) {
    if (r.available > 0) {
      rows.push({
        label: r.label ?? "Paraphernalia",
        category: "Paraphernalia",
        available: r.available,
      });
    }
  }

  rows.sort((a, b) => b.available - a.available);
  const totalAvailable = rows.reduce((sum, r) => sum + r.available, 0);
  return { rows, totalAvailable };
}

/** Load the onboarding application a WhatsApp session is linked to. */
export async function loadApplication(
  applicationId: string | null,
): Promise<Application | null> {
  if (!applicationId) return null;
  const [row] = await db
    .select()
    .from(dealerOnboardingApplications)
    .where(eq(dealerOnboardingApplications.id, applicationId))
    .limit(1);
  return row ?? null;
}
