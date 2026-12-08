/**
 * Other Finance — the two hooks the existing lead / KYC routes call. Both are
 * best-effort: an Other Finance failure must never break Step 1 or consent.
 */
import { isOtherFinance } from "@/lib/leads/payment-method";

/** Step 1 saved (web). Opens the file when the payment method is Other Finance. */
export async function afterLeadSaved(args: {
  leadId: string | null | undefined;
  dealerCode: string | null | undefined;
  paymentMethod: string | null | undefined;
  userId?: string | null;
  channel?: "web" | "whatsapp";
}): Promise<{ planId: string; fileNo: string } | null> {
  if (!args.leadId || !args.dealerCode || !isOtherFinance(args.paymentMethod)) return null;
  try {
    const { openFile } = await import("./files");
    const plan = await openFile({ leadId: args.leadId, dealerCode: args.dealerCode, channel: args.channel ?? "web", createdBy: args.userId ?? null });
    return { planId: plan.id, fileNo: plan.file_no };
  } catch (err) {
    const e = err as { code?: string; message?: string };
    if (e?.code === "dealer_not_enabled") {
      console.warn(`[other-finance] lead ${args.leadId}: dealer ${args.dealerCode} not enabled — file not opened`);
    } else {
      console.error("[other-finance] openFile failed:", err);
    }
    return null;
  }
}

/** Consent verified / signed consent stored / submitted for verification. */
export async function afterConsentOrSubmit(leadId: string, trigger: "consent" | "document" = "consent"): Promise<void> {
  try {
    const { advanceByLead } = await import("./files");
    await advanceByLead(leadId, trigger);
  } catch (err) {
    console.error("[other-finance] advance after consent failed:", err);
  }
}
