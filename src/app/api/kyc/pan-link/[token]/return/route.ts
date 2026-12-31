import { NextRequest, NextResponse } from "next/server";

import { recordSystemKycStepOnce } from "@/lib/kyc/kycEventLog";
import { finishPanSession } from "@/lib/kyc/pan-link";
import { readPanLinkToken } from "@/lib/kyc/pan-link-token";
import { publicOrigin } from "@/lib/public-origin";

/**
 * DigiLocker sends the person back here. Nothing in the address is taken as the
 * PAN: it is read from Decentro, for the session this link opened.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const back = (how: string) => NextResponse.redirect(new URL(`/kyc/pan/${encodeURIComponent(token)}?back=${how}`, publicOrigin({ req })));
  const link = readPanLinkToken("open", token);
  if (!link) return back("1"); // the page says that the link has expired
  const q = req.nextUrl.searchParams;
  try {
    const outcome = await finishPanSession(link, { status: q.get("status"), txn: q.get("initiation_decentro_transaction_id") });
    if (outcome === "saved") {
      const who = link.applicant === "co_borrower" ? " (co-borrower)" : "";
      await recordSystemKycStepOnce(link.leadId, `PAN received from DigiLocker${who}`, `pan-link:${link.applicant}:${link.expiresAt.getTime()}`);
      // Other/Self Finance: charge the check, move the file on, tell the dealer and iTarang.
      if (link.applicant === "primary") {
        const { afterPanLink } = await import("@/lib/other-finance/auto-verify");
        void afterPanLink(link.leadId, `pan-link:${link.leadId}:${link.expiresAt.getTime()}`);
      }
    }
    return back(outcome === "no_pan" ? "nopan" : outcome === "problem" ? "retry" : "1");
  } catch (error) {
    console.error(`[PAN link return] ${link.leadId}:`, error);
    return back("retry");
  }
}
