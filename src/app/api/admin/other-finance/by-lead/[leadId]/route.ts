/** GET /api/admin/other-finance/by-lead/[leadId] — the OF file behind a lead (the lead page panel). */
import { adminCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { leads } from "@/lib/db/schema";
import { getPlanByLead } from "@/lib/other-finance/files";
import { isOtherFinance } from "@/lib/leads/payment-method";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (_req: Request, ctx: { params: Promise<{ leadId: string }> }) => {
  await adminCaller();
  const { leadId } = await ctx.params;
  const [plan, [lead]] = await Promise.all([
    getPlanByLead(leadId),
    db.select({ payment_method: leads.payment_method }).from(leads).where(eq(leads.id, leadId)).limit(1),
  ]);
  return ok({ plan: plan ? { id: plan.id, file_no: plan.file_no, status: plan.status } : null, other_finance: !!plan || isOtherFinance(lead?.payment_method) });
});
