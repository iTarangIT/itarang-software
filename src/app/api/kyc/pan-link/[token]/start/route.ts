import { NextRequest, NextResponse } from "next/server";

import { startPanSession } from "@/lib/kyc/pan-link";
import { readPanLinkToken } from "@/lib/kyc/pan-link-token";
import { publicOrigin } from "@/lib/public-origin";

/** The customer pressed Continue on /kyc/pan/<token>. The signed token is the credential. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const link = readPanLinkToken("open", token);
  if (!link) return NextResponse.json({ error: "This link has expired. Ask iTarang for a new one." }, { status: 410 });
  try {
    const r = await startPanSession(link, token, publicOrigin({ req }));
    return "url" in r ? NextResponse.json({ url: r.url }) : NextResponse.json({ error: r.error }, { status: r.status });
  } catch (error) {
    console.error("[PAN link start] Error:", error);
    return NextResponse.json({ error: "DigiLocker did not open. Please try again in a few minutes." }, { status: 500 });
  }
}
