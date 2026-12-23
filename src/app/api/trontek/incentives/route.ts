// Trontek incentives, phase 1 (22 Dec 2026).
//   GET  ?executiveId=…  one executive's ledger (Trontek logins: their own team only)
//   POST { action: "release", executiveId, amount, voucher?, note? }   voucher sent by hand
//   POST { action: "adjust",  executiveId, amount (±), reason }        manual correction
// release: Sales Head, CEO, admin and Trontek management (22 Dec 2026).
// adjust: iTarang only. The voucher (coupon code or link) is optional; the
// executive sees it on their own login, a Trontek sales manager does not.
import { z } from "zod";

import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { AUTO_INCENTIVES, INCENTIVE_RELEASE_ROLES, parseAmount, voucherForViewer, voucherProblem } from "@/lib/trontek/incentiveRules";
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
  const lines = await executiveLedger(executiveId as string);
  return successResponse(lines.map((l) => {
    const v = voucherForViewer(l.voucherReference, user.role);
    return { ...l, voucherReference: v.voucher, voucherHidden: v.voucherHidden };
  }));
});


const release = z.object({
  action: z.literal("release"),
  executiveId: uuid,
  amount: z.unknown(),
  voucher: z.string().max(600).nullish(),
  note: z.string().max(500).optional(),
});
const adjust = z.object({
  action: z.literal("adjust"),
  executiveId: uuid,
  amount: z.unknown(),
  reason: z.string().trim().min(5, "Write the reason (at least 5 characters).").max(500),
});

export const POST = withErrorHandler(async (req: Request) => {
  const user = await requireRole([...INCENTIVE_RELEASE_ROLES]);
  if (!AUTO_INCENTIVES) return errorResponse("Automatic incentives are turned off. Give incentives on Targets, in the Performance report.", 410);
  if (!(await hasTrontekTables())) return errorResponse("The Trontek module is not set up on this environment yet.", 503);
  const body = await req.json().catch(() => null);

  if (body?.action === "release") {
    const r = release.safeParse(body);
    if (!r.success) return errorResponse(r.error.issues[0]?.message ?? "Check the details", 400);
    const scope = await trontekScopeFor(user);
    if (!scope || !scopeCoversExecutive(scope, r.data.executiveId)) return errorResponse("That sales executive is not in your team.", 404);
    const amount = parseAmount(r.data.amount);
    if (amount === null) return errorResponse("Enter the voucher amount in rupees, e.g. 500.", 400);
    const problem = voucherProblem(r.data.voucher);
    if (problem) return errorResponse(problem, 400);
    return successResponse(await recordRelease({ executiveId: r.data.executiveId, amount, voucher: r.data.voucher, note: r.data.note, by: user.id }), 201);
  }
  if (!TRONTEK_ADMIN_ROLES.includes((user.role ?? "").toLowerCase())) {
    return errorResponse("Only iTarang's Sales Head, CEO or admin can do this.", 403);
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
