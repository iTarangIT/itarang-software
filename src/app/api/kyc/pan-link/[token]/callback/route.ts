import { NextRequest, NextResponse } from "next/server";

import { recordSystemKycStepOnce } from "@/lib/kyc/kycEventLog";
import { receivePanCallback } from "@/lib/kyc/pan-link";
import { readPanLinkToken } from "@/lib/kyc/pan-link-token";

/**
 * Decentro posts the PAN here. Decentro signs nothing, so the address itself is
 * signed: only Decentro is given it, and the customer's own link is a different
 * kind of token that is refused here.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const link = readPanLinkToken("callback", token);
  if (!link) return NextResponse.json({ ok: false }, { status: 401 });
  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json({ ok: false }, { status: 400 });
  try {
    const outcome = await receivePanCallback(link, body);
    if (outcome === "saved") {
      const who = link.applicant === "co_borrower" ? " (co-borrower)" : "";
      await recordSystemKycStepOnce(link.leadId, `PAN received from DigiLocker${who}`, `pan-link:${link.applicant}:${link.expiresAt.getTime()}`);
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error(`[PAN link callback] ${link.leadId}:`, error);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
