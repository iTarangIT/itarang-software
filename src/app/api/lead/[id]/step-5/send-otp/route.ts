import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import crypto from "crypto";

import { db } from "@/lib/db";
import { leads, loanSanctions, otpConfirmations } from "@/lib/db/schema";
import { requireRole } from "@/lib/auth-utils";
import { generateId } from "@/lib/api-utils";
import { sendMsg91Flow, sendMsg91Otp } from "@/lib/msg91";
import {
  sendTwoFactorSmsOtp,
  sendTwoFactorVoiceOtp,
  twoFactorConfigured,
} from "@/lib/twofactor";
// ID 183 (16 Oct): dispatch is the file's dealer's — and, since 16 Oct evening, the iTarang house login on a file it pushed out; never Admin / Sales Head acting for the dealer.
import { dealerMayDispatch } from "@/lib/auth/requireLeadAccess";
import { gateLeadActor, recordActorStep, seenFromRequest } from "@/lib/leads/actForDealerGuard";

// BRD V2 §3.2 — Step 5 OTP send.
// Generates a 6-digit OTP, stores a SHA-256 hash with 10-minute expiry, and
// sends the OTP via MSG91 (server passes the OTP to MSG91; MSG91 substitutes
// it into the approved template body and delivers the SMS). Max 3 sends per
// session — after the 3rd send, a 30-minute cooldown is enforced before a
// new OTP session can begin.

const OTP_LIFETIME_MS = 10 * 60 * 1000; // 10 minutes
const MAX_SENDS = 3;
const COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes after max sends

// The DLT-verified MSG91 Flow template the consent OTP already uses
// ("##var1## is your iTarang sign-in code. It is valid for 10 minutes.").
// MSG91_STEP5_OTP_TEMPLATE_ID swaps in a dispatch-specific template later.
function dispatchSmsTemplateId(): string {
  return (
    process.env.MSG91_STEP5_OTP_TEMPLATE_ID?.trim() ||
    process.env.MSG91_CONSENT_OTP_TEMPLATE_ID?.trim() ||
    "6aedb442ef85891fce0e8c15"
  );
}

function hashOtp(otp: string): string {
  return crypto.createHash("sha256").update(otp).digest("hex");
}

function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 4) return phone;
  return `XXXXXX${digits.slice(-4)}`;
}

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireRole(["dealer"]);
    const { id: leadId } = await params;

    const [lead] = await db.select().from(leads).where(eq(leads.id, leadId)).limit(1);
    if (!lead) {
      return NextResponse.json(
        { success: false, error: { message: "Lead not found" } },
        { status: 404 },
      );
    }
    if (!(await dealerMayDispatch(user, lead.dealer_id, leadId))) {
      return NextResponse.json(
        { success: false, error: { message: "Access denied" } },
        { status: 403 },
      );
    }
    // ID 183 (21 Oct): the file's dealer — stamps his action and clears any
    // iTarang note (dealer wins). The house login on a file it pushed out —
    // takes / refreshes its own 30-minute note (never clears someone else's),
    // is refused when the dealer acted after its page loaded, and the step is
    // recorded "Done by" with a notice to the dealer (below).
    const gate = await gateLeadActor(user, lead, { write: true, dispatch: true, seenDealerActionAt: seenFromRequest(_req) });
    if (!gate.ok) {
      return NextResponse.json({ success: false, error: { message: gate.message } }, { status: gate.status });
    }
    if (lead.kyc_status !== "loan_sanctioned") {
      return NextResponse.json(
        { success: false, error: { message: `Step 5 OTP only available after loan sanction (current: ${lead.kyc_status})` } },
        { status: 400 },
      );
    }
    // 9 Dec 2026 — Other/Self Finance: no dispatch code to the customer while
    // the wallet cannot cover the dispatch charge.
    {
      const { dispatchWalletGate } = await import("@/lib/other-finance/dispatch-wallet-gate");
      const wallet = await dispatchWalletGate(lead);
      if (!wallet.ok) {
        return NextResponse.json({ success: false, error: { message: wallet.message, code: "wallet_low" } }, { status: 402 });
      }
    }

    const phone = lead.phone || lead.mobile;
    if (!phone) {
      return NextResponse.json(
        { success: false, error: { message: "Lead has no phone number on file" } },
        { status: 400 },
      );
    }

    // Grab the latest OTP record (if any) — we keep the same row and bump
    // send_count, refreshing expiry, until MAX_SENDS is hit.
    const [existing] = await db
      .select()
      .from(otpConfirmations)
      .where(
        and(
          eq(otpConfirmations.lead_id, leadId),
          eq(otpConfirmations.is_used, false),
        ),
      )
      .orderBy(desc(otpConfirmations.created_at))
      .limit(1);

    const now = new Date();
    if (existing && existing.send_count >= MAX_SENDS) {
      const cutoff = new Date(existing.created_at.getTime() + COOLDOWN_MS);
      if (now < cutoff) {
        const waitMins = Math.ceil((cutoff.getTime() - now.getTime()) / 60000);
        return NextResponse.json(
          {
            success: false,
            error: { message: `Max OTP resends reached. Please wait ${waitMins} min before trying again.` },
          },
          { status: 429 },
        );
      }
      // Cooldown elapsed — start a fresh session below by marking this one as used/expired.
      await db
        .update(otpConfirmations)
        .set({ is_used: true, used_at: now })
        .where(eq(otpConfirmations.id, existing.id));
    }

    // Fetch loan details for the SMS body
    const [loan] = await db
      .select()
      .from(loanSanctions)
      .where(
        and(
          eq(loanSanctions.lead_id, leadId),
          eq(loanSanctions.status, "sanctioned"),
        ),
      )
      .orderBy(desc(loanSanctions.created_at))
      .limit(1);

    // OTP value:
    //   - If a real provider is configured (2Factor voice call OR MSG91 SMS) →
    //     random 6-digit; the provider delivers it to the customer.
    //   - Otherwise (dev / no provider) → hardcoded "123456" so the team can run
    //     end-to-end Step 5 testing without a live provider.
    //   Verification (in confirm-dispatch) always hash-compares locally, so every
    //   path uses the exact same code — only the delivery wire differs.
    void loan;
    // 30 Nov: the dealer picks the channel — "sms" (text message) or "call"
    // (voice call reads the OTP out). Default stays "call" for old clients.
    const body = (await _req.json().catch(() => null)) as { channel?: unknown } | null;
    const channel: "sms" | "call" = body?.channel === "sms" ? "sms" : "call";

    // Call ladder: 2Factor VOICE CALL → 2Factor SMS → MSG91 OTP SMS.
    // SMS ladder: MSG91 Flow (DLT template, same one the consent OTP uses) →
    // 2Factor SMS → MSG91 OTP SMS.
    const twofactorConfigured = twoFactorConfigured();
    const msg91Configured = !!(
      process.env.MSG91_AUTH_KEY?.trim() &&
      process.env.MSG91_TEMPLATE_ID?.trim()
    );
    const msg91FlowConfigured = (process.env.MSG91_AUTH_KEY?.trim()?.length ?? 0) > 5;
    const providerConfigured =
      twofactorConfigured || msg91Configured || (channel === "sms" && msg91FlowConfigured);
    const otp = providerConfigured
      ? Math.floor(100000 + Math.random() * 900000).toString()
      : "123456";
    const otpHash = hashOtp(otp);
    const expiresAt = new Date(now.getTime() + OTP_LIFETIME_MS);

    let otpRecordId: string;
    // The send_count actually written to the row — used for the response so the
    // UI's "X/maxSends" and resend gate match the DB (a fresh session after
    // cooldown restarts at 1, not old-count+1).
    let newSendCount: number;
    if (existing && existing.send_count < MAX_SENDS) {
      // Same session — replace the hash and bump send_count
      otpRecordId = existing.id;
      newSendCount = existing.send_count + 1;
      await db
        .update(otpConfirmations)
        .set({
          otp_hash: otpHash,
          expires_at: expiresAt,
          send_count: newSendCount,
          attempt_count: 0,
          locked_until: null,
        })
        .where(eq(otpConfirmations.id, existing.id));
    } else {
      otpRecordId = await generateId("OTP");
      newSendCount = 1;
      await db.insert(otpConfirmations).values({
        id: otpRecordId,
        lead_id: leadId,
        otp_type: "dispatch_confirmation",
        otp_hash: otpHash,
        phone_sent_to: phone,
        created_at: now,
        expires_at: expiresAt,
        send_count: newSendCount,
        attempt_count: 0,
        is_used: false,
      });
    }

    // Deliver via a live provider when configured. In dev/no-provider mode we
    // skip the network call and return the hardcoded OTP to the dealer UI
    // so the tester can paste it back into the form (acting as both
    // customer and dealer).
    const isDev = process.env.NODE_ENV !== "production";
    let deliveryStatus: "voice_call" | "sms" | "dev_hardcoded" = "dev_hardcoded";

    if (providerConfigured) {
      // Ladder (see above). Each wallet is a separate balance; an empty voice
      // wallet must not block dispatch while an SMS wallet still has credit
      // (2026-08-26 "Insufficient Account Balance" incident).
      const failures: string[] = [];
      let delivered = false;

      if (channel === "sms") {
        if (msg91FlowConfigured) {
          const flow = await sendMsg91Flow({
            mobile_number: phone,
            template_id: dispatchSmsTemplateId(),
            variables: { var1: otp },
          });
          if (flow.success) {
            deliveryStatus = "sms";
            delivered = true;
          } else {
            failures.push(`SMS: ${flow.error || "unknown error"}`);
          }
        }
        if (!delivered && twofactorConfigured) {
          const sms = await sendTwoFactorSmsOtp({ mobile_number: phone, otp });
          if (sms.success) {
            deliveryStatus = "sms";
            delivered = true;
          } else {
            failures.push(`2Factor SMS: ${sms.error || "unknown error"}`);
          }
        }
      } else if (twofactorConfigured) {
        const call = await sendTwoFactorVoiceOtp({ mobile_number: phone, otp });
        if (call.success) {
          deliveryStatus = "voice_call";
          delivered = true;
        } else {
          failures.push(`call: ${call.error || "unknown error"}`);
          const sms = await sendTwoFactorSmsOtp({ mobile_number: phone, otp });
          if (sms.success) {
            deliveryStatus = "sms";
            delivered = true;
          } else {
            failures.push(`SMS: ${sms.error || "unknown error"}`);
          }
        }
      }

      if (!delivered && msg91Configured) {
        const smsResult = await sendMsg91Otp({
          mobile_number: phone,
          otp,
          otp_expiry_minutes: Math.floor(OTP_LIFETIME_MS / 60000),
        });
        if (smsResult.success) {
          deliveryStatus = "sms";
          delivered = true;
        } else {
          failures.push(`MSG91: ${smsResult.error || "unknown error"}`);
        }
      }

      if (!delivered) {
        const reason = `OTP delivery failed — ${failures.join("; ")}. Check the OTP provider balance.`;
        return NextResponse.json(
          { success: false, error: { message: reason, smsStatus: "failed" } },
          { status: 502 },
        );
      }
    } else {
      console.log(
        `[Step 5 Send OTP] No OTP provider configured — using hardcoded OTP ${otp} for ${leadId}. Set TWOFACTOR_API_KEY (voice call) or MSG91_AUTH_KEY + MSG91_TEMPLATE_ID (SMS) to switch to live delivery.`,
      );
    }

    if (isDev) {
      console.log(`[Step 5 Send OTP] DEV-ONLY plaintext OTP for ${leadId}: ${otp}`);
    }

    await recordActorStep(gate.actor, "sent the dispatch code to the customer (Step 5)");
    return NextResponse.json({
      success: true,
      data: {
        otpSentTo: maskPhone(phone),
        expiresInSeconds: Math.floor(OTP_LIFETIME_MS / 1000),
        sendCount: newSendCount,
        maxSends: MAX_SENDS,
        deliveryStatus,
        // Kept for backward-compat with any consumer reading `smsStatus`.
        smsStatus: deliveryStatus === "sms" ? "sent" : deliveryStatus,
        // Surface the OTP to the UI in dev OR whenever we used the
        // hardcoded path — the dealer needs to see it to test the flow.
        ...(deliveryStatus === "dev_hardcoded" || isDev ? { _devOtp: otp } : {}),
      },
    });
  } catch (error) {
    console.error("[Step 5 Send OTP] Error:", error);
    const message = error instanceof Error ? error.message : "Failed to send OTP";
    return NextResponse.json(
      { success: false, error: { message } },
      { status: 500 },
    );
  }
}
