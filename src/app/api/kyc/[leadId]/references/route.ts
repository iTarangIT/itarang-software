// E-407 (10 Dec 2026) — Step 2 reference contact numbers, both optional.
//
// GET  /api/kyc/[leadId]/references?for=customer|borrower
// PUT  /api/kyc/[leadId]/references  { for, reference_phone_1, reference_phone_2 }
//
// `for=customer` reads/writes leads.reference_phone_1/2; `for=borrower` the
// co-borrower row (co_borrowers). Blank clears a number. Never gates anything.

import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";

import { db } from "@/lib/db";
import { coBorrowers, leads } from "@/lib/db/schema";
import { requireLeadAccess } from "@/lib/auth/requireLeadAccess";
import { requireLeadWriter } from "@/lib/leads/actForDealerGuard";
import { recordKycStep } from "@/lib/kyc/kycEventLog";
import { normalizeReferencePhone } from "@/lib/kyc/optional-extra-docs";

type Who = "customer" | "borrower";
const whoOf = (v: unknown): Who => (v === "borrower" || v === "co_borrower" ? "borrower" : "customer");

async function readRefs(leadId: string, who: Who) {
  if (who === "borrower") {
    const [row] = await db
      .select({ reference_phone_1: coBorrowers.reference_phone_1, reference_phone_2: coBorrowers.reference_phone_2 })
      .from(coBorrowers)
      .where(eq(coBorrowers.lead_id, leadId))
      .limit(1);
    return row ?? null;
  }
  const [row] = await db
    .select({ reference_phone_1: leads.reference_phone_1, reference_phone_2: leads.reference_phone_2 })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);
  return row ?? null;
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ leadId: string }> }) {
  const { leadId } = await params;
  const gate = await requireLeadAccess(leadId);
  if (!gate.ok) return gate.response;
  const who = whoOf(req.nextUrl.searchParams.get("for"));
  const row = await readRefs(leadId, who);
  return NextResponse.json({
    success: true,
    data: { reference_phone_1: row?.reference_phone_1 ?? null, reference_phone_2: row?.reference_phone_2 ?? null },
  });
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ leadId: string }> }) {
  const { leadId } = await params;
  const leadGate = await requireLeadAccess(leadId);
  if (!leadGate.ok) return leadGate.response;
  const gate = await requireLeadWriter(leadId, req, leadGate.user);
  if (!gate.ok) return gate.response;

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ success: false, error: { message: "Invalid request" } }, { status: 400 });
  const who = whoOf(body.for);
  const p1 = normalizeReferencePhone(body.reference_phone_1);
  const p2 = normalizeReferencePhone(body.reference_phone_2);
  if (p1 === false || p2 === false) {
    return NextResponse.json(
      { success: false, error: { message: "A reference number must be a 10-digit mobile number (or left blank)." } },
      { status: 400 },
    );
  }

  const now = new Date();
  if (who === "borrower") {
    const updated = await db
      .update(coBorrowers)
      .set({ reference_phone_1: p1, reference_phone_2: p2, updated_at: now })
      .where(eq(coBorrowers.lead_id, leadId))
      .returning({ id: coBorrowers.id });
    if (!updated.length) {
      return NextResponse.json(
        { success: false, error: { message: "Save the co-borrower's details first." } },
        { status: 409 },
      );
    }
  } else {
    await db
      .update(leads)
      .set({ reference_phone_1: p1, reference_phone_2: p2, updated_at: now })
      .where(eq(leads.id, leadId));
  }

  await recordKycStep(
    gate.actor,
    `saved reference contact numbers${who === "borrower" ? " (co-borrower)" : ""}`,
  );
  return NextResponse.json({ success: true, data: { reference_phone_1: p1, reference_phone_2: p2 } });
}
