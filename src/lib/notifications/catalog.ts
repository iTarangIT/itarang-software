/**
 * CRM-wide notification taxonomy — the ONE place that maps a stored
 * `notifications.type` to its category, priority, whether it deserves an email,
 * and (as a fallback) the page it opens for a given portal role.
 *
 * Sibling of `@/lib/buyback/notification-meta`, which owns the same three
 * questions for `buyback.*` types only. This module DELEGATES every buyback type
 * to that module rather than restating it — one taxonomy per domain, no second
 * copy to drift. Everything non-buyback is mapped here.
 *
 * WHY DERIVE INSTEAD OF STORING COLUMNS (same reasoning as notification-meta):
 * `type` already encodes the event, so category/priority/email are pure
 * functions of it. Deriving avoids a migration and a backfill of the ~1000
 * existing rows, and a newly-added type gets a sensible default (System, in-app
 * only) the moment it exists.
 *
 * WHY linkFor IS ONLY A FALLBACK. `emit()` writes a per-recipient `data.href`,
 * because one event lands in three portals on three different pages. The bell
 * prefers that href. linkFor exists for rows written before this module (and for
 * any emitter that forgets), so the bell is never a dead click.
 *
 * Pure and framework-free on purpose — no DB, no React. Both the API route and
 * the client import it.
 */

import {
  CATEGORIES as BUYBACK_CATEGORIES,
  categorize as buybackCategorize,
  linkFor as buybackLinkFor,
  priorityOf as buybackPriorityOf,
  typeFilterForCategory as buybackTypeFilter,
  type NotificationCategory as BuybackCategory,
  type NotificationPriority,
  type NotificationRole,
} from "@/lib/buyback/notification-meta";

export type { NotificationPriority, NotificationRole };

export type NotificationCategory =
  | BuybackCategory
  | "Leads"
  | "KYC & Consent"
  | "NBFC Requests"
  | "Loan & Sanction"
  | "Field Investigation"
  | "Video KYC"
  | "E-NACH"
  | "Agreements"
  | "Product & Dispatch"
  | "Onboarding"
  | "Inventory"
  | "Auctions"
  | "Scrap Sales"
  // [E-270] The NBFC ⇄ iTarang workshop loop: a batch sent, a timeline
  // proposed, trucks both ways, receipts. Its own category — it is neither an
  // auction nor a sale, and muting one must never silence the other.
  | "Refurbishment"
  // [E-262/E-263] The physical collection leg — dispatching an agent, what they
  // found at the door, and standing them down. Its own category rather than a
  // corner of "Auctions": an auction is where a recovered battery ends up, not
  // what happens on somebody's doorstep.
  | "Recovery"
  // [E-307] Leads handed over by Ecofy (sandbox-ecofy.itarang.com) and worked
  // by the Sales Head, ASMs and ISRs through the Ecofy API. Its own category:
  // a separate pipeline with its own stages (S1–S8), not a dealer lead.
  | "Ecofy"
  // Item 3 (14 Oct 2026) — monthly sales targets: CEO → Sales Head → member.
  | "Targets"
  | "Escalations";

/** Ordered exactly as the filter bar should list them. "System" stays last. */
export const CATEGORIES: NotificationCategory[] = [
  "Leads",
  "Onboarding",
  "KYC & Consent",
  "NBFC Requests",
  "Field Investigation",
  "Video KYC",
  "E-NACH",
  "Agreements",
  "Loan & Sanction",
  "Product & Dispatch",
  "Inventory",
  "Auctions",
  "Scrap Sales",
  // Collection happens before the workshop, which happens before the resale.
  //
  // "Recovery" was declared in NotificationCategory by E-262/E-263 and mapped by
  // CATEGORY_BY_TYPE, but never added to THIS list — and typeGroups() builds the
  // screen from `CATEGORIES.filter(c => byCategory.has(c))`, so the four
  // recovery.* types were silently dropped from the settings UI and could not be
  // governed on either channel. The registry test caught it as a mismatch
  // between typeGroups() and allGovernableTypes().
  "Recovery",
  "Refurbishment",
  "Ecofy",
  "Targets",
  "Escalations",
  // Buyback's own categories, minus the "System" catch-all it shares with us.
  ...BUYBACK_CATEGORIES.filter((c) => c !== "System"),
  "System",
];

const isBuyback = (type: string) => type.startsWith("buyback.");

/**
 * type → category for everything that is not `buyback.*`.
 *
 * Both naming generations are listed on purpose. New emitters use
 * `<domain>.<event>`; the legacy flat types (`kyc_rejected`, `loan_sanctioned`,
 * …) were already in the table before this module existed and are mapped so no
 * backfill is needed. NOTE `notifications.type` is varchar(50) — keep new type
 * strings under 50 characters.
 */
// Exported so src/lib/notifications/registry.ts can DERIVE the admin
// Notification Access screen's type list from this map instead of restating it.
// A type added here shows up on that screen automatically; the registry's test
// fails loudly if it has no human label yet.
export const CATEGORY_BY_TYPE: Record<string, NotificationCategory> = {
  // --- Leads ---
  "lead.created": "Leads",
  "lead.assigned": "Leads",
  // A lead handed to an ASM — the bell opens it on /asm/lead/[id].
  "lead.transferred_to_asm": "Leads",
  // A lead reassigned to this person — the bell opens it on their page.
  "lead.reassigned_to_you": "Leads",
  // ID 179 — the rep a manager moved a lead away from (reassign or transfer).
  "lead.moved_away": "Leads",
  // ID 214 — the dealer's onboarding was submitted on your lead (now Won).
  "lead.onboarding_submitted": "Leads",
  // ID 221 — a team member's lead was given to someone else, to their manager.
  "lead.team_lead_moved": "Leads",
  "lead.reactivated": "Leads",
  "lead.visit_update": "Leads",
  "lead.deal_card_changed": "Leads",
  "lead.discarded": "Leads",
  "lead.closed": "Leads",
  "lead.qualified": "Leads",
  // AI dialer review — a dealer asked an AI call for a callback from sales.
  "lead.callback_requested": "Leads",
  // D8 — the callback loop: assigned to an ISR with the brief, reminded 15 min
  // before, escalated 30 min overdue (src/lib/ai-dialer/callbackLoop.ts).
  "lead.callback_assigned": "Leads",
  "lead.callback_reminder": "Leads",
  "lead.callback_overdue": "Leads",
  // D1 (E-360) — the carrier refused 10 AI-dialer calls in a row; campaign paused.
  "dialer.campaign_paused": "Leads",
  // ID 81 — a dealer we already hold arrived again through one of the doors.
  "lead.reinquiry": "Leads",
  // 14 Oct — a customer file pushed between the iTarang house dealer and a dealer.
  "lead.pushed_to_dealer": "Leads",
  // E-390 — iTarang Admin dealer-assignment check (Battery Pool diagram 1).
  "lead.dealer_check_pending": "Leads",
  "lead.dealer_check_approved": "Leads",
  "lead.dealer_check_rejected": "Leads",
  // E-402 — someone asked for a lead another person owns (from the PJP plan);
  // the owner / Sales Head / Partner / CEO approve or decline from the bell.
  "lead.transfer_requested": "Leads",
  "lead.transfer_approved": "Leads",
  "lead.transfer_declined": "Leads",
  // E-403 — the ASM submitted the week's dealer plan (PJP); the manager /
  // Sales Head approve or send it back; the ASM hears the decision.
  "pjp.week_submitted": "Leads",
  "pjp.week_approved": "Leads",
  "pjp.week_sent_back": "Leads",
  // E-391 — the file went to an NBFC automatically by a routing rule.
  "lead.auto_routed": "Leads",
  "lead.dealer_progress": "Leads",
  // ID 33 / 183 (16 Oct) — the dealer a file was moved away from; iTarang
  // worked the dealer's file for him ("Done by <name> for <dealer>").
  "lead.pushed_away": "Leads",
  "lead.acted_for_dealer": "Leads",
  // ID 183 — a dealer asked iTarang to help on one of his files.
  "lead.assist_requested": "Leads",
  // ID 83 — a NeoDove agent called the owner's lead after their "Call now".
  "lead.called_on_behalf": "Leads",
  // ID 75.2 — a one-off "System correction" telling an owner which of their
  // leads' commercials stages were recomputed from quote events.
  "lead.system_correction": "Leads",
  // Store R-15 — a "Buy on finance" enquiry forwarded by the online store.
  "lead.online_store_finance": "Leads",
  // E-242 — filed under Leads, not Inventory, because the recipient is the rep
  // or sales manager working the lead and the action is "review and send this
  // to your dealer". The OEM price types sit under Inventory for the mirror
  // reason: there the recipient maintains the catalogue.
  "quote.approved": "Leads",
  "quote.dealer_decision": "Leads",
  // E-256 — a quote landed in the CEO pending queue. Same Leads filing as its
  // siblings: the recipient acts on a deal, not on the catalogue.
  "quote.pending_approval": "Leads",
  // ID 135 — the CEO rejected a quote; the owner must revise or talk to the dealer.
  "quote.rejected": "Leads",

  // --- Sales targets (item 3, src/lib/targets/service.ts) ---
  "targets.review_requested": "Targets",
  "targets.sent": "Targets",
  "targets.rejected": "Targets",
  "targets.accepted": "Targets",
  // ID 189 — the member's "Ask for correction" (replaces reject).
  "targets.correction_requested": "Targets",
  // ID 189 (16 Oct) — the CEO removed a target the member or Sales Head had.
  "targets.removed": "Targets",
  // 23 Dec 2026 — an incentive given to a Trontek executive for a month's targets.
  "targets.reward": "Targets",

  // --- Dealer onboarding (portal + WhatsApp) ---
  "onboarding.chat_started": "Onboarding",
  "onboarding.docs_uploaded": "Onboarding",
  "onboarding.submitted": "Onboarding",
  "onboarding.bank_changed": "Onboarding",
  "onboarding.agreement_initiated": "Onboarding",
  "onboarding.agreement_signed": "Onboarding",
  // E-318 — a manually uploaded agreement did not verify and waits for a
  // second approver; then that person's decision, back to the uploader.
  "onboarding.agreement_approval_requested": "Onboarding",
  "onboarding.agreement_approval_decided": "Onboarding",
  "onboarding.approved": "Onboarding",
  "onboarding.rejected": "Onboarding",
  "onboarding.correction_requested": "Onboarding",
  dealer_onboarding_submitted: "Onboarding",
  // Emitted by /api/inside-sales/lead/[id]/mark-converted via notifyRoles, and
  // unmapped until E-231 — so it fell into "System" in the bell's filter bar
  // and, worse, was invisible to the admin Notification Access screen. Mapped
  // here so it is both filed correctly and governable.
  onboarding_initiated: "Onboarding",
  // ID 74.7: an approved onboarding whose lead could NOT be moved to Converted.
  lead_conversion_failed: "Onboarding",

  // --- KYC & consent ---
  "kyc.submitted": "KYC & Consent",
  "kyc.verified": "KYC & Consent",
  "kyc.rejected": "KYC & Consent",
  "kyc.docs_requested": "KYC & Consent",
  "kyc.coborrower_requested": "KYC & Consent",
  "kyc.docs_shared": "KYC & Consent",
  "kyc.final_decision": "KYC & Consent",
  "kyc.auto_approved": "KYC & Consent",
  "consent.sent": "KYC & Consent",
  "consent.signed": "KYC & Consent",
  "consent.verified": "KYC & Consent",
  kyc_verification_submitted: "KYC & Consent",
  kyc_docs_requested: "KYC & Consent",
  kyc_rejected: "KYC & Consent",
  kyc_accepted: "KYC & Consent",
  kyc_approved_final: "KYC & Consent",
  kyc_rejected_final: "KYC & Consent",
  step_3_cleared: "KYC & Consent",
  step_3_dealer_action_required: "KYC & Consent",

  // --- The NBFC ⇄ Admin ⇄ Dealer request loop ---
  nbfc_doc_request: "NBFC Requests",
  "nbfc.request_raised": "NBFC Requests",
  "nbfc.request_forwarded": "NBFC Requests",
  "nbfc.request_pushed": "NBFC Requests",
  "nbfc.request_declined": "NBFC Requests",
  // E-257 — the SLA sweep's own events (admin FYI / failure call-to-action).
  "nbfc.request_auto_forwarded": "NBFC Requests",
  "nbfc.request_auto_pushed": "NBFC Requests",
  "nbfc.doc_uploaded": "NBFC Requests",
  // E-240 — the direct NBFC ⇄ dealer channel.
  "nbfc.doc_req_direct": "NBFC Requests",
  "nbfc.doc_req_reply": "NBFC Requests",
  "nbfc.doc_verified": "NBFC Requests",
  "nbfc.doc_rejected": "NBFC Requests",
  "nbfc.verdict_raised": "NBFC Requests",
  "nbfc.verdict_responded": "NBFC Requests",
  // NBFC parent/child CIBIL review (E-387) - credit verifier <-> approver.
  "nbfc.cibil_submitted": "NBFC Requests",
  "nbfc.cibil_approved": "NBFC Requests",
  "nbfc.cibil_rejected": "NBFC Requests",
  "nbfc.cibil_reminder": "NBFC Requests",
  // E-389 — approve with conditions / documents asked before the CIBIL decision.
  "nbfc.cibil_approved_conditions": "NBFC Requests",
  "nbfc.cibil_docs_requested": "NBFC Requests",
  "nbfc.cibil_docs_returned": "NBFC Requests",
  // 23 Nov 2026 — a new file lands with the NBFC's credit verifier.
  "nbfc.cibil_file_assigned": "NBFC Requests",
  // 23 Nov 2026 — part of a document request arrived (batches).
  "nbfc.doc_batch_received": "NBFC Requests",
  // 23 Nov 2026 — credit check approved (iTarang + dealer milestone).
  "nbfc.credit_approved": "NBFC Requests",
  // 23 Nov 2026 — an NBFC-rejected file resumed (same / other lender, or new case).
  "lead.resumed": "Loan & Sanction",
  // Emitted by /api/admin/nbfc-requests/verdicts/[verdictId]/forward. Same
  // story as onboarding_initiated above — real, emitted, and unmapped until
  // E-231.r
  nbfc_verdict_forwarded: "NBFC Requests",
  // The flat predecessor of `nbfc.request_forwarded`. No emitter left in src/,
  // but 2 live rows on database-2 (prod) — found by running
  // verify:notifications against PROD, which is the only place they exist;
  // database-1 has none, so the sandbox run reported the registry clean. Mapped
  // for the same reason as ops_alert: the bells already written should file
  // correctly and stay muteable.
  nbfc_doc_request_forwarded: "NBFC Requests",

  // --- Field investigation ---
  "fi.requested": "Field Investigation",
  "fi.assigned": "Field Investigation",
  "fi.submitted": "Field Investigation",
  "fi.reviewed": "Field Investigation",
  "fi.reinspection": "Field Investigation",

  // --- Video KYC ---
  "vkyc.initiated": "Video KYC",
  "vkyc.captured": "Video KYC",
  "vkyc.approved": "Video KYC",
  "vkyc.rejected": "Video KYC",

  // --- E-NACH ---
  "enach.registered": "E-NACH",
  "enach.confirmed": "E-NACH",
  "enach.failed": "E-NACH",
  "enach.waived": "E-NACH",

  // --- Loan agreement ---
  "agreement.initiated": "Agreements",
  "agreement.signed": "Agreements",
  "agreement.recorded": "Agreements",

  // --- Loan & sanction ---
  "loan.offer_submitted": "Loan & Sanction",
  // E-238 — the dealer<->NBFC negotiation over a firm offer.
  "loan.offer_negotiated": "Loan & Sanction",
  "loan.offer_fixed": "Loan & Sanction",
  // E-245 — the dealer ended the conversation with one lender, then routed the
  // lead to another.
  "loan.offer_closed": "Loan & Sanction",
  "loan.lead_rerouted": "Loan & Sanction",
  // E-275 — NBFC rejected the whole file; admin recall / resubmit.
  "nbfc.application_rejected": "Loan & Sanction",
  "loan.rejected_by_nbfc": "Loan & Sanction",
  "lead.recalled": "Loan & Sanction",
  "lead.resubmitted": "Loan & Sanction",
  // 27 Nov — no routing rule / scheme fits; the Sales Head must pick the lender.
  "lead.manual_selection_needed": "Loan & Sanction",
  "loan.winner_selected": "Loan & Sanction",
  "loan.not_selected": "Loan & Sanction",
  "loan.sanctioned": "Loan & Sanction",
  "loan.rejected": "Loan & Sanction",
  "loan.disbursed": "Loan & Sanction",
  // E-298 — dealer confirms the disbursal actually reached their account.
  "loan.payment_pending": "Loan & Sanction",
  "loan.payment_received": "Loan & Sanction",
  "loan.payment_not_received": "Loan & Sanction",
  // E-399 — post-sanction documents (installation photos, invoice).
  "loan.post_sanction_docs_requested": "Loan & Sanction",
  "loan.post_sanction_docs_uploaded": "Loan & Sanction",
  loan_sanctioned: "Loan & Sanction",
  loan_rejected: "Loan & Sanction",

  // --- Product selection, dispatch, delivery ---
  "product.submitted": "Product & Dispatch",
  "product.approved": "Product & Dispatch",
  "product.rejected": "Product & Dispatch",
  "product.docs_uploaded": "Product & Dispatch",
  "product.cash_sale": "Product & Dispatch",
  "product.dispatched": "Product & Dispatch",
  "product.delivered": "Product & Dispatch",
  product_selection_submitted: "Product & Dispatch",
  cash_sale_confirmed: "Product & Dispatch",
  dispatch_confirmed: "Product & Dispatch",
  delivery_confirmed: "Product & Dispatch",

  // --- Inventory ---
  inventory_assigned: "Inventory",
  inventory_transfer_incoming: "Inventory",
  inventory_transfer_acknowledged: "Inventory",
  // ID 174 — a new battery invoice whose serials must be uploaded to the
  // buyer dealer's stock, and the same task still open after 2 working days.
  "stock_upload.task_created": "Inventory",
  "stock_upload.task_overdue": "Inventory",
  // E-230 — the OEM price register. Filed under Inventory rather than System
  // because the thing being nagged about is a product's price, and the person
  // who fixes it goes to the same place they maintain models.
  "oem.price_expiring": "Inventory",
  "oem.price_missing": "Inventory",

  // --- Battery auctions (E-234) ---
  // Its own category rather than a corner of Inventory: the recipient is a
  // DEALER outside the company, the clock is minutes not days, and an admin
  // muting "Inventory" for the Dealer Portal must not accidentally silence a
  // live bidding war.
  "auction.lot_published": "Auctions",
  "auction.outbid": "Auctions",
  "auction.ending_soon": "Auctions",
  "auction.won": "Auctions",
  "auction.lost": "Auctions",
  "auction.paused": "Auctions",
  "auction.resumed": "Auctions",

  // [E-262/E-263] Battery recovery — the physical collection leg. These go to
  // the NBFC that owns the loan, which is the party waiting on the answer.
  "recovery.assigned": "Recovery",
  "recovery.visit": "Recovery",
  "recovery.collected": "Recovery",
  "recovery.cancelled": "Recovery",
  "auction.cancelled": "Auctions",

  // --- Scrap sales (E-258) ---
  // NOT filed under Auctions. An auction is a dealer bidding in public against
  // a clock; a scrap consignment is a private two-party negotiation between one
  // NBFC and iTarang, ending in a payout rather than a settlement. Muting one
  // must never silence the other.
  "scrap.consignment_submitted": "Scrap Sales",
  "scrap.offer_countered": "Scrap Sales",
  "scrap.deal_agreed": "Scrap Sales",
  "scrap.consignment_closed": "Scrap Sales",
  "scrap.payment_settled": "Scrap Sales",

  // --- Refurbishment lots (E-270) ---
  "refurb.lot_requested": "Refurbishment",
  "refurb.lot_proposed": "Refurbishment",
  "refurb.lot_countered": "Refurbishment",
  "refurb.lot_agreed": "Refurbishment",
  "refurb.lot_cancelled": "Refurbishment",
  "refurb.lot_dispatched": "Refurbishment",
  "refurb.lot_received": "Refurbishment",
  "refurb.work_started": "Refurbishment",
  "refurb.lot_completed": "Refurbishment",
  "refurb.lot_message": "Refurbishment",
  // [E-271] money, pickup, arrival, quote revision
  "refurb.advance_due": "Refurbishment",
  "refurb.advance_confirmed": "Refurbishment",
  "refurb.payment_recorded": "Refurbishment",
  "refurb.balance_due": "Refurbishment",
  "refurb.settled": "Refurbishment",
  "refurb.lot_arrived": "Refurbishment",
  // Legacy (v2) — no longer emitted since E-292, kept so stored rows still resolve.
  "refurb.quote_revised": "Refurbishment",
  "refurb.revision_answered": "Refurbishment",
  // [E-292] v3: review, proforma invoice, refurbisher partner, final bill, close
  "refurb.lot_reviewed": "Refurbishment",
  "refurb.pi_sent": "Refurbishment",
  "refurb.pi_accepted": "Refurbishment",
  "refurb.lot_assigned": "Refurbishment",
  "refurb.lot_costed": "Refurbishment",
  "refurb.final_bill": "Refurbishment",
  "refurb.lot_closed": "Refurbishment",
  "refurb.redeploy_requested": "Refurbishment",

  // --- Vendor & NBFC ops ---
  "vendor.registered": "Onboarding",
  "nbfc.dual_approval": "System",
  "nbfc.wallet_low": "System",
  // ID 130 — a webhook or cron route is missing its secret (security/configAlert.ts).
  "security.secret_missing": "System",
  // ID 171 — no new invoice read for N working days (sales/invoiceFreshness.ts).
  "invoices.stale": "System",
  // A32 — NeoDove calls by an agent not linked to a CRM user (neodove/agentAlert.ts).
  "neodove.agent_unmapped": "System",
  // 14 Dec — battery quiet > 24 h, hourly (iot/offline-alert.ts). Email goes to a fixed list, not per role.
  "iot.battery_offline": "System",
  // 141 live rows on sandbox and NO emitter anywhere in src/ — found by
  // `npm run verify:notifications`. Mapped rather than left unmapped so the
  // rows already in people's bells file correctly and the type is governable
  // from the E-231 screen if whatever wrote them ever runs again.
  ops_alert: "System",
  // NOTE `oem.price_missing` was briefly mapped here too, as a second System
  // entry, because a verify:notifications run found 5 live rows on database-1
  // and no emitter in src/. E-230 landed the emitter on main in the same window
  // (events.ts oemPriceMissing) and filed it under Inventory, above — which is
  // the right home now that a human is being asked to go and fix a price. The
  // duplicate key silently won at runtime and would have mis-filed it; removed.

  // --- Ecofy workspace (E-307) — emitted from src/lib/ecofy/notify.ts ---
  "ecofy.lead_received": "Ecofy",
  "ecofy.lead_assigned": "Ecofy",
  "ecofy.lead_unassigned": "Ecofy",
  "ecofy.stage_changed": "Ecofy",
  "ecofy.lead_returned": "Ecofy",
  "ecofy.lead_closed": "Ecofy",
  "ecofy.lead_reopened": "Ecofy",
  "ecofy.activity_logged": "Ecofy",
  "ecofy.follow_up_due": "Ecofy",
  "ecofy.appointment_updated": "Ecofy",
  "ecofy.appointment_reminder": "Ecofy",
  "ecofy.assessment_updated": "Ecofy",
  "ecofy.eligibility_requested": "Ecofy",
  "ecofy.eligibility_decided": "Ecofy",
  "ecofy.quote_updated": "Ecofy",
  "ecofy.offer_sent": "Ecofy",
  "ecofy.file_locked": "Ecofy",
  "ecofy.financing_updated": "Ecofy",
  "ecofy.installation_updated": "Ecofy",
  "ecofy.withdrawal_requested": "Ecofy",
  "ecofy.withdrawal_decided": "Ecofy",
  "ecofy.document_updated": "Ecofy",
  "ecofy.sync_failed": "Ecofy",

  // --- Escalations / internal ---
  escalation_raised: "Escalations",
  escalation_resolved: "Escalations",
  "escalation.raised": "Escalations",
  "escalation.resolved": "Escalations",
  "escalation.ceo_input": "Escalations",
};

/** Something went wrong or a decision is blocked — surfaced red. */
const CRITICAL = new Set([
  // D1 (E-360) — the AI dialer stopped itself; nothing dials until someone acts.
  "dialer.campaign_paused",
  "kyc.rejected",
  "kyc_rejected",
  "kyc_rejected_final",
  "loan.rejected",
  "loan_rejected",
  // E-275 — a lender walked away from the file; both the admin (forward it)
  // and the dealer (pick another NBFC) must act today.
  "nbfc.application_rejected",
  "loan.rejected_by_nbfc",
  "onboarding.rejected",
  "nbfc.doc_rejected",
  "vkyc.rejected",
  "nbfc.cibil_rejected",
  "enach.failed",
  // E-298 — money the dealer was promised is missing; admin + lender act today.
  "loan.payment_not_received",
  // E-307 — the CRM and Ecofy disagree about a lead until someone looks.
  "ecofy.sync_failed",
  "escalation_raised",
  "escalation.raised",
  // ID 130 — a protection is open (or a job refused) until someone sets an env var.
  "security.secret_missing",
]);

/** Waiting on the recipient to act — surfaced amber. */
const WARNING = new Set([
  "lead.callback_overdue",
  // 14 Oct — a file iTarang pushed is waiting on the dealer to continue it.
  "lead.pushed_to_dealer",
  "lead.dealer_check_pending",
  // Store R-15 — the customer is waiting for a call and the file for a dealer.
  "lead.online_store_finance",
  // ID 171 — someone has to drop the invoices into Drive / import the register.
  "invoices.stale",
  "recovery.visit",
  "recovery.collected",
  "kyc.docs_requested",
  "kyc_docs_requested",
  "kyc.coborrower_requested",
  "step_3_dealer_action_required",
  "onboarding.correction_requested",
  // E-318 — the agreement stays incomplete until the recipient decides.
  "onboarding.agreement_approval_requested",
  "nbfc.request_raised",
  "nbfc.request_forwarded",
  "nbfc.doc_uploaded",
  // E-240 — a direct lender request is the dealer sitting still until they answer.
  "nbfc.doc_req_direct",
  "nbfc.verdict_raised",
  "fi.requested",
  "nbfc.cibil_submitted",
  "nbfc.cibil_reminder",
  "nbfc.cibil_docs_requested",
  "nbfc.cibil_docs_returned",
  "nbfc.cibil_file_assigned",
  "fi.assigned",
  "fi.reinspection",
  "vkyc.initiated",
  "agreement.initiated",
  "consent.sent",
  "product.submitted",
  "loan.offer_submitted",
  // E-298 — the dealer owes a yes/no on whether the payout arrived.
  "loan.payment_pending",
  // E-238 — a countered offer is a lead sitting still until the NBFC answers,
  // which is the definition of amber here. `loan.offer_fixed` is deliberately
  // NOT amber: it closes an action rather than opening one.
  "loan.offer_negotiated",
  // E-245 — a re-routed lead is an application waiting on a decision that has
  // not been made yet. `loan.offer_closed` is NOT amber: nothing the lender can
  // do about it, same reasoning as `auction.lost`.
  "loan.lead_rerouted",
  // E-275 — a recalled file is paused on the NBFC side until iTarang resubmits;
  // a resubmitted one is waiting on the NBFC's second look.
  "lead.recalled",
  "lead.resubmitted",
  // 27 Nov — the file is parked until the Sales Head picks a lender.
  "lead.manual_selection_needed",
  // E-307 — each is an Ecofy lead waiting on the recipient: a new lead to
  // assign, a lead to call, a follow-up or meeting now due, a withdrawal or an
  // eligibility check awaiting the Sales Head.
  "ecofy.lead_received",
  "ecofy.lead_assigned",
  "ecofy.follow_up_due",
  "ecofy.appointment_reminder",
  "ecofy.eligibility_requested",
  "ecofy.withdrawal_requested",
  "vendor.registered",
  "nbfc.dual_approval",
  "nbfc.wallet_low",
  // E-230 — both are "act before a date", which is exactly amber. A lapsed OEM
  // price is not an error anywhere; it just quietly sends every quote for that
  // model to the CEO, which is why it has to be visible BEFORE it happens.
  "oem.price_expiring",
  "oem.price_missing",
  // E-238 — amber because the case that matters is a DECLINE: the deal is
  // stalling and somebody has to answer it today. An approval riding the same
  // type is good news that can wait, and splitting them into two types to give
  // each its own colour would mean two entries everywhere for one event.
  "quote.dealer_decision",
  // E-256 — a pending quote is a dealer waiting on a number the rep has already
  // committed to; the queue is pull-only, so the amber chip IS the prompt.
  "quote.pending_approval",
  // ID 135 — a refused quote leaves the dealer with nothing to answer; the
  // owner has to act today.
  "quote.rejected",
  // Item 3 — each is a target waiting on the recipient: the Sales Head to
  // review, the member to accept, the managers to answer a reject.
  // `targets.accepted` closes an action and is deliberately not amber.
  "targets.review_requested",
  "targets.sent",
  "targets.rejected",
  "targets.correction_requested",
  // You are no longer winning, and the window is finite — both are "act now or
  // lose it", which is the definition of amber. `auction.lost` is NOT here: by
  // the time it arrives there is nothing left to act on.
  "auction.outbid",
  "auction.ending_soon",
  // E-258 — both are "the other side is waiting on you". A submitted
  // consignment is scrap the NBFC cannot move until iTarang prices it, and a
  // counter is a deal stalling until someone answers. `deal_agreed` and
  // `payment_settled` are deliberately NOT amber: they close an action.
  "scrap.consignment_submitted",
  "scrap.offer_countered",
  // E-270 — each is "the other side is waiting on you": a batch to review, a
  // proposal to answer, a truck to sign for. `agreed`, `work_started` and
  // `completed` close an action and are deliberately not amber.
  "refurb.lot_requested",
  "refurb.lot_proposed",
  "refurb.lot_countered",
  "refurb.lot_dispatched",
  "refurb.lot_received",
  // E-271 — money the NBFC owes, a bank transfer iTarang must confirm, a truck
  // at the gate that needs a receipt, a revised quote that blocks the return.
  "refurb.advance_due",
  "refurb.balance_due",
  "refurb.payment_recorded",
  "refurb.lot_arrived",
  "refurb.quote_revised",
  // E-292 — a PI to accept, a lot for the refurbisher to start, costs for admin
  // to price, a redeploy the NBFC wants help with. `pi_accepted`, `final_bill`
  // and `lot_closed` close an action and are deliberately not amber.
  "refurb.pi_sent",
  "refurb.lot_assigned",
  "refurb.lot_costed",
  "refurb.redeploy_requested",
]);

/**
 * Types that must NOT generate an email — pure FYI, high volume, or already
 * covered by a bespoke email elsewhere. Everything else is email-worthy, which
 * is the safer default for an action-driven CRM: a missed approval costs more
 * than an extra message.
 */
const NO_EMAIL = new Set([
  // Battery offline alert — emailed once to IOT_OFFLINE_ALERT_EMAILS by offline-alert.ts itself.
  "iot.battery_offline",
  // 14 Oct — the house hears every step a dealer takes on a file it pushed;
  // the bell carries it (email can be switched on in Settings).
  "lead.dealer_progress",
  // ID 183 — every iTarang step on a dealer's file; the bell + WhatsApp carry it.
  "lead.acted_for_dealer",
  // ID 81 — a re-inquiry is a prompt to look at a lead, and a scrape or an
  // upload can raise it for many dealers at once; the bell carries it.
  "lead.reinquiry",
  "inventory_assigned",
  "inventory_transfer_incoming",
  "inventory_transfer_acknowledged",
  "kyc_accepted",
  "kyc.verified",
  "nbfc.doc_verified",
  "lead.assigned",
  "onboarding.chat_started",
  "onboarding.docs_uploaded",
  "product.delivered",
  "delivery_confirmed",
  // Auctions opt out of the GENERIC email for a reason each:
  //   outbid       — the proxy engine can fire this several times inside one
  //                  second while two standing maxima resolve. An inbox is the
  //                  wrong place for that; the bell and the live page are not.
  //   lot_published / ending_soon / won
  //                — sendAuctionLotEmail() sends these instead, with the
  //                  battery photo, the lot facts and a bid CTA. Leaving them
  //                  email-worthy here would send BOTH.
  // `auction.lost` is deliberately absent: the plain emit email is exactly
  // right for it, and it is the one auction mail with nothing to illustrate.
  "auction.outbid",
  "auction.lot_published",
  "auction.ending_soon",
  "auction.won",
  // E-298 — good news that closes a loop; the bell is enough.
  "loan.payment_received",
  // E-307 — high-volume Ecofy FYIs (every call a rep logs, every file added)
  // and the integration-health alert, which is for whoever is watching the
  // bell. All still switchable on the Email Notification screen.
  "ecofy.activity_logged",
  "ecofy.document_updated",
  "ecofy.sync_failed",
]);

/**
 * Types whose email is the ONLY copy an external party gets — a customer or a
 * dealer who has no bell to check, or an NBFC whose next action depends on it.
 * The admin Email Notification screen renders these locked and the save route
 * rejects a change to one by name (E-284).
 *
 * This is a much smaller list than it looks like it should be, and deliberately
 * so: password resets, OTPs, agreement LINKS, welcome credentials and agent
 * dispatch never pass through emit() at all — they are sent by the bespoke
 * modules in src/lib/email/, which do not consult emailWorthy() and are
 * therefore already beyond the reach of any settings screen. Only the emit()
 * types that carry the same weight need pinning here.
 */
const EMAIL_LOCKED = new Set([
  "onboarding.agreement_initiated",
  "onboarding.agreement_signed",
  "agreement.initiated",
  "agreement.signed",
  "agreement.recorded",
  "consent.sent",
  "consent.signed",
  "loan.sanctioned",
  "loan.disbursed",
  // E-298 — a dealer saying the lender's money never arrived must reach the
  // lender and iTarang even if someone muted the type's email.
  "loan.payment_not_received",
]);

/** Whether the admin email screen may govern `type` at all. Locked = always emailed. */
export function isEmailLocked(type: string): boolean {
  return EMAIL_LOCKED.has(type);
}

/** Test/registry seam — the locked set, so CI can assert every member is a real type. */
export function emailLockedTypes(): string[] {
  return [...EMAIL_LOCKED];
}

/**
 * THE precedence rule for the email channel, in one pure place: locked beats an
 * admin's saved override (E-284), which beats the per-recipient flag a call site
 * passed, which beats the code default.
 *
 * WHY THE OVERRIDE BEATS THE CALL SITE. `recipientFlag` is the `email: false`
 * that three audiences in events.ts pass (notifyFulfilmentToAdmin,
 * notifyDualApprovalRequested, notifyWalletLowBalance). They are the only
 * per-recipient overrides in the codebase and all three suppress, so honouring
 * them over an admin's explicit tick would leave the settings screen showing a
 * type as emailed while the emitter silently did not send it. A screen that lies
 * about the current state is worse than a chatty email an admin asked for and
 * can untick again.
 *
 * Pure and db-free on purpose: emit.ts and email-access.ts must not be able to
 * drift apart on this, and this module is in the client bundle.
 */
export function resolveEmailChannel(
  type: string,
  override: boolean | undefined,
  recipientFlag: boolean | undefined,
): boolean {
  if (isEmailLocked(type)) return true;
  return override ?? recipientFlag ?? emailWorthy(type);
}

export function categorize(type: string): NotificationCategory {
  if (isBuyback(type)) return buybackCategorize(type);
  return CATEGORY_BY_TYPE[type] ?? "System";
}

export function priorityOf(type: string): NotificationPriority {
  if (isBuyback(type)) return buybackPriorityOf(type);
  if (CRITICAL.has(type)) return "Critical";
  if (WARNING.has(type)) return "Warning";
  return "Info";
}

/** Whether `emit()` should also send an email, absent an explicit override. */
export function emailWorthy(type: string): boolean {
  if (isBuyback(type)) return false; // buyback dispatches its own email channel
  return !NO_EMAIL.has(type);
}

/**
 * A SQL-friendly filter for one category. Category is DERIVED from `type`, not
 * stored, so filtering by category means filtering by the set of types that map
 * to it. `System` is the catch-all — it also owns every unmapped type — so it is
 * expressed as NOT IN (every mapped non-System type), which keeps a future
 * unmapped type showing up there rather than vanishing.
 */
export function typeFilterForCategory(
  category: NotificationCategory,
): { types: string[]; negate: boolean } {
  // Buyback stores `buyback.<action>`; its own filter already returns those
  // fully-qualified strings, so borrow them rather than rebuild the list here.
  // Its "System" case is the negated one, and its `types` there enumerate every
  // non-System buyback type — exactly what our own System case must exclude.
  const everyBuybackType = buybackTypeFilter("System").types;

  if (category === "System") {
    const mapped = Object.entries(CATEGORY_BY_TYPE)
      .filter(([, c]) => c !== "System")
      .map(([t]) => t);
    return { types: [...mapped, ...everyBuybackType], negate: true };
  }

  const own = Object.entries(CATEGORY_BY_TYPE)
    .filter(([, c]) => c === category)
    .map(([t]) => t);
  const fromBuyback = (BUYBACK_CATEGORIES as string[]).includes(category)
    ? buybackTypeFilter(category as BuybackCategory).types
    : [];
  return { types: [...own, ...fromBuyback], negate: false };
}

export interface NotificationLinkData {
  href?: string | null;
  url?: string | null;
  leadId?: string | null;
  request_id?: string | null;
  dealerId?: string | null;
  [k: string]: unknown;
}

/**
 * FALLBACK deep link for a row that carries no `data.href` (pre-`emit()` rows).
 * Role decides the portal; the domain of `type` decides the surface.
 */
export function linkFor(
  role: NotificationRole,
  type: string,
  data: NotificationLinkData | null | undefined,
  leadId?: string | null,
): string | null {
  const d = data ?? {};
  if (typeof d.href === "string" && d.href) return d.href;
  if (typeof d.url === "string" && d.url) return d.url;

  if (isBuyback(type) || d.request_id) {
    return buybackLinkFor(role, buybackCategorize(type), d);
  }

  const lead = leadId ?? (typeof d.leadId === "string" ? d.leadId : null);
  const category = categorize(type);

  if (category === "Onboarding") {
    const dealerId = typeof d.dealerId === "string" ? d.dealerId : null;
    if (role === "dealer") return "/dealer-portal/onboarding-status";
    return dealerId ? `/admin/dealer-verification/${dealerId}` : "/admin/dealer-verification";
  }

  if (category === "Inventory") {
    return role === "dealer" ? "/dealer-portal/inventory" : "/admin/inventory";
  }

  if (category === "Auctions") {
    // No lot id in the fallback path (emit() always sets data.href, which won
    // above) — so land on the list, which is never a dead click.
    if (role === "dealer") return "/dealer-portal/auctions";
    if (role === "nbfc") return "/nbfc/auction";
    return "/admin/nbfc/auction";
  }

  if (category === "Scrap Sales") {
    // Same reasoning as Auctions: emit() always sets a per-recipient href, so
    // this only catches rows written without one. Land on the list.
    if (role === "dealer") return null; // dealers are not party to a scrap sale
    if (role === "nbfc") return "/nbfc/recovery/scrap";
    return "/admin/nbfc/scrap";
  }

  if (category === "Refurbishment") {
    // emit() always sets a per-recipient href; this only catches rows written
    // without one. Land on the list.
    if (role === "dealer") return null; // dealers are not party to a refurbishment
    if (role === "nbfc") return "/nbfc/recovery/refurbishment";
    // [E-292] A scrap vendor is never party to a refurbishment, so the vendor
    // portal-role bucket here can only be a refurbisher login.
    if (role === "vendor") return "/refurbisher-portal/lots";
    return "/admin/nbfc/refurbishment";
  }

  if (category === "Ecofy") {
    // [E-307] emit() always sets a per-recipient href (ASM, ISR and Sales Head
    // each open the lead under their own prefix); this only catches rows
    // written without one, and only the Sales Head workspace is role-neutral.
    if (role === "dealer" || role === "nbfc" || role === "vendor") return null;
    return lead ? `/sales-head/ecofy/leads/${lead}` : "/sales-head/ecofy";
  }

  if (category === "Escalations") {
    return role === "dealer" ? null : "/admin/escalations";
  }

  if (!lead) return null;

  switch (role) {
    case "nbfc":
      return `/nbfc/acquire/${lead}`;
    case "dealer":
      return `/dealer-portal/leads/${lead}`;
    case "vendor":
      return null;
    default:
      return `/admin/kyc-review/${lead}`;
  }
}
