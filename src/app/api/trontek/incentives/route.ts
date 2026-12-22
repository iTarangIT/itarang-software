// Trontek incentives, phase 1 (22 Dec 2026).
//   GET  ?executiveId=…  one executive's ledger (Trontek logins: their own team only)
//   POST { action: "release", executiveId, amount, reference, note? }  voucher sent by hand
//   POST { action: "adjust",  executiveId, amount (±), reason }        manual correction
// POST is iTarang's only: Sales Head, CEO, admin.
import { z } from "zod";

import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { parseAmount, referenceProblem } from "@/lib/trontek/incentiveRules";
import { executiveLedger, recordAdjustment, recordRelease } from "@/lib/trontek/incentives";
import { trontekScopeFor } from "@/lib/trontek/scope";
import { scopeCoversExecutive } from "@/lib/trontek/scopeRules";
import { hasTrontekTables } from "@/lib/trontek/tables";
import { TRONTEK_ADMIN_ROLES } from "@/lib/trontek/team";

export const dynamic = "force-dynamic";

const uuid = z.string().uuid();

export const GET = withErrorHandler(async (req: Request) => {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const executiveId = new URL(req.url).searchParams.get("executiveId");
  const scope = await trontekScopeFor(user);
  if (!scope || !(await hasTrontekTables()) || !uuid.safeParse(executiveId).success || !scopeCoversExecutive(scope, executiveId)) {
    return errorResponse("That sales executive is not in your team.", 404);
  }
  return successResponse(await executiveLedger(executiveId as string));
});

const release = z.object({
  action: z.literal("release"),
  executiveId: uuid,
  amount: z.unknown(),
  reference: z.string().max(200),
  note: z.string().max(500).optional(),
});
const adjust = z.object({
  action: z.literal("adjust"),
  executiveId: uuid,
  amount: z.unknown(),
  reason: z.string().trim().min(5, "Write the reason (at least 5 characters).").max(500),
});

export const POST = withErrorHandler(async (req: Request) => {
  const user = await requireRole(TRONTEK_ADMIN_ROLES);
  if (!(await hasTrontekTables())) return errorResponse("The Trontek module is not set up on this environment yet.", 503);
  const body = await req.json().catch(() => null);

  if (body?.action === "release") {
    const r = release.safeParse(body);
    if (!r.success) return errorResponse(r.error.issues[0]?.message ?? "Check the details", 400);
    const amount = parseAmount(r.data.amount);
    if (amount === null) return errorResponse("Enter the voucher amount in rupees, e.g. 500.", 400);
    const refProblem = referenceProblem(r.data.reference);
    if (refProblem) return errorResponse(refProblem, 400);
    return successResponse(await recordRelease({ executiveId: r.data.executiveId, amount, reference: r.data.reference, note: r.data.note, by: user.id }), 201);
  }
  if (body?.action === "adjust") {
    const a = adjust.safeParse(body);
    if (!a.success) return errorResponse(a.error.issues[0]?.message ?? "Check the details", 400);
    const amount = parseAmount(a.data.amount, { signed: true });
    if (amount === null) return errorResponse("Enter the amount in rupees: positive to add, negative (e.g. -300) to take back.", 400);
    await recordAdjustment({ executiveId: a.data.executiveId, amount, reason: a.data.reason, by: user.id });
    return successResponse({ ok: true }, 201);
  }
  return errorResponse("Unknown action.", 400);
});
