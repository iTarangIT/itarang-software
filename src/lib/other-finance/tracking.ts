/**
 * Other/Self Finance — loads one lead's full step history for the "Tracking"
 * tab. Read only. The rules and the wording are in ./tracking-rules.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  consentRecords,
  dealerWalletLedger,
  digilockerTransactions,
  kycVerifications,
  leads,
  otherFinanceAlertNotices,
  otherFinanceCustomerMessages,
  otherFinanceDeviceRequests,
  otherFinancePayments,
  otpConfirmations,
  users,
} from "@/lib/db/schema";
import { isOtherFinance } from "@/lib/leads/payment-method";
import { getPlanByLead, getVerification } from "./files";
import { identityOfLead } from "./identity";
import { planWaitsFor } from "./identity-rules";
import { PLAN_OTP_TYPE } from "./otp";
import { buildTracking, eventsFromRows, whereNow, type NowAt, type Person, type TrackEvent, type TrackRows } from "./tracking-rules";

const LOG_LIMIT = 1000;
const LIVE_LINK = ["initiated", "link_sent", "link_opened", "consent_given"];

export interface Tracking {
  applies: boolean;
  file_no: string | null;
  now: NowAt | null;
  events: TrackEvent[];
  /** Parts that could not be read — the tab says so instead of showing a silent gap. */
  missing: string[];
}

export async function loadTracking(leadId: string): Promise<Tracking> {
  const [[lead], plan] = await Promise.all([
    db.select({ created_at: leads.created_at, uploader_id: leads.uploader_id, payment_method: leads.payment_method }).from(leads).where(eq(leads.id, leadId)).limit(1),
    getPlanByLead(leadId),
  ]);
  if (!lead || (!plan && !isOtherFinance(lead.payment_method))) return { applies: false, file_no: null, now: null, events: [], missing: [] };

  const missing: string[] = [];
  const part = async <T,>(name: string, q: PromiseLike<T[]>): Promise<T[]> => {
    try {
      return await q;
    } catch (err) {
      console.error(`[other-finance/tracking] ${name} for ${leadId} failed:`, err);
      missing.push(name);
      return [];
    }
  };
  const forPlan = <T,>(name: string, q: (planId: string) => PromiseLike<T[]>) => (plan ? part(name, q(plan.id)) : Promise.resolve([] as T[]));

  const { kycTimeline } = await import("@/lib/kyc/kycEventLog");
  const [log, verifications, digilocker, consents, checks, ledger, payments, devices, messages, alerts, otps] = await Promise.all([
    part("KYC history", kycTimeline(leadId, LOG_LIMIT)),
    forPlan("decision", async (id) => { const v = await getVerification(id); return v ? [v] : []; }),
    part("Aadhaar links", db.select({
      status: digilockerTransactions.status, link_sent_at: digilockerTransactions.link_sent_at, link_opened_at: digilockerTransactions.link_opened_at,
      customer_authorized_at: digilockerTransactions.customer_authorized_at, expires_at: digilockerTransactions.expires_at, updated_at: digilockerTransactions.updated_at,
      sms_delivered_at: digilockerTransactions.sms_delivered_at, sms_failed_reason: digilockerTransactions.sms_failed_reason,
    }).from(digilockerTransactions).where(eq(digilockerTransactions.lead_id, leadId))),
    part("consent", db.select({
      consent_for: consentRecords.consent_for, consent_status: consentRecords.consent_status, link_sent_at: consentRecords.consent_link_sent_at, signed_at: consentRecords.signed_at,
      verified_at: consentRecords.verified_at, verified_by: consentRecords.verified_by, verification_source: consentRecords.verification_source,
      rejected_at: consentRecords.rejected_at, rejected_by: consentRecords.rejected_by, rejection_reason: consentRecords.rejection_reason,
    }).from(consentRecords).where(eq(consentRecords.lead_id, leadId))),
    part("checks", db.select({
      type: kycVerifications.verification_type, applicant: kycVerifications.applicant, status: kycVerifications.status, completed_at: kycVerifications.completed_at,
      failed_reason: kycVerifications.failed_reason, admin_action: kycVerifications.admin_action, admin_action_at: kycVerifications.admin_action_at, admin_action_source: kycVerifications.admin_action_source,
    }).from(kycVerifications).where(eq(kycVerifications.lead_id, leadId))),
    part("wallet charges", db.select({
      kind: dealerWalletLedger.kind, description: dealerWalletLedger.description, amount: dealerWalletLedger.amount, created_at: dealerWalletLedger.created_at, posted_by: dealerWalletLedger.posted_by,
    }).from(dealerWalletLedger).where(eq(dealerWalletLedger.lead_id, leadId))),
    forPlan("payments", (id) => db.select().from(otherFinancePayments).where(eq(otherFinancePayments.plan_id, id))),
    forPlan("battery requests", (id) => db.select().from(otherFinanceDeviceRequests).where(eq(otherFinanceDeviceRequests.plan_id, id))),
    forPlan("customer messages", (id) => db.select({
      kind: otherFinanceCustomerMessages.kind, channel: otherFinanceCustomerMessages.channel, status: otherFinanceCustomerMessages.status, error: otherFinanceCustomerMessages.error, created_at: otherFinanceCustomerMessages.created_at,
    }).from(otherFinanceCustomerMessages).where(eq(otherFinanceCustomerMessages.plan_id, id))),
    forPlan("alerts", (id) => db.select({ kind: otherFinanceAlertNotices.kind, created_at: otherFinanceAlertNotices.created_at }).from(otherFinanceAlertNotices).where(eq(otherFinanceAlertNotices.plan_id, id))),
    part("plan codes", db.select({ created_at: otpConfirmations.created_at }).from(otpConfirmations)
      .where(and(eq(otpConfirmations.lead_id, leadId), eq(otpConfirmations.otp_type, PLAN_OTP_TYPE))).orderBy(desc(otpConfirmations.created_at))),
  ]);

  const verification = verifications[0] ?? null;
  const rows: TrackRows = { lead, plan, verification, digilocker, consents, checks, ledger, payments, devices, messages, alerts, otps };
  const people = await loadPeople([
    lead.uploader_id, plan?.created_by, verification?.decided_by,
    ...consents.flatMap((c) => [c.verified_by, c.rejected_by]),
    ...ledger.map((l) => l.posted_by),
    ...payments.flatMap((p) => [p.recorded_by, p.reversed_by]),
    ...devices.flatMap((d) => [d.raised_by, d.decided_by]),
  ]);

  const consentDone = consents.some((c) => (c.consent_for === "primary" || c.consent_for === "customer") && !c.rejected_at && (!!c.signed_at || !!c.verified_at));
  const nowMs = Date.now();
  return {
    applies: true,
    file_no: plan?.file_no ?? null,
    now: whereNow({
      status: plan?.status ?? null,
      submitted: Array.isArray(plan?.required_checks),
      consentDone,
      aadhaarLinkLive: digilocker.some((d) => LIVE_LINK.includes(d.status) && (!d.expires_at || new Date(d.expires_at).getTime() > nowMs)),
      planEntered: !!plan?.plan_entered_at,
      otpVerified: !!plan?.otp_verified_at,
      requestedDoc: verification?.requested_doc ?? null,
      planWaitsFor: plan && !(plan.status === "needs_decision" && verification?.decision) ? planWaitsFor(plan, await identityOfLead(leadId)) : null,
    }),
    events: buildTracking(log, eventsFromRows(rows, (id) => (id ? (people.get(id) ?? null) : null))),
    missing,
  };
}

async function loadPeople(ids: Array<string | null | undefined>): Promise<Map<string, Person>> {
  const uniq = [...new Set(ids.filter((x): x is string => !!x))];
  if (!uniq.length) return new Map();
  const { houseDealerCode } = await import("@/lib/leads/dealerByMobile");
  const [rows, house] = await Promise.all([
    db.select({ id: users.id, name: users.name, role: users.role, dealer_id: users.dealer_id }).from(users).where(inArray(users.id, uniq)),
    houseDealerCode(),
  ]);
  return new Map(
    rows.map((u) => {
      const dealer = (u.role ?? "").toLowerCase() === "dealer";
      // The house login has role 'dealer' but is iTarang (ID 201).
      return [u.id, { name: u.name, role: u.role, type: dealer ? (house && u.dealer_id === house ? "house" : "dealer") : "itarang" } satisfies Person];
    }),
  );
}

/** A step no table keeps (a code resent, a plan saved again) — one line in the KYC history. Never throws, sends nothing. */
export async function logFileStep(leadId: string, line: string, by: { id: string | null; channel?: "web" | "whatsapp" } | null = null): Promise<void> {
  try {
    const { recordKycEvent } = await import("@/lib/kyc/kycEventLog");
    await recordKycEvent({
      leadId,
      action: `Other/Self Finance · ${line}`,
      actor: by?.id ? { id: by.id, name: null, role: null, channel: by.channel ?? "web" } : { id: null, name: null, role: null, type: "system", channel: "system" },
      notify: false,
    });
  } catch (err) {
    console.error(`[other-finance/tracking] step for ${leadId} not logged:`, err);
  }
}
