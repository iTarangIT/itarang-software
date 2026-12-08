/** GET /api/admin/other-finance/device-requests?tab=pending|done|rejected|all — Sales Head queue (doc §9.4). */
import { adminCaller, ofRoute, ok } from "@/lib/other-finance/api";
import { queue, queueCounts } from "@/lib/other-finance/device-requests";
import { expiryLabel, REASON_LABEL, STATUS_LABEL } from "@/lib/other-finance/device-rules";

export const dynamic = "force-dynamic";

export const GET = ofRoute(async (req: Request) => {
  await adminCaller();
  const tab = (new URL(req.url).searchParams.get("tab") ?? "pending") as "pending" | "done" | "rejected" | "all";
  const [rows, counts] = await Promise.all([queue(["pending", "done", "rejected", "all"].includes(tab) ? tab : "pending"), queueCounts()]);
  return ok({
    tab,
    counts,
    rows: rows.map((r) => ({ ...r, reason_label: REASON_LABEL[r.reason as keyof typeof REASON_LABEL] ?? r.reason, status_label: STATUS_LABEL[r.status as keyof typeof STATUS_LABEL] ?? r.status, expiry_label: r.status === "raised" ? expiryLabel(r.expires_at) : null })),
    adapter: (process.env.OTHER_FINANCE_IOT_ADAPTER ?? "stub").toLowerCase(),
  });
});
