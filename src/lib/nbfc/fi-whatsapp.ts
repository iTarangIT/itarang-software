/**
 * FI field-form link over WhatsApp — through the Meta Cloud API number every
 * other iTarang WhatsApp message uses (lib/whatsapp), not Gupshup.
 *
 * An FI agent has almost never messaged our number, so the 24-hour service
 * window is shut and a free-text message is accepted by Meta and then dropped.
 * The send ladder is therefore:
 *
 *   1. `fi_visit_link` template (agent, customer, link, expiry) — the real one.
 *   2. `lead_action` template, link carried in {{3}} — the generic doorbell,
 *      already used for dealers; reaches a shut window while (1) is in review.
 *   3. Free text — only lands if the agent messaged us in the last 24 h, so it
 *      is reported back as a warning, never as a plain success.
 *
 * Never throws.
 */
import { normaliseIndianMobile } from "@/lib/whatsapp/staff-notify";
import type { WhatsAppLanguage } from "@/lib/whatsapp/language";

export interface FiWhatsAppInput {
  phone: string;
  agentName: string;
  customerName: string;
  url: string;
  expiresAt: Date;
}

export interface FiWhatsAppResult {
  ok: boolean;
  /** Which message actually went: the FI template, the generic one, or free text. */
  via: "fi_template" | "lead_action_template" | "text" | null;
  error?: string;
  warning?: string;
}

export function formatFiExpiry(d: Date): string {
  return d.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * The CRM WhatsApp language setting (Settings → WhatsApp → Language), used to
 * pick which approved language of a template to send. Never throws — a DB
 * hiccup falls back to each template's default language.
 */
export async function crmWhatsAppLanguage(): Promise<WhatsAppLanguage | undefined> {
  try {
    const { getWhatsAppLanguage } = await import("@/lib/whatsapp/language-settings");
    return await getWhatsAppLanguage();
  } catch {
    return undefined;
  }
}

export async function sendFiLinkWhatsApp(input: FiWhatsAppInput): Promise<FiWhatsAppResult> {
  const ten = normaliseIndianMobile(input.phone);
  if (!ten) {
    return { ok: false, via: null, error: "The agent's phone is not a valid Indian mobile number." };
  }
  const to = `91${ten}`;
  const expiry = formatFiExpiry(input.expiresAt);

  try {
    const { getAdapter } = await import("@/lib/whatsapp");
    const { logOutbound } = await import("@/lib/whatsapp/notifications");
    const { resolveTemplate } = await import("@/lib/whatsapp/templates");
    const { oneLine } = await import("@/lib/whatsapp/window");
    const adapter = getAdapter();
    // whatsapp_messages is read by admin tooling — never log the live link.
    const logBody = `[FI link sent to ${oneLine(input.agentName, 80)} for ${oneLine(input.customerName, 80)}]`;

    const language = await crmWhatsAppLanguage();
    const fiTpl = resolveTemplate("fi_visit_link", language);
    if (fiTpl) {
      const params = [oneLine(input.agentName, 80), oneLine(input.customerName, 80), input.url, expiry];
      const res = await adapter.sendTemplate(to, fiTpl.name, fiTpl.lang, params);
      await logOutbound(null, res, { messageType: "template", textBody: logBody, templateName: fiTpl.name });
      if (res.ok) return { ok: true, via: "fi_template" };
      return { ok: false, via: "fi_template", error: `WhatsApp rejected the FI message: ${res.error ?? "unknown error"}` };
    }

    const doorbell = resolveTemplate("lead_action", language);
    if (doorbell) {
      const what = `field verification visit assigned to ${oneLine(input.agentName, 60)}. Open ${input.url} at the customer's address (expires ${expiry} IST)`;
      const params = [oneLine(input.customerName, 80), "Field visit", what];
      const res = await adapter.sendTemplate(to, doorbell.name, doorbell.lang, params);
      await logOutbound(null, res, { messageType: "template", textBody: logBody, templateName: doorbell.name });
      if (res.ok) return { ok: true, via: "lead_action_template" };
      return { ok: false, via: "lead_action_template", error: `WhatsApp rejected the message: ${res.error ?? "unknown error"}` };
    }

    const body =
      `🧭 *Field verification visit*\n\n` +
      `Hello ${input.agentName}, you have a field visit for *${input.customerName}*.\n\n` +
      `Open this link on your phone at the customer's address:\n${input.url}\n\n` +
      `The link expires on ${expiry} IST. — iTarang`;
    const res = await adapter.sendText(to, body);
    await logOutbound(null, res, { messageType: "text", textBody: logBody });
    if (!res.ok) {
      return { ok: false, via: "text", error: `WhatsApp send failed: ${res.error ?? "unknown error"}` };
    }
    return {
      ok: true,
      via: "text",
      warning:
        "Sent as a plain WhatsApp message: it reaches the agent only if they messaged iTarang in the last 24 hours. " +
        "Use Email or Copy link as well until the FI WhatsApp template is approved.",
    };
  } catch (err) {
    return { ok: false, via: null, error: err instanceof Error ? err.message : String(err) };
  }
}
