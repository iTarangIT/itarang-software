/**
 * Cron: Other Finance collections digest (doc §11 "Collections digest").
 * For every dealer with an active Other Finance plan: today's EMIs + overdue
 * ones → one bell/email + one WhatsApp line to the dealer; low wallet balance
 * noted. Idempotent per (dealer, day) through notification dedupe is NOT
 * assumed — run it once a day (09:00 IST = 03:30 UTC) from the VPS crontab:
 *
 *   30 3 * * * curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" \
 *     http://127.0.0.1:3002/api/cron/other-finance-digest >> /var/log/itarang-cron.log 2>&1
 *
 * ?dealer=<code> narrows to one dealer; ?dry=1 computes without sending.
 */
import { NextRequest, NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { otherFinancePlans } from "@/lib/db/schema";
import { isCronAuthorised } from "@/lib/cron-auth";
import { dueDigest } from "@/lib/other-finance/payments";
import { walletSummary } from "@/lib/other-finance/wallet";
import { notifyDueDigest } from "@/lib/other-finance/notify";
import { isMissingTable } from "@/lib/other-finance/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function run(req: NextRequest) {
  if (!isCronAuthorised(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(req.url);
  const only = url.searchParams.get("dealer");
  const dry = url.searchParams.get("dry") === "1";
  try {
    const dealers = await db
      .selectDistinct({ dealer_code: otherFinancePlans.dealer_code })
      .from(otherFinancePlans)
      .where(sql`${otherFinancePlans.status} = 'active'${only ? sql` AND ${otherFinancePlans.dealer_code} = ${only}` : sql``}`);
    const out: Array<{ dealer: string; due_today: number; overdue: number; low_balance: boolean; sent: boolean }> = [];
    for (const d of dealers) {
      const [digest, wallet] = await Promise.all([dueDigest(d.dealer_code), walletSummary(d.dealer_code)]);
      const row = { dealer: d.dealer_code, due_today: digest.due_today.length, overdue: digest.overdue.length, low_balance: wallet.low, sent: false };
      if (!dry && (row.due_today || row.overdue || row.low_balance)) {
        await notifyDueDigest(d.dealer_code, digest, wallet);
        row.sent = true;
      }
      out.push(row);
    }
    return NextResponse.json({ success: true, dry, dealers: out.length, results: out });
  } catch (err) {
    if (isMissingTable(err)) return NextResponse.json({ success: false, error: "E-404 not applied on this database" }, { status: 503 });
    console.error("[cron/other-finance-digest]", err);
    return NextResponse.json({ success: false, error: err instanceof Error ? err.message : "failed" }, { status: 500 });
  }
}

export const GET = run;
export const POST = run;
