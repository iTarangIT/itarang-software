/**
 * Other/Self Finance — the customer's Aadhaar / PAN link on WhatsApp, sent by
 * the CRM next to the SMS (31 Dec 2026). Same ladder as the Video KYC link
 * (nbfc/vkyc-whatsapp.ts), because WhatsApp drops free text outside 24 hours:
 *   1. the customer's chat is open → the full message;
 *   2. the `aadhaar_link` or `pan_link` template;
 *   3. the general `lead_action` template with the link in it.
 * None of them → "skipped": the SMS and the dealer's own share button remain.
 * Never throws.
 */
import type { CustomerChannelResult } from "./customer-messages";
import type { PlanRow } from "./files";
import { linkMessage, type LinkDocs } from "./link-rules";

export async function sendLinkOnWhatsApp(
  plan: Pick<PlanRow, "id" | "lead_id" | "dealer_code" | "file_no">,
  link: { url: string; docs: LinkDocs; expiresAt: Date },
): Promise<CustomerChannelResult> {
  let status: CustomerChannelResult = "failed";
  let error: string | null = null;
  let providerId: string | null = null;
  let phone: string | null = null;
  try {
    const [{ customerPhone }, { getAdapter }, { logOutbound }, { resolveTemplate }, { oneLine, inServiceWindow }, { chatForPhone, toWaPhone }, { crmWhatsAppLanguage, formatFiExpiry }] = await Promise.all([
      import("./customer-messages"),
      import("@/lib/whatsapp"),
      import("@/lib/whatsapp/notifications"),
      import("@/lib/whatsapp/templates"),
      import("@/lib/whatsapp/window"),
      import("@/lib/whatsapp/lead-push"),
      import("@/lib/nbfc/fi-whatsapp"),
    ]);
    const who = await customerPhone(plan.lead_id);
    phone = who.phone;
    const to = toWaPhone(phone);
    if (!to) [status, error] = ["skipped", "no phone"];
    else {
      const name = oneLine(who.name, 80);
      const until = formatFiExpiry(link.expiresAt);
      const { session } = await chatForPhone(to);
      const adapter = getAdapter();
      const language = await crmWhatsAppLanguage();
      const own = resolveTemplate(link.docs === "PAN" ? "pan_link" : "aadhaar_link", language);
      const general = own ? null : resolveTemplate("lead_action", language);
      const send =
        session && inServiceWindow(session)
          ? { type: "text" as const, name: undefined, run: () => adapter.sendText(to, linkMessage({ name, docs: link.docs, url: link.url, until })) }
          : own
            ? { type: "template" as const, name: own.name, run: () => adapter.sendTemplate(to, own.name, own.lang, [name, link.url, until]) }
            : general
              ? { type: "template" as const, name: general.name, run: () => adapter.sendTemplate(to, general.name, general.lang, [name, plan.file_no, `${link.docs} verification. Open ${link.url} and log in to DigiLocker (valid until ${until})`]) }
              : null;
      if (!send) [status, error] = ["skipped", "no approved WhatsApp template"];
      else {
        const res = await send.run();
        // whatsapp_messages is read by admin tools: never the live link.
        await logOutbound(session?.id ?? null, res, { messageType: send.type, textBody: `[${link.docs} link sent to ${name}]`, templateName: send.name });
        providerId = res.providerMessageId ?? null;
        [status, error] = !res.ok ? ["failed", res.error ?? "WhatsApp refused the message"] : providerId?.startsWith("dryrun-") ? ["skipped", "WhatsApp is in dry run on this server"] : ["sent", null];
      }
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  if (status !== "sent") console.warn(`[other-finance] ${plan.file_no}: ${link.docs} link on WhatsApp ${status}: ${error}`);
  try {
    const { logCustomerMessage } = await import("./customer-messages");
    await logCustomerMessage({ plan, kind: "verification_link", channel: "whatsapp", dedupeKey: `verification_link|${plan.id}|${Date.now()}`, phone, body: `${link.docs} link`, status, error, providerId });
  } catch (err) {
    console.error(`[other-finance] ${plan.file_no}: WhatsApp link not logged:`, err);
  }
  return status;
}
