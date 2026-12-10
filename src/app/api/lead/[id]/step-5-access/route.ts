import { NextRequest, NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";

import { db } from "@/lib/db";
import { leads, loanSanctions } from "@/lib/db/schema";
import { requireRole } from "@/lib/auth-utils";
import { evaluateEnachGate } from "@/lib/nbfc/enach";
import { externalLenderName } from "@/lib/leads/bajaj-fallback-text";
// ID 183: dispatch is the file's dealer's. The iTarang house login on a file it pushed out may see Step 5 but not act (23 Oct); Admin / Sales Head acting for the dealer never.
import { dealerMayDispatch } from "@/lib/auth/requireLeadAccess";

// BRD V2 §4.0 — access gate for Step 5 (Loan Review + OTP + Dispatch).
//   loan_sanctioned → scenario A (OTP + dispatch)
//   loan_rejected   → scenario B (rejection banner + follow-up actions)
//   dispatched      → scenario C (post-OTP success, awaiting delivery)
//   sold (cash)     → not applicable, redirect home
//   sold (finance)  → terminal — read-only access still permitted
//   any other       → blocked with redirectTo

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireRole(["dealer"]);
    const { id: leadId } = await params;

    const [lead] = await db
      .select({
        id: leads.id,
        dealer_id: leads.dealer_id,
        kyc_status: leads.kyc_status,
        payment_method: leads.payment_method,
      })
      .from(leads)
      .where(eq(leads.id, leadId))
      .limit(1);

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

    const kycStatus = String(lead.kyc_status || "");

    // Other/Self Finance has nothing to do with the NBFCs: no sanction, no
    // lender dispatch OTP. Kartik review (10 Dec): Step 4 = the dealer's own
    // plan + customer OTP, Step 5 = down payment & dispatch — so Step 5 opens
    // once the customer confirmed the plan; before that it sends the dealer
    // back to Step 4.
    if (String(lead.payment_method || "").toLowerCase() === "other_finance") {
      let confirmed = false;
      try {
        const { getPlanByLead } = await import("@/lib/other-finance/files");
        const plan = await getPlanByLead(leadId);
        confirmed = !!plan && (["active", "closed"].includes(plan.status) || (plan.status === "approved" && !!plan.otp_verified_at));
      } catch { confirmed = false; }
      if (confirmed) {
        return NextResponse.json({ success: true, data: { allowed: true, otherFinance: true } });
      }
      return NextResponse.json({
        success: true,
        data: {
          allowed: false,
          redirectTo: `/dealer-portal/leads/${leadId}/product-selection`,
          reason: "Make the plan and get the customer's OTP at Step 4 first — dispatch opens here at Step 5 after that.",
        },
      });
    }

    // Cash sales complete at Step 4 — no Step 5.
    if (kycStatus === "sold" && String(lead.payment_method || "").toLowerCase() === "cash") {
      return NextResponse.json({
        success: true,
        data: {
          allowed: false,
          redirectTo: `/dealer-portal/leads/${leadId}`,
          reason: "Cash leads complete at Step 4. Step 5 is not applicable.",
        },
      });
    }

    if (kycStatus === "loan_sanctioned") {
      const [loan] = await db
        .select({
          id: loanSanctions.id,
          status: loanSanctions.status,
          sanctioned_at: loanSanctions.sanctioned_at,
          loan_approved_by: loanSanctions.loan_approved_by,
          external_lender: loanSanctions.external_lender,
        })
        .from(loanSanctions)
        .where(eq(loanSanctions.lead_id, leadId))
        .orderBy(desc(loanSanctions.created_at))
        .limit(1);

      // Addendum V0.2 §9.4 — E-NACH is a HARD disbursal gate for the winning
      // NBFC when opted in and not waived. Surface it so the dispatch action
      // can block until a mandate is registered (or the Credit officer waives).
      const enachGate = await evaluateEnachGate(leadId);

      return NextResponse.json({
        success: true,
        data: {
          allowed: true,
          scenario: "loan_sanctioned",
          loanSanctionId: loan?.id ?? null,
          sanctionedAt: loan?.sanctioned_at ?? null,
          sanctionedBy: loan?.loan_approved_by ?? null,
          // E-275 — outside-partner sanction (Bajaj Finance): no NBFC on the
          // lead, so nothing E-NACH-shaped applies; the OTP flow is unchanged.
          externalLender: loan?.external_lender ?? null,
          lenderName: externalLenderName(loan?.external_lender) ?? loan?.loan_approved_by ?? null,
          enachGate,
          dispatchBlocked: enachGate.required && !enachGate.satisfied,
        },
      });
    }

    if (kycStatus === "dispatched") {
      // Post-OTP intermediate state. Show the dispatch confirmation panel
      // with the Mark Delivered button + auto-finalize countdown.
      return NextResponse.json({
        success: true,
        data: {
          allowed: true,
          scenario: "dispatched",
        },
      });
    }

    if (kycStatus === "loan_rejected") {
      const [loan] = await db
        .select({
          id: loanSanctions.id,
          rejection_reason: loanSanctions.rejection_reason,
          loan_approved_by: loanSanctions.loan_approved_by,
          updated_at: loanSanctions.updated_at,
        })
        .from(loanSanctions)
        .where(eq(loanSanctions.lead_id, leadId))
        .orderBy(desc(loanSanctions.created_at))
        .limit(1);

      return NextResponse.json({
        success: true,
        data: {
          allowed: true,
          scenario: "loan_rejected",
          loanSanctionId: loan?.id ?? null,
          rejectionReason: loan?.rejection_reason ?? null,
          rejectedBy: loan?.loan_approved_by ?? null,
          rejectedAt: loan?.updated_at ?? null,
        },
      });
    }

    // Closed/cancelled leads — read-only redirect home.
    if (kycStatus === "closed_loan_rejected") {
      return NextResponse.json({
        success: true,
        data: {
          allowed: false,
          redirectTo: "/dealer-portal/leads",
          reason: "Lead is closed.",
        },
      });
    }

    // Blocked — redirect to last meaningful step.
    let redirectTo = `/dealer-portal/leads/${leadId}`;
    if (kycStatus === "pending_final_approval") {
      redirectTo = `/dealer-portal/leads/${leadId}/product-selection`;
    } else if (
      kycStatus === "step_3_cleared" ||
      kycStatus === "kyc_approved" ||
      kycStatus === "product_selection_in_progress"
    ) {
      redirectTo = `/dealer-portal/leads/${leadId}/product-selection`;
    }

    return NextResponse.json({
      success: true,
      data: {
        allowed: false,
        redirectTo,
        kycStatus,
        reason: `Step 5 is not available for kyc_status=${kycStatus}.`,
      },
    });
  } catch (error) {
    console.error("[Step 5 Access] Error:", error);
    const message = error instanceof Error ? error.message : "Access check failed";
    return NextResponse.json(
      { success: false, error: { message } },
      { status: 500 },
    );
  }
}
