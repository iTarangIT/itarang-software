/**
 * POST /api/iot/other-finance/ack — the device service confirms (or fails) a
 * switch-off / switch-on command. Bearer CRON_SECRET or OTHER_FINANCE_IOT_ACK_TOKEN.
 *   { ref: "<command_ref or request id>", ok: true|false, message?: string }
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isCronAuthorised, safeEqual } from "@/lib/cron-auth";
import { ackRequest } from "@/lib/other-finance/device-requests";
import { OfError } from "@/lib/other-finance/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function authorised(req: NextRequest): boolean {
  if (isCronAuthorised(req)) return true;
  const token = process.env.OTHER_FINANCE_IOT_ACK_TOKEN?.trim();
  const auth = req.headers.get("authorization") ?? "";
  return !!token && safeEqual(auth, "Bearer " + token);
}

export async function POST(req: NextRequest) {
  if (!authorised(req)) return NextResponse.json({ ok: false, error: "UNAUTHORIZED" }, { status: 401 });
  try {
    const b = z.object({ ref: z.string().min(3).max(140), ok: z.boolean(), message: z.string().max(500).optional().nullable() }).parse(await req.json());
    const r = await ackRequest(b.ref, { ok: b.ok, message: b.message ?? null });
    return NextResponse.json({ ok: true, request_id: r.id, status: r.status });
  } catch (err) {
    if (err instanceof OfError) return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "failed" }, { status: 400 });
  }
}
