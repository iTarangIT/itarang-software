/**
 * Other Finance — the customer's OTP that confirms the instalment plan (doc §2
 * row 10). Same table, hashing and delivery ladder as the dispatch OTP
 * (src/lib/leads/dispatch-otp.ts), under its own `otp_type` so the two can
 * never be confused; `sendDispatchOtp` itself demands a sanctioned NBFC loan
 * and so cannot be reused here.
 */
import { and, desc, eq } from "drizzle-orm";
import { generateId } from "@/lib/api-utils";
import { db } from "@/lib/db";
import { leads, otpConfirmations } from "@/lib/db/schema";
import { hashOtp, maskPhone } from "@/lib/leads/dispatch-otp";
import { sendMsg91Flow, sendMsg91Otp } from "@/lib/msg91";
import { sendTwoFactorSmsOtp, sendTwoFactorVoiceOtp, twoFactorConfigured } from "@/lib/twofactor";

export const PLAN_OTP_TYPE = "other_finance_plan";
export const OTP_LIFETIME_MS = 10 * 60 * 1000;
export const MAX_SENDS = 3;
export const COOLDOWN_MS = 30 * 60 * 1000;
export const MAX_ATTEMPTS = 3;
const LOCK_MS = 5 * 60 * 1000;

export type OtpChannel = "whatsapp" | "call" | "sms" | "dev";

export type SendPlanOtpResult =
  | { ok: true; channel: OtpChannel; also?: OtpChannel[]; maskedPhone: string; sendCount: number; expiresAt: Date; devOtp?: string }
  | { ok: false; status: number; error: string; retryAfterMs?: number };

export async function sendPlanOtp(leadId: string, opts: { prefer?: OtpChannel } = {}): Promise<SendPlanOtpResult> {
  const now = new Date();
  const [lead] = await db.select({ phone: leads.phone, mobile: leads.mobile }).from(leads).where(eq(leads.id, leadId)).limit(1);
  if (!lead) return { ok: false, status: 404, error: "Lead not found" };
  const phone = lead.phone || lead.mobile || "";
  if (!phone) return { ok: false, status: 400, error: "No customer phone number on file" };

  const [existing] = await db
    .select()
    .from(otpConfirmations)
    .where(and(eq(otpConfirmations.lead_id, leadId), eq(otpConfirmations.otp_type, PLAN_OTP_TYPE), eq(otpConfirmations.is_used, false)))
    .orderBy(desc(otpConfirmations.created_at))
    .limit(1);

  if (existing && (existing.send_count ?? 0) >= MAX_SENDS) {
    const since = now.getTime() - new Date(existing.created_at).getTime();
    if (since < COOLDOWN_MS) {
      return { ok: false, status: 429, error: "Too many codes sent. Please wait 30 minutes.", retryAfterMs: COOLDOWN_MS - since };
    }
  }
  const reuse = existing && (existing.send_count ?? 0) < MAX_SENDS && new Date(existing.expires_at) > now ? existing : null;

  const otp = String(Math.floor(100000 + Math.random() * 900000));
  const expiresAt = new Date(now.getTime() + OTP_LIFETIME_MS);
  const sendCount = reuse ? (reuse.send_count ?? 0) + 1 : 1;
  if (reuse) {
    await db
      .update(otpConfirmations)
      .set({ otp_hash: hashOtp(otp), expires_at: expiresAt, send_count: sendCount, attempt_count: 0, locked_until: null, phone_sent_to: phone })
      .where(eq(otpConfirmations.id, reuse.id));
  } else {
    await db.insert(otpConfirmations).values({
      id: await generateId("OTP"),
      lead_id: leadId,
      otp_type: PLAN_OTP_TYPE,
      otp_hash: hashOtp(otp),
      phone_sent_to: phone,
      expires_at: expiresAt,
      send_count: 1,
    });
  }

  const delivered = await deliver(opts.prefer, phone, otp);
  if (!delivered.channel) {
    return { ok: false, status: 502, error: `Could not deliver the code (${delivered.errors.join("; ") || "no provider"})` };
  }
  return {
    ok: true,
    channel: delivered.channel,
    ...(delivered.also?.length ? { also: delivered.also } : {}),
    maskedPhone: maskPhone(phone),
    sendCount,
    expiresAt,
    ...(delivered.channel === "dev" ? { devOtp: otp } : {}),
  };
}

async function deliver(prefer: OtpChannel | undefined, phone: string, otp: string): Promise<{ channel: OtpChannel | null; errors: string[]; also?: OtpChannel[] }> {
  const errors: string[] = [];
  const tryWhatsApp = async () => {
    try {
      const { sendDispatchOtpWhatsApp } = await import("@/lib/whatsapp/dispatch-otp-send");
      if (await sendDispatchOtpWhatsApp(phone, otp)) return true;
      errors.push("WhatsApp: not reachable");
    } catch (err) {
      errors.push("WhatsApp: send failed");
      console.error("[other-finance/otp] WhatsApp send failed:", err);
    }
    return false;
  };
  if (prefer === "whatsapp" && (await tryWhatsApp())) return { channel: "whatsapp", errors };

  // 9 Dec: SMS AND call together (not call-only) — the customer gets the code
  // as a text even when they miss the call. SMS = the DLT-approved MSG91 Flow
  // template the consent OTP uses (var1 = code); a second SMS route via 2Factor
  // only when MSG91 is not set up. Either one landing counts as delivered.
  const tasks: Array<Promise<OtpChannel | null>> = [];
  if (process.env.MSG91_AUTH_KEY?.trim()) {
    tasks.push(
      (async () => {
        const { consentSmsTemplateId } = await import("@/lib/kyc/consent-service");
        const r = await sendMsg91Flow({ mobile_number: phone, template_id: consentSmsTemplateId(), variables: { var1: otp } });
        if (r.success) return "sms" as const;
        errors.push(`SMS: ${r.error ?? "not sent"}`);
        return null;
      })().catch((err) => { errors.push("SMS: send failed"); console.error("[other-finance/otp] SMS failed:", err); return null; }),
    );
  } else if (twoFactorConfigured()) {
    tasks.push(sendTwoFactorSmsOtp({ mobile_number: phone, otp }).then((r) => (r.success ? ("sms" as const) : (errors.push(`SMS: ${r.error}`), null))));
  }
  if (twoFactorConfigured()) {
    tasks.push(sendTwoFactorVoiceOtp({ mobile_number: phone, otp }).then((r) => (r.success ? ("call" as const) : (errors.push(`call: ${r.error}`), null))));
  }
  if (tasks.length) {
    const sent = (await Promise.all(tasks)).filter((c): c is OtpChannel => !!c);
    if (sent.includes("sms")) return { channel: "sms", errors, also: sent.includes("call") ? ["call"] : [] };
    if (sent.includes("call")) return { channel: "call", errors };
  }
  if (process.env.MSG91_AUTH_KEY?.trim() && process.env.MSG91_TEMPLATE_ID?.trim()) {
    const sms = await sendMsg91Otp({ mobile_number: phone, otp, otp_expiry_minutes: Math.floor(OTP_LIFETIME_MS / 60000) });
    if (sms.success) return { channel: "sms", errors };
    errors.push(`MSG91: ${sms.error}`);
  }
  if (prefer !== "whatsapp" && (await tryWhatsApp())) return { channel: "whatsapp", errors };
  if (process.env.NODE_ENV !== "production") {
    console.log(`[other-finance/otp] DEV plaintext OTP: ${otp}`);
    return { channel: "dev", errors };
  }
  return { channel: null, errors };
}

export type VerifyPlanOtpResult = { ok: true; otpRowId: string } | { ok: false; status: number; error: string; attemptsLeft?: number };

/** Check and CONSUME the code (the plan is locked the moment it matches). */
export async function verifyPlanOtp(leadId: string, otp: string, usedBy: string | null): Promise<VerifyPlanOtpResult> {
  const now = new Date();
  const [row] = await db
    .select()
    .from(otpConfirmations)
    .where(and(eq(otpConfirmations.lead_id, leadId), eq(otpConfirmations.otp_type, PLAN_OTP_TYPE), eq(otpConfirmations.is_used, false)))
    .orderBy(desc(otpConfirmations.created_at))
    .limit(1);
  if (!row) return { ok: false, status: 404, error: "No active code. Please send a new one." };
  if (row.locked_until && new Date(row.locked_until) > now) return { ok: false, status: 429, error: "Too many wrong attempts. Please wait a few minutes." };
  if (new Date(row.expires_at) < now) return { ok: false, status: 410, error: "That code has expired. Please send a new one." };
  if (hashOtp(otp.trim()) !== row.otp_hash) {
    const attempts = (row.attempt_count ?? 0) + 1;
    const locked = attempts >= MAX_ATTEMPTS;
    await db
      .update(otpConfirmations)
      .set({ attempt_count: attempts, locked_until: locked ? new Date(now.getTime() + LOCK_MS) : null })
      .where(eq(otpConfirmations.id, row.id));
    return { ok: false, status: 400, error: locked ? "Too many wrong attempts. Please wait and send a new code." : "That code didn't match.", attemptsLeft: Math.max(0, MAX_ATTEMPTS - attempts) };
  }
  await db.update(otpConfirmations).set({ is_used: true, used_at: now, used_by: usedBy }).where(eq(otpConfirmations.id, row.id));
  return { ok: true, otpRowId: row.id };
}
