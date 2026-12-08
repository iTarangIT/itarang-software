/**
 * E-404 — read-only report of leads that carry payment_method = 'other_finance'
 * from BEFORE 7 Dec 2026, when the web wizard labelled that value "iTarang
 * Finance" (27 Nov – 7 Dec) and the WhatsApp console let a dealer pick it while
 * it still meant an NBFC loan. Those files were routed to NBFCs; under the new
 * meaning they would be dealer-managed instalment plans — so they must NOT be
 * silently reinterpreted.
 *
 *   node --import tsx --env-file=.env.local scripts/verify-other-finance-legacy-leads.ts
 *
 * Prints one row per lead with its stage, loan application count and loan
 * sanction count, so the team can decide per lead: relabel to 'finance' (an
 * UPDATE the team runs by hand) or leave it. Nothing is written.
 */
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { leads, otherFinancePlans } from "@/lib/db/schema";

const CUTOVER = new Date("2026-12-07T00:00:00Z");

async function main() {
  const rows = await db
    .select({
      id: leads.id,
      reference_id: leads.reference_id,
      dealer_id: leads.dealer_id,
      customer: sql<string>`COALESCE(${leads.full_name}, ${leads.owner_name})`,
      created_at: leads.created_at,
      kyc_status: leads.kyc_status,
      workflow_step: leads.workflow_step,
      lead_source: leads.lead_source,
      applications: sql<number>`(SELECT COUNT(*)::int FROM loan_applications a WHERE a.lead_id = ${leads.id})`,
      sanctions: sql<number>`(SELECT COUNT(*)::int FROM loan_sanctions s WHERE s.lead_id = ${leads.id})`,
      of_file: otherFinancePlans.file_no,
    })
    .from(leads)
    .leftJoin(otherFinancePlans, eq(otherFinancePlans.lead_id, leads.id))
    .where(and(eq(leads.payment_method, "other_finance"), lt(leads.created_at, CUTOVER), isNull(otherFinancePlans.id)))
    .orderBy(leads.created_at);

  console.log(`Leads with payment_method='other_finance' created before ${CUTOVER.toISOString().slice(0, 10)} and WITHOUT an E-404 file: ${rows.length}`);
  console.table(
    rows.map((r) => ({
      ref: r.reference_id,
      customer: r.customer,
      dealer: r.dealer_id,
      created: r.created_at ? new Date(r.created_at).toISOString().slice(0, 10) : "",
      kyc: r.kyc_status,
      step: r.workflow_step,
      source: r.lead_source,
      loan_applications: r.applications,
      sanctions: r.sanctions,
    })),
  );
  const touchedByNbfc = rows.filter((r) => r.applications > 0 || r.sanctions > 0).length;
  console.log(`\n${touchedByNbfc} of them already reached an NBFC (loan application or sanction) → these meant iTarang Finance; relabel candidates.`);
  console.log(`Suggested (run by hand after review):\n  UPDATE leads SET payment_method = 'finance' WHERE id IN (...);`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
