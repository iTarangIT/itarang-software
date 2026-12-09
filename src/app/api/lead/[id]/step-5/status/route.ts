import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";

import { db } from "@/lib/db";
import {
  deployedAssets,
  inventory,
  leads,
  loanSanctions,
  otpConfirmations,
  productSelections,
} from "@/lib/db/schema";
import { requireRole } from "@/lib/auth-utils";
// ID 183 (16 Oct): dispatch is the file's dealer's — and, since 16 Oct evening, the iTarang house login on a file it pushed out; never Admin / Sales Head acting for the dealer.
import { dealerMayDispatch } from "@/lib/auth/requireLeadAccess";
import { dispatchToSoldDays } from "@/lib/sales/dispatchToSold";
import { nextAutoDeliveredAt } from "@/lib/sales/dispatchToSoldSchedule";

// Consolidated Step 5 state for the dealer page: loan details + product
// summary + active OTP session (if any).

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireRole(["dealer"]);
    const { id: leadId } = await params;

    const [lead] = await db.select().from(leads).where(eq(leads.id, leadId)).limit(1);
    if (!lead) {
      return NextResponse.json(
        { success: false, error: { message: "Lead not found" } },
        { status: 404 },
      );
    }
    if (!(await dealerMayDispatch(user, lead.dealer_id, leadId))) {
      return NextResponse.json(
        { success: false, error: { message: "Access denied" } },
        { status: 403 },
      );
    }

    const [selection] = await db
      .select()
      .from(productSelections)
      .where(eq(productSelections.lead_id, leadId))
      .orderBy(desc(productSelections.created_at))
      .limit(1);

    const [loan] = await db
      .select()
      .from(loanSanctions)
      .where(eq(loanSanctions.lead_id, leadId))
      .orderBy(desc(loanSanctions.created_at))
      .limit(1);

    const [otp] = await db
      .select()
      .from(otpConfirmations)
      .where(
        and(
          eq(otpConfirmations.lead_id, leadId),
          eq(otpConfirmations.is_used, false),
        ),
      )
      .orderBy(desc(otpConfirmations.created_at))
      .limit(1);

    const maskedPhone = lead.phone
      ? `XXXXXX${String(lead.phone).slice(-4)}`
      : null;

    // Scenario derived from kyc_status — drives which Step 5 screen renders.
    const scenario =
      lead.kyc_status === "loan_sanctioned"
        ? "loan_sanctioned"
        : lead.kyc_status === "loan_rejected"
          ? "loan_rejected"
          : lead.kyc_status === "dispatched"
            ? "dispatched"
            : null;

    // For dispatched / sold leads, look up the warranty + dispatch_date so the
    // page can render the "Mark Delivered" panel with an auto-finalize ETA.
    let dispatchInfo: {
      warrantyId: string;
      warrantyEnd: string | null;
      dispatchDate: string | null;
      autoSoldAt: string | null;
    } | null = null;

    if (
      (lead.kyc_status === "dispatched" || lead.kyc_status === "sold") &&
      selection?.battery_serial
    ) {
      const [asset] = await db
        .select({
          id: deployedAssets.id,
          warranty_end_date: deployedAssets.warranty_end_date,
        })
        .from(deployedAssets)
        .where(eq(deployedAssets.serial_number, selection.battery_serial))
        .limit(1);
      const [batteryRow] = await db
        .select({ dispatch_date: inventory.dispatch_date })
        .from(inventory)
        .where(eq(inventory.serial_number, selection.battery_serial))
        .limit(1);
      if (asset) {
        const dispatchDate = batteryRow?.dispatch_date ?? null;
        // ID 220: the 09:30 IST daily run that will really move it, not
        // dispatch + 1 day (an afternoon dispatch moves two mornings later).
        const autoSoldAt = dispatchDate
          ? nextAutoDeliveredAt(new Date(dispatchDate), dispatchToSoldDays()).toISOString()
          : null;
        dispatchInfo = {
          warrantyId: asset.id,
          warrantyEnd: asset.warranty_end_date
            ? new Date(asset.warranty_end_date).toISOString()
            : null,
          dispatchDate: dispatchDate ? new Date(dispatchDate).toISOString() : null,
          autoSoldAt,
        };
      }
    }

    // 9 Dec 2026 — Other/Self Finance: what the wallet pays at dispatch, and
    // whether it can (only while the battery has not gone out yet).
    const walletGate =
      scenario === "loan_sanctioned"
        ? await import("@/lib/other-finance/dispatch-wallet-gate").then((m) => m.dispatchWalletGate(lead))
        : null;

    return NextResponse.json({
      success: true,
      data: {
        leadStatus: lead.kyc_status,
        scenario,
        paymentMethod: lead.payment_method,
        phone: maskedPhone,
        productSelection: selection ?? null,
        loanSanction: loan
          ? {
              ...loan,
              decided_at: loan.sanctioned_at ?? loan.updated_at ?? null,
            }
          : null,
        otp: otp
          ? {
              id: otp.id,
              sendCount: otp.send_count,
              attemptCount: otp.attempt_count,
              maxSends: 3,
              expiresAt: otp.expires_at,
              lockedUntil: otp.locked_until,
              isUsed: otp.is_used,
            }
          : null,
        dispatch: dispatchInfo,
        walletGate: walletGate?.applies ? walletGate : null,
      },
    });
  } catch (error) {
    console.error("[Step 5 Status] Error:", error);
    const message = error instanceof Error ? error.message : "Failed to load Step 5 state";
    return NextResponse.json(
      { success: false, error: { message } },
      { status: 500 },
    );
  }
}
