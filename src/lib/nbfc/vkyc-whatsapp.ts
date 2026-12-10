/**
 * NBFC passive Video KYC capture link over WhatsApp — through the Meta Cloud
 * API number (lib/whatsapp), the same one FI links use (fi-whatsapp.ts).
 *
 * The customer has usually not messaged our number in the last 24 hours, so a
 * free-text message is accepted by Meta and then dropped. The send ladder:
 *
 *   1. `vkyc_link` template (customer, link, expiry) — the real one.
 *   2. `lead_action` template, link carried in {{3}} — the generic customer
 *      doorbell; reaches a shut window while (1) is in review.
 *   3. Neither approved → `via: "none"`: nothing was sent, and the caller
 *      (vkyc-dispatch) falls back to the older Gupshup WhatsApp route.
 *
 * Never throws.
 */
import { normaliseIndianMobile } from "@/lib/whatsapp/staff-notify";
import { crmWhatsAppLanguage, formatFiExpiry } from "@/lib/nbfc/fi-whatsapp";

export interface VkycWhatsAppInput {
  phone: string;
  customerName: string;
  url: string;
  expiresAt: Date;
}

export interface VkycWhatsAppResult {
  ok: boolean;
  /** Which message went; "none" = no Meta template approved, nothing sent. */
  via: "vkyc_template" | "lead_action_template" | "none" | null;
  error?: string;
}

export async function sendVkycLinkWhatsApp(input: VkycWhatsAppInput): Promise<VkycWhatsAppResult> {
  const ten = normaliseIndianMobile(input.phone);
  if (!ten) {
    return { ok: false, via: null, error: "The customer's phone is not a valid Indian mobile number." };
  }
  const to = `91${ten}`;
  const expiry = formatFiExpiry(input.expiresAt);

  try {
    const { getAdapter } = await import("@/lib/whatsapp");
    const { logOutbound } = await import("@/lib/whatsapp/notifications");
    const { resolveTemplate } = await import("@/lib/whatsapp/templates");
    const { oneLine } = await import("@/lib/whatsapp/window");
    const adapter = getAdapter();
    const customer = oneLine(input.customerName, 80);
    // whatsapp_messages is read by admin tooling — never log the live link.
    const logBody = `[Video KYC link sent to ${customer}]`;
    const language = await crmWhatsAppLanguage();

    const tpl = resolveTemplate("vkyc_link", language);
    if (tpl) {
      const res = await adapter.sendTemplate(to, tpl.name, tpl.lang, [customer, input.url, expiry]);
      await logOutbound(null, res, { messageType: "template", textBody: logBody, templateName: tpl.name });
      if (res.ok) return { ok: true, via: "vkyc_template" };
      return { ok: false, via: "vkyc_template", error: `WhatsApp rejected the Video KYC message: ${res.error ?? "unknown error"}` };
    }

    const doorbell = resolveTemplate("lead_action", language);
    if (doorbell) {
      const what = `video KYC for your loan application. Open ${input.url} on a phone with a camera (expires ${expiry} IST)`;
      const res = await adapter.sendTemplate(to, doorbell.name, doorbell.lang, [customer, "Video KYC", what]);
      await logOutbound(null, res, { messageType: "template", textBody: logBody, templateName: doorbell.name });
      if (res.ok) return { ok: true, via: "lead_action_template" };
      return { ok: false, via: "lead_action_template", error: `WhatsApp rejected the message: ${res.error ?? "unknown error"}` };
    }

    return { ok: false, via: "none" };
  } catch (err) {
    return { ok: false, via: null, error: err instanceof Error ? err.message : String(err) };
  }
}
