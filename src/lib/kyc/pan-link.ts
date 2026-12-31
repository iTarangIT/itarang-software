/** PAN through its own DigiLocker link: send it, start the session, take the answer. Rules: ./pan-link-rules.ts */
import { and, desc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";

import { db } from "@/lib/db";
import { coBorrowers, kycVerificationMetadata, kycVerifications, leads, personalDetails } from "@/lib/db/schema";
import { buildDigilockerSmsMessage, uistreamPanSession } from "@/lib/decentro";
import { sendKycSms } from "@/lib/sms";
import { MAX_PAN_LINK_OPENS, PAN_LINK_HOURS, panLinkAllowed, panLinkOf, panLinkOpen, readPanCallback, type PanLinkRecord } from "./pan-link-rules";
import { mintPanLinkToken, type PanLinkApplicant, type PanLinkToken } from "./pan-link-token";

type Problem = { error: string; status: number };

async function panRow(leadId: string, applicant: PanLinkApplicant) {
  const [r] = await db
    .select({ id: kycVerifications.id, status: kycVerifications.status, admin_action: kycVerifications.admin_action, api_request: kycVerifications.api_request, api_response: kycVerifications.api_response })
    .from(kycVerifications)
    .where(and(eq(kycVerifications.lead_id, leadId), eq(kycVerifications.verification_type, "pan"), eq(kycVerifications.applicant, applicant)))
    .orderBy(desc(kycVerifications.created_at))
    .limit(1);
  return r ?? null;
}

async function person(leadId: string, applicant: PanLinkApplicant): Promise<{ name: string | null; phone: string | null; pan: string | null } | null> {
  if (applicant === "co_borrower") {
    const [c] = await db.select({ name: coBorrowers.full_name, phone: coBorrowers.phone, pan: coBorrowers.pan_no }).from(coBorrowers).where(eq(coBorrowers.lead_id, leadId)).limit(1);
    return c ?? null;
  }
  const [[l], [pd]] = await Promise.all([
    db.select({ full: leads.full_name, owner: leads.owner_name, phone: leads.phone, mobile: leads.mobile, contact: leads.owner_contact }).from(leads).where(eq(leads.id, leadId)).limit(1),
    db.select({ pan: personalDetails.pan_no }).from(personalDetails).where(eq(personalDetails.lead_id, leadId)).limit(1),
  ]);
  return l ? { name: l.full || l.owner, phone: l.phone || l.mobile || l.contact, pan: pd?.pan ?? null } : null;
}

/** Keep the link on the PAN check. Its status and time stay: an earlier answer is still the answer. */
async function saveLink(leadId: string, applicant: PanLinkApplicant, link: PanLinkRecord): Promise<void> {
  const row = await panRow(leadId, applicant);
  if (row) {
    await db
      .update(kycVerifications)
      .set({ api_request: { ...((row.api_request as Record<string, unknown> | null) ?? {}), pan_link: link } })
      .where(and(eq(kycVerifications.id, row.id), or(sql`${kycVerifications.status} IS DISTINCT FROM 'success'`, isNotNull(kycVerifications.admin_action))));
    return;
  }
  const now = new Date();
  await db
    .insert(kycVerifications)
    .values({
      id: `KYCVER-${applicant === "primary" ? "OF" : "COB"}-${leadId}-pan`,
      lead_id: leadId,
      verification_type: "pan",
      applicant,
      status: "initiating",
      api_provider: "decentro",
      api_request: { pan_link: link },
      submitted_at: now,
      created_at: now,
      updated_at: now,
    })
    .onConflictDoNothing({ target: kycVerifications.id });
}

type PanRow = Awaited<ReturnType<typeof panRow>>;
const check = (row: PanRow) => row && { status: row.status, adminAction: row.admin_action, apiRequest: row.api_request, apiResponse: row.api_response };
const settled = (row: PanRow) => !panLinkOpen(check(row));

/** Send the customer (or co-borrower) a link for the PAN alone. */
export async function sendPanLink(leadId: string, applicant: PanLinkApplicant, origin: string): Promise<{ url: string; sms: PanLinkRecord["sms"] } | Problem> {
  const [who, row] = await Promise.all([person(leadId, applicant), panRow(leadId, applicant)]);
  if (!who) return { error: applicant === "primary" ? "Lead not found" : "Co-borrower not found", status: 404 };
  if (!panLinkAllowed(check(row))) return { error: "The PAN details are already on this file.", status: 409 };
  if (!who.phone) return { error: "A phone number is needed to send the link.", status: 400 };

  const now = new Date();
  const expiresAt = new Date(now.getTime() + PAN_LINK_HOURS * 60 * 60_000);
  const url = `${origin}/kyc/pan/${mintPanLinkToken("open", { leadId, applicant, expiresAt })}`;
  const link: PanLinkRecord = { url, expires_at: expiresAt.toISOString(), sent_at: now.toISOString(), ...(row?.admin_action ? { after_decision: true } : {}) };
  await saveLink(leadId, applicant, link);
  const res = await sendKycSms({
    mobile_number: who.phone,
    message: buildDigilockerSmsMessage(url, PAN_LINK_HOURS),
    reference_id: `PAN-${leadId}-${now.getTime()}-SMS`,
    templateParams: [url, String(PAN_LINK_HOURS)],
  });
  const sms = res.success ? "delivered" : res.skipped ? "skipped" : "failed";
  if (sms !== "delivered") console.warn(`[pan-link] ${leadId}: SMS ${sms}: ${res.error ?? "no detail"}`);
  // The person may have opened the link while the SMS was going out.
  const newest = panLinkOf((await panRow(leadId, applicant))?.api_request);
  await saveLink(leadId, applicant, { ...(newest?.url === url ? newest : link), sms });
  return { url, sms };
}

export async function panLinkDone(t: PanLinkToken): Promise<boolean> {
  return settled(await panRow(t.leadId, t.applicant));
}

/** The person pressed Continue on our page: a fresh Decentro session, valid 15 minutes. */
export async function startPanSession(t: PanLinkToken, token: string, origin: string): Promise<{ url: string } | Problem> {
  const [who, row] = await Promise.all([person(t.leadId, t.applicant), panRow(t.leadId, t.applicant)]);
  if (!who) return { error: "This link is no longer valid.", status: 404 };
  if (settled(row)) return { error: "Your PAN check is already done.", status: 409 };
  const page = `${origin}/kyc/pan/${token}`;
  const now = new Date();
  const link = panLinkOf(row?.api_request) ?? { url: page, expires_at: t.expiresAt.toISOString(), sent_at: now.toISOString() };
  const opens = (link.opens ?? 0) + 1;
  if (opens > MAX_PAN_LINK_OPENS) return { error: "This link was opened too many times. Ask iTarang for a new one.", status: 429 };
  await saveLink(t.leadId, t.applicant, { ...link, opens });

  // Decentro may answer a little after the link itself ran out.
  const callback = mintPanLinkToken("callback", { ...t, expiresAt: new Date(t.expiresAt.getTime() + 2 * 60 * 60_000) });
  let said = "no answer";
  try {
    const res = await uistreamPanSession({
      callback_url: `${origin}/api/kyc/pan-link/${callback}/callback`,
      redirect_url: `${page}?back=1`,
      mobile: who.phone,
      name: who.name,
      pan: who.pan,
    });
    const url = res?.data?.url;
    if (res?.status === "SUCCESS" && typeof url === "string" && url.startsWith("https://")) {
      await saveLink(t.leadId, t.applicant, { ...link, opens, opened_at: now.toISOString(), txn: res.decentroTxnId ?? null, problem: null });
      if (t.applicant === "primary") {
        // BRD §1: the coupon is used on the first paid check.
        await db
          .update(kycVerificationMetadata)
          .set({ first_api_execution_at: now, first_api_type: "pan", verification_started_at: now, updated_at: now })
          .where(and(eq(kycVerificationMetadata.lead_id, t.leadId), isNull(kycVerificationMetadata.first_api_execution_at)));
      }
      return { url };
    }
    said = [res?.message, res?.responseKey ?? res?.response_key].filter((v) => typeof v === "string" && v).join(" / ") || "no detail";
  } catch (err) {
    console.error(`[pan-link] starting DigiLocker for ${t.leadId} failed:`, err);
  }
  console.warn(`[pan-link] ${t.leadId}: Decentro did not start the PAN session: ${said}`);
  await saveLink(t.leadId, t.applicant, { ...link, opens, problem: `Decentro did not start DigiLocker: ${said.slice(0, 200)}` });
  return { error: "DigiLocker did not open. Please try again in a few minutes.", status: 502 };
}

/** Decentro's answer. The caller has checked the signature in the address. */
export async function receivePanCallback(t: PanLinkToken, body: unknown): Promise<"saved" | "problem" | "ignored"> {
  const said = readPanCallback(body);
  if (said.kind === "event") return "ignored";
  const row = await panRow(t.leadId, t.applicant);
  if (settled(row)) return "ignored";
  if (said.kind === "problem") {
    const link = panLinkOf(row?.api_request);
    // An older session that ran out says nothing about the one open now.
    if (!link || (said.txn && link.txn && said.txn.toUpperCase() !== link.txn.toUpperCase())) return "ignored";
    await saveLink(t.leadId, t.applicant, { ...link, problem: said.problem });
    return "problem";
  }
  const input = { panNumber: said.pan, digilocker: said.answer };
  const result =
    t.applicant === "primary"
      ? await (await import("./pan-verification")).executePanVerification(t.leadId, input)
      : await (await import("./coborrower-verification")).executeCoBorrowerPanVerification(t.leadId, input);
  if ("error" in result) throw new Error(`PAN from DigiLocker not saved: ${String(result.error)}`);
  // The PAN's details are new; the reviewer's decision is still theirs to change.
  if (row?.admin_action) await db.update(kycVerifications).set({ status: row.status }).where(and(eq(kycVerifications.id, row.id), eq(kycVerifications.admin_action, row.admin_action)));
  return "saved";
}
