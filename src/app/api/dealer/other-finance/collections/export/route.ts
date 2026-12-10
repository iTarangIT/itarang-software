/**
 * GET /api/dealer/other-finance/collections/export?view=week|month|overdue|paid&from=&to=
 * CSV of the same rows the Collections page shows (Kartik review, 10 Dec),
 * plus a totals block for the window: due · collected · pending.
 */
import { NextResponse } from "next/server";
import { dealerCaller, ofRoute } from "@/lib/other-finance/api";
import { istDate, resolveRange } from "@/lib/other-finance/collections-rules";
import { collections, type CollectionsView } from "@/lib/other-finance/payments";
import { csvEscape } from "@/lib/leads/queueCsv";

export const dynamic = "force-dynamic";

const MODE: Record<string, string> = { cash: "Cash", upi: "UPI", bank_transfer: "Bank transfer", cheque: "Cheque", qr: "QR" };

export const GET = ofRoute(async (req: Request) => {
  const { dealerCode } = await dealerCaller();
  const sp = new URL(req.url).searchParams;
  const v = sp.get("view");
  const view: CollectionsView = v === "month" || v === "overdue" || v === "paid" ? v : "week";
  const range = resolveRange(sp.get("from"), sp.get("to"), istDate());
  const data = await collections(dealerCode, view, new Date(), range);

  const header = ["File no", "Customer", "Phone", "EMI #", "Of", "Due date", "EMI amount", "Paid", "Remaining", "Status", "Days late", "Payments", "Last payment date", "Last payment amount", "Last payment mode", "Last payment reference"];
  const lines = [header.join(",")];
  for (const r of data.rows) {
    lines.push(
      [
        r.file_no, r.customer, r.phone ?? "", r.seq, r.total_seq, r.due_date, r.amount, r.paid, r.remaining, r.label, r.overdue_days,
        r.payments_count, r.last_payment?.paid_on ?? "", r.last_payment?.amount ?? "", r.last_payment ? MODE[r.last_payment.mode] ?? r.last_payment.mode : "", r.last_payment?.reference ?? "",
      ].map(csvEscape).join(","),
    );
  }
  const s = data.summary;
  lines.push("");
  lines.push(["Period", `${s.from} to ${s.to}`].map(csvEscape).join(","));
  lines.push(["Due in period", s.due].map(csvEscape).join(","));
  lines.push(["Collected in period", s.collected].map(csvEscape).join(","));
  lines.push(["Pending in period", s.pending].map(csvEscape).join(","));
  lines.push(["Overdue from before", s.overdue_before].map(csvEscape).join(","));

  const body = "\uFEFF" + lines.join("\r\n") + "\r\n";
  const name = `collections_${view}_${range.from}_to_${range.to}.csv`;
  return new NextResponse(body, {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" },
  });
});
