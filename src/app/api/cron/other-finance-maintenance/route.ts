/**
 * Cron: Other Finance Phase 2 / 3 maintenance. Safe to run every 15 minutes;
 * each task is idempotent (dedupe tables / once-per-day marks):
 *
 *   expire       raised device requests past expires_at → expired
 *   access       30-day warning · "ended" notice, once per file
 *   alerts       battery alerts (offline > 48 h, out of city, …) per file, once a day per kind
 *   reminders    customer due / overdue reminders (dealers with the switch on), from 09:00 IST
 *   recharge     auto-recharge debit when balance < threshold (once a day per wallet)
 *   statements   previous month's statements on the 1st–3rd
 *   digilocker   fetch Aadhaar results for customers who finished DigiLocker (E-408, ≤ 48 h old);
 *                start PAN / bank / RC / credit checks that were cut off or not answered
 *   receipts     payment receipts that were missed or failed (E-414)
 *
 *   ?task=expire,access   run a subset        ?dry=1  compute without sending
 *
 * VPS crontab (every 15 min): curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" \
 *     http://127.0.0.1:3002/api/cron/other-finance-maintenance >> /var/log/itarang-cron.log 2>&1
 */
import { NextRequest, NextResponse } from "next/server";
import { isCronAuthorised } from "@/lib/cron-auth";
import { isMissingTable } from "@/lib/other-finance/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALL = ["expire", "access", "alerts", "reminders", "recharge", "statements", "digilocker", "receipts"] as const;
type Task = (typeof ALL)[number];

async function run(req: NextRequest) {
  if (!isCronAuthorised(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(req.url);
  const dry = url.searchParams.get("dry") === "1";
  const nowParam = url.searchParams.get("now");
  const now = nowParam ? new Date(nowParam) : new Date();
  const only = (url.searchParams.get("task") ?? "").split(",").map((s) => s.trim()).filter((s): s is Task => (ALL as readonly string[]).includes(s));
  const tasks: Task[] = only.length ? only : [...ALL];
  const istHour = (now.getUTCHours() + 5.5) % 24;
  const results: Record<string, unknown> = {};
  try {
    for (const t of tasks) {
      try {
        if (t === "expire") {
          const { expireRequests } = await import("@/lib/other-finance/device-requests");
          results.expire = dry ? "dry" : { expired: await expireRequests(now) };
        } else if (t === "access") {
          const { runAccessNotices } = await import("@/lib/other-finance/access");
          results.access = dry ? "dry" : await runAccessNotices(now);
        } else if (t === "alerts") {
          const { runBatteryAlerts } = await import("@/lib/other-finance/alerts");
          results.alerts = await runBatteryAlerts(now, dry);
        } else if (t === "reminders") {
          if (istHour < 9 && !only.length) results.reminders = "before 09:00 IST";
          else {
            const { runCustomerReminders } = await import("@/lib/other-finance/reminders");
            results.reminders = dry ? "dry" : await runCustomerReminders(now, url.searchParams.get("dealer"));
          }
        } else if (t === "recharge") {
          const { runAutoRecharge } = await import("@/lib/other-finance/auto-recharge");
          results.recharge = await runAutoRecharge(now, dry);
        } else if (t === "digilocker") {
          const { pollPendingDigilockers, resumeWaitingFiles } = await import("@/lib/other-finance/auto-verify");
          results.digilocker = dry ? "dry" : { ...(await pollPendingDigilockers()), ...(await resumeWaitingFiles()) };
        } else if (t === "receipts") {
          const { runReceipts } = await import("@/lib/other-finance/receipts");
          results.receipts = dry ? "dry" : await runReceipts(now);
        } else if (t === "statements") {
          const day = now.getUTCDate();
          if (day > 3 && !only.length) results.statements = "not the 1st–3rd";
          else {
            const { runMonthlyStatements } = await import("@/lib/other-finance/statement");
            results.statements = dry ? "dry" : await runMonthlyStatements(now);
          }
        }
      } catch (err) {
        if (isMissingTable(err)) throw err;
        results[t] = { error: err instanceof Error ? err.message : String(err) };
      }
    }
    return NextResponse.json({ success: true, dry, now: now.toISOString(), results });
  } catch (err) {
    if (isMissingTable(err)) return NextResponse.json({ success: false, error: "E-404 / E-405 not applied on this database" }, { status: 503 });
    console.error("[cron/other-finance-maintenance]", err);
    return NextResponse.json({ success: false, error: err instanceof Error ? err.message : "failed" }, { status: 500 });
  }
}

export const GET = run;
export const POST = run;
