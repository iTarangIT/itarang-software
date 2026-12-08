/**
 * GET  /api/dealer/other-finance/device-requests?open=1|0 — the dealer's requests (open / history).
 * POST { plan_id, type: off|on, reason, note?, told_customer } — raise one (doc §6.1 / §7.6).
 */
import { z } from "zod";
import { dealerCaller, ofRoute, ok, readJson } from "@/lib/other-finance/api";
import { listForDealer, raiseRequest } from "@/lib/other-finance/device-requests";
import { expiryLabel, REASON_LABEL, STATUS_LABEL } from "@/lib/other-finance/device-rules";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (req: Request) => {
  const { dealerCode } = await dealerCaller();
  const url = new URL(req.url);
  const open = url.searchParams.get("open");
  const rows = await listForDealer(dealerCode, { open: open === "1" ? true : open === "0" ? false : undefined });
  return ok({
    rows: rows.map((r) => ({ ...r, reason_label: REASON_LABEL[r.reason as keyof typeof REASON_LABEL] ?? r.reason, status_label: STATUS_LABEL[r.status as keyof typeof STATUS_LABEL] ?? r.status, expiry_label: r.status === "raised" ? expiryLabel(r.expires_at) : null })),
    open: rows.filter((r) => ["raised", "approved", "notice_sent", "command_sent"].includes(r.status)).length,
  });
});

const Body = z.object({
  plan_id: z.string().uuid(),
  type: z.enum(["off", "on"]),
  reason: z.enum(["emis_overdue", "unreachable", "moved_out_of_city", "payment_received", "other"]),
  note: z.string().trim().max(500).optional().nullable(),
  told_customer: z.boolean().optional().default(false),
});

export const POST = ofRoute(async (req: Request) => {
  const { dealerCode, user } = await dealerCaller();
  const b = Body.parse(await readJson(req));
  const { request } = await raiseRequest(b.plan_id, { dealerCode, type: b.type, reason: b.reason, note: b.note ?? null, toldCustomer: b.told_customer, by: user.id, via: "web" });
  return ok({ request, status_label: STATUS_LABEL[request.status as keyof typeof STATUS_LABEL], expiry_label: expiryLabel(request.expires_at) }, 201);
});
