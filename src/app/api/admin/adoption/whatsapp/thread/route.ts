// GET /api/admin/adoption/whatsapp/thread?actor=u:<id>|p:<phone>&channel=assistant|onboarding&day=YYYY-MM-DD
//
// The full conversation of one person on one number on one IST day — what
// the report's "Questions asked" column is cut from. Masked like the report.

import { z } from "zod";

import { guardApi } from "@/lib/auth/apiGuard";
import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { loadThread } from "@/lib/adoption/waAdoptionStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const READ_ROLES = ["admin", "ceo", "sales_head", "business_head"];

const Query = z.object({
  actor: z.string().regex(/^(u:[0-9a-f-]{36}|p:[0-9a-z+]{4,20}|p:unknown)$/i),
  channel: z.enum(["assistant", "onboarding"]),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export const GET = withErrorHandler(async (req: Request) => {
  const auth = await guardApi(READ_ROLES);
  if (!auth.ok) return auth.response;
  const parsed = Query.safeParse(Object.fromEntries(new URL(req.url).searchParams.entries()));
  if (!parsed.success) return errorResponse("Invalid query.", 400);
  const { actor, channel, day } = parsed.data;
  const events = await loadThread({ actorKey: actor, channel, day });
  return successResponse({ actor, channel, day, events });
});
