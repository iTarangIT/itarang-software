// Trontek incentive slabs (22 Dec 2026). iTarang only: Sales Head, CEO, admin.
//   POST   { event, minCount, maxCount|null, amount, from, to|null }  add a rate
//   PATCH  { id, endOn }   set the last day a rate is in force
//   DELETE { id }          delete a rate nothing was earned at
import { z } from "zod";

import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { AUTO_INCENTIVES, INCENTIVE_EVENTS, parseAmount } from "@/lib/trontek/incentiveRules";
import { addSlab, deleteSlab, endSlab } from "@/lib/trontek/incentives";
import { hasTrontekTables } from "@/lib/trontek/tables";
import { TRONTEK_ADMIN_ROLES } from "@/lib/trontek/team";

export const dynamic = "force-dynamic";

const count = z.union([z.number(), z.string()]).transform((v) => (String(v).trim() === "" ? null : Number(v)));
const day = z.union([z.literal(""), z.string().max(10)]).nullable().optional().transform((v) => v || null);

const addSchema = z.object({
  event: z.enum(INCENTIVE_EVENTS, { message: "Pick what earns the incentive." }),
  minCount: count,
  maxCount: count.nullable().optional(),
  amount: z.unknown(),
  from: z.string().max(10),
  to: day,
});
const idSchema = z.object({ id: z.string().uuid("That slab was not found.") });

async function guard() {
  const user = await requireRole(TRONTEK_ADMIN_ROLES);
  if (!AUTO_INCENTIVES) return { user, down: errorResponse("Automatic incentives are turned off. Give incentives on Targets, in the Performance report.", 410) };
  if (!(await hasTrontekTables())) return { user, down: errorResponse("The Trontek module is not set up on this environment yet.", 503) };
  return { user, down: null };
}

export const POST = withErrorHandler(async (req: Request) => {
  const { user, down } = await guard();
  if (down) return down;
  const p = addSchema.safeParse(await req.json().catch(() => null));
  if (!p.success) return errorResponse(p.error.issues[0]?.message ?? "Check the details", 400);
  const amount = parseAmount(p.data.amount);
  if (amount === null) return errorResponse("Enter the amount in rupees, e.g. 500.", 400);
  if (p.data.minCount === null || Number.isNaN(p.data.minCount)) return errorResponse("\"From\" count must be 1 or more.", 400);
  const maxCount = p.data.maxCount ?? null;
  if (maxCount !== null && Number.isNaN(maxCount)) return errorResponse("\"To\" count must be a number, or left blank.", 400);
  const r = await addSlab({ event: p.data.event, minCount: p.data.minCount, maxCount, amount, from: p.data.from, to: p.data.to }, user.id);
  return successResponse(r, 201);
});

export const PATCH = withErrorHandler(async (req: Request) => {
  const { user, down } = await guard();
  if (down) return down;
  const body = await req.json().catch(() => null);
  const p = idSchema.extend({ endOn: z.string().max(10) }).safeParse(body);
  if (!p.success) return errorResponse(p.error.issues[0]?.message ?? "Check the details", 400);
  await endSlab(p.data.id, p.data.endOn, user.id);
  return successResponse({ ok: true });
});

export const DELETE = withErrorHandler(async (req: Request) => {
  const { user, down } = await guard();
  if (down) return down;
  const p = idSchema.safeParse(await req.json().catch(() => null));
  if (!p.success) return errorResponse(p.error.issues[0]?.message ?? "Check the details", 400);
  await deleteSlab(p.data.id, user.id);
  return successResponse({ ok: true });
});
