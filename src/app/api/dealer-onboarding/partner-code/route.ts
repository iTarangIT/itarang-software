import { NextResponse } from "next/server";

import { findExecutiveByCode } from "@/lib/trontek/applications";
import { hasTrontekTables } from "@/lib/trontek/tables";

// E-410 — GET ?code=TRN-RS01 — the company question on the dealer onboarding form.
//
// Open like the form itself (a dealer has no login yet), so it answers only
// whether Trontek onboarding is open and the executive's name for a valid code:
// no mobile, no manager, no id.
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    if (!(await hasTrontekTables())) return NextResponse.json({ success: true, available: false, executiveName: null });
    const executive = await findExecutiveByCode(new URL(req.url).searchParams.get("code"));
    return NextResponse.json({ success: true, available: true, executiveName: executive?.name ?? null });
  } catch (err) {
    console.error("[dealer-onboarding/partner-code]", err);
    return NextResponse.json({ success: false }, { status: 500 });
  }
}
