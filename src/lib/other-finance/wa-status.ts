/**
 * Other/Self Finance — which WhatsApp templates are ready on THIS server, and a
 * test send of any of them (E-409). "Ready" is what the CRM knows: the key in
 * WA_TEMPLATES_APPROVED (or its env override) for dealer alerts, the approved
 * text in Settings › EMI messages for customer reminders.
 */
import { resolveTemplate, WA_TEMPLATES } from "@/lib/whatsapp/templates";
import { mobile10, type EmiMessageKind } from "@/lib/emi-messages/rules";
import { OfError } from "./errors";
import { OF_REMINDER_KINDS, OF_TEMPLATE_BODIES, OF_WA_EVENTS, type OfWaMessage } from "./wa-config";

export interface OfTemplateStatus {
  message: OfWaMessage;
  audience: "dealer" | "customer";
  /** The message's own template; null = it only has the general one. */
  name: string | null;
  ready: boolean;
  /** The text as registered, for the configuration page. */
  text: string | null;
}

export async function ofTemplateStatus(): Promise<{ general: { name: string; ready: boolean }; templates: OfTemplateStatus[] }> {
  const { getEmiMessagesSettings } = await import("@/lib/emi-messages/settings");
  const emi = await getEmiMessagesSettings();
  const general = resolveTemplate("lead_action");
  return {
    general: { name: general?.name ?? WA_TEMPLATES.lead_action.name, ready: !!general },
    templates: [
      ...OF_WA_EVENTS.map((e) => {
        const r = e.dedicated ? resolveTemplate(e.dedicated) : null;
        return {
          message: e.key,
          audience: e.audience ?? ("dealer" as const),
          name: e.dedicated ? (r?.name ?? WA_TEMPLATES[e.dedicated].name) : null,
          ready: !!r,
          text: e.dedicated ? OF_TEMPLATE_BODIES[e.dedicated as keyof typeof OF_TEMPLATE_BODIES].body : null,
        };
      }),
      ...OF_REMINDER_KINDS.map(({ key }) => {
        const m = emi.messages[key];
        return { message: key, audience: "customer" as const, name: m.waTemplate.trim() || null, ready: !!m.text && !!m.waTemplate.trim(), text: m.text ?? m.pendingText };
      }),
    ],
  };
}

/** Send one message's own template with sample values to a phone the user types. */
export async function sendOfTemplateTest(message: OfWaMessage, phoneRaw: string): Promise<{ status: string; error: string | null }> {
  const phone = mobile10(phoneRaw);
  if (!phone) throw new OfError("Give a 10-digit Indian mobile number.", 400, "bad_phone");
  if (OF_REMINDER_KINDS.some((k) => k.key === message)) {
    const { sendEmiTestMessages } = await import("@/lib/emi-messages/run");
    const [r] = await sendEmiTestMessages({ phone, kinds: [message as EmiMessageKind], whatsapp: true, sms: false });
    return { status: r?.status ?? "skipped", error: r?.error ?? null };
  }
  const key = OF_WA_EVENTS.find((e) => e.key === message)?.dedicated;
  if (!key) throw new OfError("This message uses the general template — it has no template of its own to test.", 400, "no_template");
  const tpl = resolveTemplate(key);
  if (!tpl) throw new OfError(`${WA_TEMPLATES[key].name} is not marked approved on this server yet (WA_TEMPLATES_APPROVED).`, 409, "not_approved");
  const { getAdapter } = await import("@/lib/whatsapp");
  const example = OF_TEMPLATE_BODIES[key as keyof typeof OF_TEMPLATE_BODIES].example;
  let r;
  if (key === "of_payment_receipt") {
    const [{ receiptGstPct, receiptPdf }, { testReceipt }] = await Promise.all([import("./receipts"), import("./receipt-rules")]);
    const pdf = await receiptPdf(testReceipt({ dealerCode: "TEST", dealerName: "Sample dealer", gstin: null, gstPct: await receiptGstPct() }));
    if (!pdf) return { status: "failed", error: "the receipt PDF could not be made on this server" };
    r = await getAdapter().sendTemplateWithImageHeader(`91${phone}`, tpl.name, tpl.lang, example, { bytes: pdf, mimeType: "application/pdf", filename: "TEST-receipt.pdf" });
  } else if (key === "of_emi_receipt") {
    const [{ emiReceiptPdf }, { testEmiReceipt }] = await Promise.all([import("./emi-receipts"), import("./emi-receipt-rules")]);
    const pdf = await emiReceiptPdf(testEmiReceipt());
    if (!pdf) return { status: "failed", error: "the receipt PDF could not be made on this server" };
    r = await getAdapter().sendTemplateWithImageHeader(`91${phone}`, tpl.name, tpl.lang, example, { bytes: pdf, mimeType: "application/pdf", filename: "TEST-receipt.pdf" });
  } else r = await getAdapter().sendTemplate(`91${phone}`, tpl.name, tpl.lang, example);
  if (!r.ok) return { status: "failed", error: r.error ?? "send failed" };
  return r.providerMessageId ? { status: "sent", error: null } : { status: "skipped", error: "not sent (dry run or not the live site)" };
}
