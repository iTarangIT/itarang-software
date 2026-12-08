import { NextRequest, NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";

import { db } from "@/lib/db";
import {
  leads,
  productCategories,
  productSelections,
  products,
  kycVerificationMetadata,
} from "@/lib/db/schema";
import { requireRole } from "@/lib/auth-utils";
import { ACT_FOR_DEALER_ROLES } from "@/lib/leads/actForDealer";
import { gateLeadActor } from "@/lib/leads/actForDealerGuard";

// BRD V2 Part E §2.1 — access gate for Step 4 Product Selection.
//   Finance path: allowed only when kyc_status is step_3_cleared or kyc_approved
//   Cash path:    allowed immediately after Step 1 when payment_method='cash'
//   Otherwise:    blocked, with a redirectTo pointing at the last valid step.

const FINANCE_UNLOCKED = new Set(["step_3_cleared", "kyc_approved"]);
const STEP_3_STATES = new Set([
  "awaiting_additional_docs",
  "awaiting_co_borrower_kyc",
  "awaiting_co_borrower_replacement",
  "awaiting_doc_reupload",
  "awaiting_both",
  "pending_itarang_reverification",
]);
// Step 3 has been submitted but admin hasn't decided yet. BRD blocks
// editing until admin clears, but the dealer can preview Step 4 in
// read-only mode by clicking the progress arrow forward.
const STEP_3_AWAITING_ADMIN_STATES = new Set([
  "pending_itarang_verification",
  "pending_itarang_reverification",
  "awaiting_additional_docs",
  "awaiting_co_borrower_kyc",
  "awaiting_co_borrower_replacement",
  "awaiting_doc_reupload",
  "awaiting_both",
]);

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireRole(["dealer", ...ACT_FOR_DEALER_ROLES]);
    const { id: leadId } = await params;

    const [lead] = await db
      .select({
        id: leads.id,
        dealer_id: leads.dealer_id,
        uploader_id: leads.uploader_id,
        full_name: leads.full_name,
        payment_method: leads.payment_method,
        interest_level: leads.interest_level,
        kyc_status: leads.kyc_status,
        product_category_id: leads.product_category_id,
        product_type_id: leads.product_type_id,
        primary_product_id: leads.primary_product_id,
        requested_loan_amount: leads.requested_loan_amount,
        recalled_at: leads.recalled_at,
        recall_note: leads.recall_note,
        resubmitted_at: leads.resubmitted_at,
      })
      .from(leads)
      .where(eq(leads.id, leadId))
      .limit(1);

    // 14 Oct: this gate checked the role only, so any dealer login could read
    // any file's Step 4 state by id. Same rule as the other lead routes: the
    // owning dealer, the house on a file it pushed out (full access — 16 Oct
    // evening, user), or Admin / Sales Head acting for the dealer from the
    // CRM panel. "Not found" and "not yours" answer alike.
    const gate = lead ? await gateLeadActor(user, lead) : null;
    if (!lead || !gate?.ok) {
      return NextResponse.json(
        { success: false, error: { message: "Lead not found" } },
        { status: 404 },
      );
    }
    // Everyone who passes the gate may change Step 4 (the house too, since
    // 16 Oct evening); kept as a flag for the read-only branches below.
    const viewOnly = false;

    // final_decision lives on kyc_verification_metadata (NOT on leads). The
    // admin "final decision" writes it there, and the Step-3 client already
    // reads it to compute step3Cleared; fetch it so this gate honours the same
    // signal instead of only leads.kyc_status.
    const [kycMeta] = await db
      .select({ final_decision: kycVerificationMetadata.final_decision })
      .from(kycVerificationMetadata)
      .where(eq(kycVerificationMetadata.lead_id, leadId))
      .limit(1);

    const paymentMode = String(lead.payment_method || "").toLowerCase();
    const kycStatus = String(lead.kyc_status || "");
    const finalDecision = String(kycMeta?.final_decision || "").toLowerCase();
    const customerName = lead.full_name || null;
    const isHot = String(lead.interest_level || "").toLowerCase() === "hot";

    // Warm/Cold leads are parked at Step 1 — Step 4 is only available once
    // the lead is promoted to Hot. Block entry up front regardless of path.
    if (!isHot) {
      return NextResponse.json({
        success: true,
        data: {
          allowed: false,
          redirectTo: "/dealer-portal/leads",
          reason: "Step 4 is only available for Hot leads. Promote this lead to Hot to proceed.",
        },
      });
    }

    // Resolve category id → human-readable name when possible. The
    // inventory APIs still filter by id (we keep `category` as the id
    // for back-compat); `categoryName` is added purely for display.
    let categoryName: string | null = null;
    if (lead.product_category_id) {
      const [cat] = await db
        .select({ name: productCategories.name })
        .from(productCategories)
        .where(eq(productCategories.id, lead.product_category_id))
        .limit(1);
      if (cat) categoryName = cat.name;
    }

    // Step 1's "Product Type" dropdown writes lead.primary_product_id
    // (FK → products.id). lead.product_type_id remains unused. Resolve
    // primary_product_id → display name + sku so Step 4 can show the
    // exact product chosen at Step 1 and filter inventory by it.
    let productTypeName: string | null = null;
    let productSku: string | null = null;
    if (lead.primary_product_id) {
      const [prod] = await db
        .select({
          name: products.name,
          sku: products.sku,
          voltage_v: products.voltage_v,
          capacity_ah: products.capacity_ah,
        })
        .from(products)
        .where(eq(products.id, lead.primary_product_id))
        .limit(1);
      if (prod) {
        const specs = [
          prod.voltage_v ? `${prod.voltage_v}V` : null,
          prod.capacity_ah ? `${prod.capacity_ah}Ah` : null,
        ]
          .filter(Boolean)
          .join(" / ");
        productTypeName = specs ? `${prod.name} — ${specs}` : prod.name;
        productSku = prod.sku;
      }
    }

    // Most-recent product_selection row (set once the dealer submits Step 4).
    // Returned so the page can rehydrate the dealer's prior battery / charger /
    // paraphernalia / margin choices instead of relying on browser localStorage,
    // which is lost across devices, incognito sessions, or cache clears.
    const [priorSelectionRow] = await db
      .select({
        id: productSelections.id,
        battery_serial: productSelections.battery_serial,
        charger_serial: productSelections.charger_serial,
        paraphernalia: productSelections.paraphernalia,
        paraphernalia_lines: productSelections.paraphernalia_lines,
        category: productSelections.category,
        // E-103 renamed the column to `model_number`; the client still expects
        // `sub_category` in the response, so alias on the way out.
        sub_category: productSelections.model_number,
        battery_price: productSelections.battery_price,
        charger_price: productSelections.charger_price,
        paraphernalia_cost: productSelections.paraphernalia_cost,
        dealer_margin: productSelections.dealer_margin,
        dealer_margin_gst_percent: productSelections.dealer_margin_gst_percent,
        dealer_margin_gst_amount: productSelections.dealer_margin_gst_amount,
        final_price: productSelections.final_price,
        battery_gross: productSelections.battery_gross,
        battery_gst_percent: productSelections.battery_gst_percent,
        battery_gst_amount: productSelections.battery_gst_amount,
        battery_net: productSelections.battery_net,
        charger_gross: productSelections.charger_gross,
        charger_gst_percent: productSelections.charger_gst_percent,
        charger_gst_amount: productSelections.charger_gst_amount,
        charger_net: productSelections.charger_net,
        gross_subtotal: productSelections.gross_subtotal,
        gst_subtotal: productSelections.gst_subtotal,
        net_subtotal: productSelections.net_subtotal,
        admin_decision: productSelections.admin_decision,
        submitted_at: productSelections.submitted_at,
        // E-208 — Step-4 pre-sanction document bucket, so the dealer's uploads
        // hydrate when resuming a draft / re-opening a submitted selection.
        pre_sanction_doc_urls: productSelections.pre_sanction_doc_urls,
      })
      .from(productSelections)
      .where(eq(productSelections.lead_id, leadId))
      .orderBy(desc(productSelections.created_at))
      .limit(1);
    const priorSelection = priorSelectionRow ?? null;

    const sharedFields = {
      dealerId: lead.dealer_id,
      customerName,
      category: lead.product_category_id,
      categoryName,
      productId: lead.primary_product_id,
      productTypeName,
      productSku,
      priorSelection,
      // E-275 — "Up to how much loan do you want?" answer, if already given.
      requestedLoanAmount: lead.requested_loan_amount ?? null,
      // E-275 — recall banner inputs. Active while recalled_at is set and the
      // file has not been resubmitted since.
      recalledAt: lead.recalled_at ?? null,
      recallNote: lead.recall_note ?? null,
      resubmittedAt: lead.resubmitted_at ?? null,
    };

    // Cash path — unlocked right after Step 1
    if (paymentMode === "cash") {
      return NextResponse.json({
        success: true,
        data: {
          allowed: true,
          paymentMode: "cash",
          ...sharedFields,
          readOnly: viewOnly,
          kycStatus,
        },
      });
    }

    // Other/Self Finance (9 Dec): the dealer lends, so Step 4 is the dealer's
    // own plan (battery, price, down payment, tenure, interest → customer OTP →
    // dispatch) on the Other/Self Finance file — never iTarang loan products,
    // and never the NBFC auto-routing below. The page renders the file's plan
    // steps; the file itself says whether iTarang has approved yet.
    if (paymentMode === "other_finance") {
      return NextResponse.json({
        success: true,
        data: {
          allowed: true,
          paymentMode: "finance",
          otherFinance: true,
          ...sharedFields,
          readOnly: viewOnly,
          kycStatus,
        },
      });
    }

    // Finance path — requires KYC cleared, OR an admin final approval on
    // record. The Step-3 page unlocks "Next: Product Selection" when
    // final_decision === 'approved' even if leads.kyc_status hasn't propagated
    // from the admin's approval (see borrower-consent step3Cleared). Honour the
    // same signal here so the dealer is never shown a Next button that this
    // gate then rejects with a dead-end error.
    if (FINANCE_UNLOCKED.has(kycStatus) || finalDecision === "approved") {
      // Once the dealer has SUBMITTED Step 4 (the product selection + file went
      // to admin/NBFC), freeze the cards in their selected state even if
      // kyc_status still reads as an unlocked value — only the pre-sanction
      // bucket stays editable (handled client-side). `submitted_at` is set only
      // by submit-product-selection (drafts keep it null), so this never freezes
      // an in-progress draft.
      const alreadySubmitted = !!priorSelection?.submitted_at;
      // E-390 — the iTarang admin's dealer check must clear before the file can
      // be sent to a lender: preview only, with the reason on the banner.
      const { nbfcRoutingBlock } = await import("@/lib/leads/dealer-assignment");
      const dealerCheckBlock = alreadySubmitted ? null : await nbfcRoutingBlock(leadId);
      // E-391 — a lead that reached Step 4 before its routing rule existed is
      // sent now; the page then shows it read-only.
      if (!alreadySubmitted && !dealerCheckBlock) {
        const { autoRouteLead } = await import("@/lib/leads/nbfc-routing");
        const routed = await autoRouteLead(leadId, { trigger: "step4_page" });
        if (routed.routed) {
          return NextResponse.json({
            success: true,
            data: {
              allowed: true,
              paymentMode: "finance",
              ...sharedFields,
              readOnly: true,
              kycStatus: "pending_final_approval",
              reason: `Sent to ${routed.nbfcName} — ${routed.productName} automatically by an iTarang routing rule.`,
            },
          });
        }
      }
      return NextResponse.json({
        success: true,
        data: {
          allowed: true,
          paymentMode: "finance",
          ...sharedFields,
          readOnly: alreadySubmitted || viewOnly || !!dealerCheckBlock,
          kycStatus,
          ...(dealerCheckBlock ? { reason: dealerCheckBlock, dealerCheckBlock } : {}),
        },
      });
    }

    // Post-Step-4 states: still consider Step 4 "open" for viewing the
    // submitted product — but read-only. Client decides rendering.
    if (
      kycStatus === "pending_final_approval" ||
      kycStatus === "loan_sanctioned" ||
      kycStatus === "loan_rejected"
    ) {
      return NextResponse.json({
        success: true,
        data: {
          allowed: true,
          paymentMode: "finance",
          ...sharedFields,
          readOnly: true,
          kycStatus,
        },
      });
    }

    // Step 3 submitted, admin review still pending. Dealer can preview
    // Step 4 in read-only mode but cannot submit until admin clears KYC.
    if (STEP_3_AWAITING_ADMIN_STATES.has(kycStatus)) {
      return NextResponse.json({
        success: true,
        data: {
          allowed: true,
          paymentMode: "finance",
          ...sharedFields,
          readOnly: true,
          kycStatus,
          reason:
            "Step 3 is under admin review. Step 4 is preview-only until KYC is approved.",
        },
      });
    }

    // Redirect routing
    let redirectTo = `/dealer-portal/leads/${leadId}`;
    if (STEP_3_STATES.has(kycStatus)) {
      redirectTo = `/dealer-portal/leads/${leadId}/borrower-consent`;
    } else if (kycStatus === "not_started" || kycStatus === "draft" || kycStatus === "in_progress") {
      redirectTo = `/dealer-portal/leads/${leadId}/kyc`;
    } else if (kycStatus === "kyc_rejected" || kycStatus === "sold") {
      redirectTo = `/dealer-portal/leads/${leadId}`;
    }

    return NextResponse.json({
      success: true,
      data: {
        allowed: false,
        redirectTo,
        kycStatus,
        reason: `Lead kyc_status=${kycStatus} does not permit Step 4 entry`,
      },
    });
  } catch (error) {
    console.error("[Step 4 Access] Error:", error);
    const message = error instanceof Error ? error.message : "Access check failed";
    return NextResponse.json(
      { success: false, error: { message } },
      { status: 500 },
    );
  }
}
