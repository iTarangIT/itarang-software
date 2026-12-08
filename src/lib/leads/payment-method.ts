/**
 * Which payment methods send a customer file to the iTarang NBFCs (Step 4
 * lender choice, automatic lender selection, WhatsApp Step 4, loan-amount ask).
 *
 * 27 Nov 2026 — "Other Finance" was treated like "iTarang Finance" for a
 * while. 7 Dec 2026 (docs/other-finance-plan-v3.html): Other Finance is the
 * DEALER-managed instalment plan — iTarang verifies the customer, the dealer
 * lends and collects — so it no longer goes to the NBFCs. Documents + consent
 * are still collected (see the finance lists elsewhere); only lender routing
 * (Step 4, loan-amount ask, automatic lender selection) is skipped.
 *
 * Leads created by the web wizard between 27 Nov and 7 Dec carry
 * 'other_finance' while meaning iTarang Finance — see
 * scripts/verify-other-finance-legacy-leads.ts for the one-off relabel.
 */
export const NBFC_ROUTED_PAYMENT_METHODS: ReadonlySet<string> = new Set(["finance"]);

/** True when the dealer finances the customer and iTarang only verifies (E-404). */
export function isOtherFinance(paymentMethod: string | null | undefined): boolean {
  return String(paymentMethod ?? "").trim().toLowerCase() === "other_finance";
}

/** True when this file's loan goes through the iTarang NBFCs. */
export function routesToNbfc(paymentMethod: string | null | undefined): boolean {
  return NBFC_ROUTED_PAYMENT_METHODS.has(String(paymentMethod ?? "").trim().toLowerCase());
}
