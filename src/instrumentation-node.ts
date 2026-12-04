// Node-runtime-only dialer tickers, split out of instrumentation.ts so
// webpack never compiles this file — or its Drizzle/postgres-js and
// googleapis dependency graph — for the Edge runtime. It is reached only
// through the `if (process.env.NEXT_RUNTIME === "nodejs")` branch in
// instrumentation.ts, which webpack prunes from the edge build.
//
// Two in-process tickers keep the AI dialer self-healing without needing
// a separate worker terminal:
//
//   1. dialer-poll — asks providers "is this call done?" every 30s.
//      Mirrors /api/cron/dialer-poll on Vercel.
//   2. dialer-watchdog — flips rows stuck in 'calling' beyond the 4-min
//      threshold to failed/no_webhook every 2 min. Mirrors
//      /api/cron/dialer-watchdog on Vercel. Without this, a call where
//      the provider never reports terminal status (dropped webhook,
//      stalled at ElevenLabs/Bolna) stays in 'calling' forever on dev.
//
// On Vercel: serverless functions are ephemeral and this WILL run on
// cold start but won't keep ticking; the Vercel cron entries are the
// production heartbeat. We short-circuit there to avoid burning bursty
// function lifetime.
//
// On localhost (`npm run dev`) and PM2 / `npm run start`: the Node
// process is long-lived, so the setIntervals keep ticking.

import { runDialerPollOnce } from "@/lib/ai/pollCallStatus";
import { sweepStalledCallingLeads } from "@/lib/queue/campaignTracker";
import { advanceCampaign } from "@/lib/queue/advanceCampaign";
import { runCampaignWindowTick } from "@/lib/queue/resumeCampaigns";
import { syncInvoicesSinceLastRun } from "@/lib/zoho/sync";
import { db } from "@/lib/db";
import { dialerCampaigns } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
// ID 227 — every tick is recorded in scheduled_job_state (Ops Console > Jobs).
import { trackTick } from "@/lib/runtime/jobRuns";

export async function startDialerTickers() {
  // Skip on Vercel — let the crons handle it.
  // VERCEL=1 is set in every Vercel runtime environment.
  if (process.env.VERCEL === "1") return;

  // Allow explicit opt-out (e.g. inside the BullMQ worker which already
  // owns the tick) to avoid double-polling.
  if (process.env.ENABLE_DIALER_POLL === "0") return;

  const POLL_INTERVAL_MS = 30_000;
  const WATCHDOG_INTERVAL_MS = 2 * 60_000;
  // E-254 — how promptly a campaign crosses a window boundary. 60s means a
  // campaign scheduled for 11:00 places its first call by 11:01 at the latest,
  // and one whose window closes at 15:00 reads as Paused by 15:01. That is the
  // resolution a business-hours window is specified at anyway.
  const WINDOW_INTERVAL_MS = 60_000;

  let pollInFlight = false;
  let watchdogInFlight = false;
  let resumeInFlight = false;

  const pollTick = async () => {
    if (pollInFlight) return;
    pollInFlight = true;
    try {
      const r = await runDialerPollOnce();
      if (r.polled > 0) {
        console.log(
          `[instrumentation:dialer-poll] polled=${r.polled} finalized=${r.finalized} ` +
            `notTerminal=${r.skippedNotTerminal} errors=${r.errors}`,
        );
      }
    } catch (err) {
      console.error(
        "[instrumentation:dialer-poll] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      pollInFlight = false;
    }
  };

  // Watchdog: sweep stalled 'calling' rows, then nudge each affected
  // running campaign forward. Without the post-sweep advanceCampaign,
  // a stalled row that gets force-marked 'failed' leaves the campaign
  // sitting on its remaining pending rows — no webhook will fire to
  // re-enter advanceCampaign, so it stays half-finished forever.
  const watchdogTick = async () => {
    if (watchdogInFlight) return;
    watchdogInFlight = true;
    try {
      const swept = await sweepStalledCallingLeads(null);
      if (swept > 0) {
        console.log(
          `[instrumentation:dialer-watchdog] swept ${swept} stalled calling row(s)`,
        );

        // For each running campaign, place the next pending call so the
        // queue resumes. advanceCampaign is idempotent and self-skips
        // when there's nothing pending.
        const running = await db
          .select({ id: dialerCampaigns.id })
          .from(dialerCampaigns)
          .where(eq(dialerCampaigns.status, "running"));
        for (const c of running) {
          try {
            await advanceCampaign(c.id);
          } catch (err) {
            console.error(
              `[instrumentation:dialer-watchdog] post-sweep advance failed for ${c.id}:`,
              err instanceof Error ? err.message : err,
            );
          }
        }
      }
    } catch (err) {
      console.error(
        "[instrumentation:dialer-watchdog] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      watchdogInFlight = false;
    }
  };


  // E-254 — the calling-window ticker. Two halves, both load-bearing:
  //
  //   park   — a campaign whose window just closed is parked HERE rather than
  //            waiting for a call-completion webhook that may never come. It is
  //            what makes "pause at the end time" an event instead of a side
  //            effect, and it is the only thing that rescues a campaign left
  //            'running' by an advance that arranged no re-entry.
  //   resume — a campaign whose window just opened is claimed back. This is
  //            what makes a recurring campaign multi-day.
  //
  // Both live in lib/queue/resumeCampaigns.ts so this and
  // /api/cron/campaign-resume run identical statements.
  const windowTick = async () => {
    if (resumeInFlight) return;
    resumeInFlight = true;
    try {
      const { parked, resumed } = await runCampaignWindowTick();
      if (parked.length > 0) {
        console.log(
          `[instrumentation:campaign-window] window closed on ${parked.length} campaign(s)`,
        );
      }
      if (resumed.length > 0) {
        console.log(
          `[instrumentation:campaign-window] window opened for ${resumed.length} campaign(s)`,
        );
      }
    } catch (err) {
      console.error(
        "[instrumentation:campaign-window] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      resumeInFlight = false;
    }
  };

  // Initial kick after a short delay so a freshly-booted server reconciles
  // any leftover 'calling' rows from a prior process — and so a campaign whose
  // window opened while the process was down starts without waiting a full
  // interval. E-228 stores resume_after on the row precisely so a restart
  // mid-pause is a non-event: the state is on disk, not in this process.
  const kickoff = setTimeout(() => {
    void trackTick(pollTick, "poll")();
    void trackTick(watchdogTick, "watchdog")();
    void trackTick(windowTick, "window")();
  }, 5_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const pollInterval = setInterval(trackTick(pollTick, "poll"), POLL_INTERVAL_MS);
  if (typeof pollInterval.unref === "function") pollInterval.unref();

  const watchdogInterval = setInterval(trackTick(watchdogTick, "watchdog"), WATCHDOG_INTERVAL_MS);
  if (typeof watchdogInterval.unref === "function") {
    watchdogInterval.unref();
  }

  // Its own opt-out, separate from ENABLE_DIALER_POLL: a deployment may want to
  // silence the status poll without also freezing every scheduled campaign.
  if (process.env.ENABLE_CAMPAIGN_RESUME !== "0") {
    const windowInterval = setInterval(trackTick(windowTick, "window"), WINDOW_INTERVAL_MS);
    if (typeof windowInterval.unref === "function") windowInterval.unref();
  }

  console.log(
    "[instrumentation] dialer-poll (30s) + dialer-watchdog (2m) + campaign-window (60s) started in-process",
  );
}

// Zoho Invoice sync — mirrors /api/cron/zoho-sync (vercel.json, hourly at :05).
// Vercel crons don't fire on Hostinger PM2 (see docs/DEPLOY_RUNBOOK.md), so the
// zoho_invoices table never populates there and the CEO Sales Invoices page
// (/ceo/invoices) shows zeros. This in-process ticker keeps the table fresh in
// the long-lived PM2 / `npm run start` process — full re-pull + upsert keyed on
// zoho_invoice_id. On Vercel the cron entry owns this, so we short-circuit.
// Why the Zoho ticker would refuse to start, or null if it will run.
//
// Deliberately kept in agreement with assertConfigured() in lib/zoho/client.ts:
// the two USED to disagree about the org var. This guard demanded
// ZOHO_ORGANIZATION_ID while the client accepts either that or the
// comma-separated ZOHO_ORGANIZATION_IDS — so an env configured the multi-org
// way (precisely what you write when fixing "we only see one org", and what the
// prod runbook now tells you to add) disabled this ticker while every other
// Zoho path still reported itself healthy.
//
// That failure mode is the expensive one: a sync that never RUNS looks exactly
// like a sync that runs and finds nothing — a stale dashboard and no error
// anywhere. Hence the reason string, which the caller logs verbatim.
export function zohoTickerDisabledReason(
  env: Record<string, string | undefined> = process.env,
): string | null {
  // Skip on Vercel — the cron entry owns it there.
  if (env.VERCEL === "1") return "running on Vercel — the cron entry owns this";

  // Explicit opt-out (e.g. inside the BullMQ worker, which also boots
  // instrumentation, to avoid two processes full-pulling in parallel).
  if (env.ENABLE_ZOHO_SYNC === "0") return "ENABLE_ZOHO_SYNC=0";

  const missing = [
    "ZOHO_CLIENT_ID",
    "ZOHO_CLIENT_SECRET",
    "ZOHO_REFRESH_TOKEN",
  ].filter((k) => !env[k]);
  if (!env.ZOHO_ORGANIZATION_ID && !env.ZOHO_ORGANIZATION_IDS) {
    missing.push("ZOHO_ORGANIZATION_ID (or ZOHO_ORGANIZATION_IDS)");
  }

  return missing.length ? `missing ${missing.join(", ")}` : null;
}

export async function startZohoSyncTicker() {
  const disabled = zohoTickerDisabledReason();
  if (disabled) {
    // Always say WHY. The old message claimed "credentials not configured" even
    // when the real cause was an opt-out flag or a single missing var, which
    // sent debugging at the token instead of at the env.
    console.log(`[instrumentation:zoho-sync] ticker disabled — ${disabled}`);
    return;
  }

  const SYNC_INTERVAL_MS = 60 * 60_000; // hourly, matches vercel.json

  let inFlight = false;
  const syncTick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const r = await syncInvoicesSinceLastRun();
      console.log(
        `[instrumentation:zoho-sync] status=${r.status} upserted=${r.upserted} durationMs=${r.durationMs}`,
      );
      if (r.errors.length) {
        console.error(
          `[instrumentation:zoho-sync] partial run — ${r.errors.length} error(s): ${r.errors.join(" | ")}`,
        );
      }
    } catch (err) {
      // syncInvoicesSinceLastRun already records the failure to
      // zoho_sync_state.last_error; just surface it in the logs.
      console.error(
        "[instrumentation:zoho-sync] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  // Kick off shortly after boot so a freshly-deployed server populates the
  // table without waiting a full hour. Staggered behind the dialer kickoff.
  const kickoff = setTimeout(trackTick(syncTick), 20_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(syncTick), SYNC_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] zoho-sync (1h) started in-process");
}

// ---------------------------------------------------------------------------
// peakAmp buyback — notification dispatch (M20).
//
// BRD §6 says "notifications via BullMQ, never inline". BullMQ is dead code in
// this repo: production declares no worker process at all, the sandbox worker is
// deliberately dormant (autorestart: false, no ENABLE_CALL_WORKER — it logs
// "disabled" and exits), and callQueue.add() is never called anywhere. Vercel
// crons do not fire on the pm2 VPS either. An in-process ticker is the only
// mechanism that demonstrably runs in BOTH sandbox and production — it is how
// the dialer above and the Zoho sync actually work.
//
// "Never inline" is still honoured, and that is the part that matters: a route
// COMMITS the event inside its transaction and returns. The send happens out
// here, so a slow mail provider can never make an admin's click hang, and a
// bounced email can never roll back a state change that really happened.
//
// dispatchPending() is the unit of work. Swapping this ticker for a real queue
// consumer later changes the caller, not the logic.
// ---------------------------------------------------------------------------
export async function startBuybackDispatchTicker() {
  const DISPATCH_INTERVAL_MS = 30_000;
  // E-192-D: 20 → 50 (dispatch.ts now sends the claimed batch in parallel
  // chunks of 5, so a bigger batch no longer means a proportionally slower
  // tick) — raises the throughput ceiling from ~2,400/hr to ~6,000/hr.
  const BATCH = 50;

  let inFlight = false;

  const tick = async () => {
    if (inFlight) return; // a slow provider must not stack ticks
    inFlight = true;
    try {
      const { dispatchPending } = await import("@/lib/buyback/dispatch");
      const r = await dispatchPending(BATCH);

      if (r.claimed > 0) {
        console.log(
          `[instrumentation:buyback-dispatch] claimed=${r.claimed} sent=${r.sent} ` +
            `failed=${r.failed} exhausted=${r.exhausted}`,
        );
      }
      if (r.exhausted > 0) {
        console.error(
          `[instrumentation:buyback-dispatch] ${r.exhausted} event(s) hit the retry ceiling ` +
            `and are marked FAILED — a dealer or vendor was NOT told something. Investigate.`,
        );
      }
    } catch (err) {
      // Never let a dispatch failure kill the ticker: the events are durable and
      // still PENDING, so the next tick retries them.
      console.error(
        "[instrumentation:buyback-dispatch] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  // Staggered behind the dialer (5s) and Zoho (20s) kickoffs.
  const kickoff = setTimeout(trackTick(tick), 35_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), DISPATCH_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] buyback-dispatch (30s) started in-process");
}

// ---------------------------------------------------------------------------
// peakAmp buyback — nightly photo dedup + the weekly price-review nudge (M03/M16).
//
// Same runtime argument as the dispatcher above: BullMQ is dead code here and
// Vercel crons do not fire on pm2, so an in-process ticker is the only mechanism
// that demonstrably runs in both sandbox and production.
//
// The dedup sweep is the one that earns its keep. It hashes new photos and flags
// any whose hash matches an EARLIER photo — and when the two photos belong to
// DIFFERENT DEALERS, that is the same battery being sold to iTarang twice. That
// flag goes straight to the admins' bell (M03 AC).
// ---------------------------------------------------------------------------
export async function startBuybackDedupTicker() {
  const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000; // 4× a day; "nightly" with a margin
  const NUDGE_INTERVAL_MS = 24 * 60 * 60 * 1000;

  let inFlight = false;

  const sweep = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { runDedupSweep } = await import("@/lib/buyback/dedup");
      const r = await runDedupSweep(200);

      if (r.hashed || r.flagged) {
        console.log(
          `[instrumentation:buyback-dedup] hashed=${r.hashed} failed=${r.hashFailed} ` +
            `flagged=${r.flagged} crossDealer=${r.crossDealer}`,
        );
      }
      if (r.crossDealer > 0) {
        console.warn(
          `[instrumentation:buyback-dedup] ${r.crossDealer} photo(s) matched an upload by a ` +
            `DIFFERENT dealer — the same battery may be being sold twice. Admins notified.`,
        );
      }
    } catch (err) {
      console.error(
        "[instrumentation:buyback-dedup] sweep failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  const nudge = async () => {
    try {
      const { checkPriceReviewDue } = await import("@/lib/buyback/catalog");
      await checkPriceReviewDue();
    } catch (err) {
      console.error(
        "[instrumentation:buyback-price-nudge] failed:",
        err instanceof Error ? err.message : err,
      );
    }
  };

  // M19 — poll Digio for agreements out for signature, and ACTIVATE the role of
  // anyone who has signed. This is what actually lets an entity trade: a vendor
  // whose business_entity_roles row is not ACTIVE is invisible to the routing
  // query. Polled rather than webhook-driven — see src/lib/buyback/agreement.ts
  // for why, but the short version is that a webhook which is never delivered
  // fails silently forever, and a poller catches up on its next tick.
  const AGREEMENT_INTERVAL_MS = 2 * 60 * 1000;

  const syncTick = async () => {
    try {
      const { syncAgreements } = await import("@/lib/buyback/agreement");
      const r = await syncAgreements();
      if (r.signed || r.declined) {
        console.log(
          `[instrumentation:buyback-agreements] checked=${r.checked} signed=${r.signed} declined=${r.declined}`,
        );
      }
    } catch (err) {
      console.error(
        "[instrumentation:buyback-agreements] sync failed:",
        err instanceof Error ? err.message : err,
      );
    }
  };

  const agreementInterval = setInterval(trackTick(syncTick, "agreements"), AGREEMENT_INTERVAL_MS);
  if (typeof agreementInterval.unref === "function") agreementInterval.unref();

  // Staggered behind the dialer (5s), Zoho (20s) and dispatch (35s) kickoffs.
  const kickoff = setTimeout(trackTick(sweep, "dedup"), 60_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const sweepInterval = setInterval(trackTick(sweep, "dedup"), SWEEP_INTERVAL_MS);
  if (typeof sweepInterval.unref === "function") sweepInterval.unref();

  const nudgeInterval = setInterval(trackTick(nudge, "nudge"), NUDGE_INTERVAL_MS);
  if (typeof nudgeInterval.unref === "function") nudgeInterval.unref();

  console.log("[instrumentation] buyback-dedup (6h) + price-review nudge (24h) started in-process");
}

// ---------------------------------------------------------------------------
// peakAmp buyback — online gateway poller (E-193/R6).
//
// The backstop for RazorpayX payouts and Razorpay payment links: webhooks are the
// fast path, but a webhook that is never delivered fails silently forever. This
// ticker reconciles any in-flight attempt that has gone quiet for >10 minutes
// against its provider, so a dropped webhook self-heals on the next pass. Same
// runtime argument as the dispatcher/dedup tickers — Vercel crons do not fire on
// pm2, and this in-process ticker is the only driver besides the webhooks.
//
// DARK UNLESS CONFIGURED: with no RazorpayX vars and no payment-link flag the tick
// body returns immediately, before any DB or provider work.
// ---------------------------------------------------------------------------
export async function startBuybackGatewayTicker() {
  const TICK_INTERVAL_MS = 60_000;
  const BATCH = 20;

  let inFlight = false;

  const tick = async () => {
    if (inFlight) return; // a slow provider must not stack ticks
    inFlight = true;
    try {
      const { payoutsConfigured } = await import("@/lib/razorpayx");
      const { buybackLinksConfigured } = await import("@/lib/razorpay");
      // Neither provider configured → nothing this ticker could ever reconcile.
      if (!payoutsConfigured() && !buybackLinksConfigured()) return;

      const { sweepInflightGatewayTxns } = await import("@/lib/buyback/gateway");
      const r = await sweepInflightGatewayTxns(BATCH);
      if (r.checked > 0) {
        console.log(
          `[instrumentation:buyback-gateway] checked=${r.checked} advanced=${r.advanced} ` +
            `progressed=${r.progressed} failed=${r.failed}`,
        );
      }
    } catch (err) {
      // Never let a sweep failure kill the ticker: the rows are durable and still
      // in flight, so the next tick retries them.
      console.error(
        "[instrumentation:buyback-gateway] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  // Staggered behind the dialer (5s), Zoho (20s), dispatch (35s) and dedup (60s).
  const kickoff = setTimeout(trackTick(tick), 45_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] buyback-gateway poller (60s) started in-process");
}

// ---------------------------------------------------------------------------
// E-216 — Google Drive expense scan.
//
// Mirrors /api/cron/drive-expenses. Same reasoning as the Zoho ticker above:
// Vercel crons do not fire on the Hostinger PM2 boxes, so without this the
// scanner would only ever run when somebody remembered to press "Scan now" —
// which defeats the point of scanning a folder people drop invoices into.
//
// The work is deliberately capped per tick (DRIVE_EXPENSE_MAX_FILES_PER_RUN,
// default 25). Each new file costs a download plus one GPT-4o call, so a first
// scan of a folder holding two years of invoices must not try to finish in one
// pass. It doesn't need to: "already processed" is a property of the file (its
// md5 recorded in drive_expense_files), not of the run, so each tick simply
// picks up where the last one stopped.
// ---------------------------------------------------------------------------
export async function startDriveExpenseTicker() {
  // Skip on Vercel — the cron entry owns it there.
  if (process.env.VERCEL === "1") return;

  // Explicit opt-out, e.g. to stop a second process double-scanning.
  if (process.env.ENABLE_DRIVE_EXPENSE_SCAN === "0") return;

  // No service-account credentials → nothing to scan. Say so once at boot
  // rather than failing silently every six hours.
  if (!process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || !process.env.GOOGLE_PRIVATE_KEY) {
    console.log(
      "[instrumentation:drive-expenses] Google service account not configured — ticker disabled",
    );
    return;
  }

  const SCAN_INTERVAL_MS =
    Number(process.env.DRIVE_EXPENSE_SCAN_INTERVAL_MS || "") || 6 * 60 * 60_000;
  const MAX_FILES = Number(process.env.DRIVE_EXPENSE_MAX_FILES_PER_RUN || "") || 25;

  let inFlight = false;
  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      // Imported inside the tick so the boot path stays light and the
      // googleapis graph is never pulled into the Edge compile.
      const { runDriveScan } = await import("@/lib/expenses/driveScan");
      const r = await runDriveScan({ triggeredBy: null, maxFiles: MAX_FILES });

      // Log only when something actually happened — a quiet folder should not
      // write a line every six hours forever.
      if (r.status === "skipped") {
        if (r.skipped_reason) {
          console.log(`[instrumentation:drive-expenses] skipped — ${r.skipped_reason}`);
        }
      } else if (r.files_new > 0 || r.failed > 0 || r.status === "failed") {
        console.log(
          `[instrumentation:drive-expenses] status=${r.status} seen=${r.files_seen} ` +
            `new=${r.files_new} imported=${r.imported} duplicate=${r.skipped_duplicate} ` +
            `attention=${r.needs_attention} unsupported=${r.unsupported} failed=${r.failed} ` +
            `durationMs=${r.duration_ms}`,
        );
      }
      if (r.error) {
        console.error(`[instrumentation:drive-expenses] run failed: ${r.error}`);
      }
    } catch (err) {
      // runDriveScan records its own failure to drive_scan_runs; surface it.
      console.error(
        "[instrumentation:drive-expenses] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  // Staggered behind dialer (5s), Zoho (20s), dispatch (35s), gateway (45s)
  // and dedup (60s), so a cold boot doesn't fire six jobs at once.
  const kickoff = setTimeout(trackTick(tick), 90_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), SCAN_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log(
    `[instrumentation] drive-expense-scan (${Math.round(
      SCAN_INTERVAL_MS / 60_000,
    )}m) started in-process`,
  );
}

// ---------------------------------------------------------------------------
// E-230 — OEM reference price sweep.
//
// Warns Admin and CEO before a price's validity window closes, and reminds them
// about models that have no price in force at all.
//
// An in-process ticker for the same reason as the Zoho and Drive ones above:
// Vercel crons do not fire on the PM2 boxes, and there is no other driver. It
// matters more here than it looks, because the thing being watched is invisible
// when it goes wrong — a lapsed reference price throws no error and turns
// nothing red; every quotation for that model just silently starts going to the
// CEO for approval. Nobody discovers that by watching logs.
//
// Six-hourly rather than daily so a box restarted each evening still gets a
// pass in. Re-running is cheap and safe: the expiry half is stamped per price
// line and the backlog half is behind a one-week cooldown, so extra ticks
// notify nobody twice.
// ---------------------------------------------------------------------------
export async function startOemPriceSweepTicker() {
  // Skip on Vercel — a cron entry would own it there.
  if (process.env.VERCEL === "1") return;

  // Explicit opt-out, e.g. to stop a second process double-notifying.
  if (process.env.ENABLE_OEM_PRICE_SWEEP === "0") return;

  const SWEEP_INTERVAL_MS =
    Number(process.env.OEM_PRICE_SWEEP_INTERVAL_MS || "") || 6 * 60 * 60_000;
  const WARN_DAYS = Number(process.env.OEM_PRICE_WARN_DAYS || "") || 14;

  let inFlight = false;
  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      // Imported inside the tick so the boot path stays light and the Drizzle
      // graph is never pulled into the Edge compile.
      const { runOemPriceSweep } = await import("@/lib/leads/oemPriceSweep");
      const r = await runOemPriceSweep({ warnDays: WARN_DAYS });

      // Log only when something happened. A fully-priced register should not
      // write a line every six hours forever.
      if (r.expiring > 0 || r.missing_notified) {
        console.log(
          `[instrumentation:oem-price-sweep] warned=${r.expiring} ` +
            `covered=${r.expiring_covered} missing=${r.missing} ` +
            `lapsed=${r.missing_lapsed} missingNotified=${r.missing_notified}`,
        );
      }
      if (r.error) {
        console.error(`[instrumentation:oem-price-sweep] sweep failed: ${r.error}`);
      }

      // 25 Nov item 1: a scheduled price reaching its day changes the price
      // without anyone saving — pending quotes it makes stale are rejected
      // here (the CEO's Approve re-checks too, for the hours in between).
      const { recheckPendingQuotes } = await import("@/lib/quotes/priceChangeRecheck");
      const q = await recheckPendingQuotes();
      if (q.rejected > 0 || q.failed > 0) {
        console.log(`[instrumentation:oem-price-sweep] pending quotes checked=${q.checked} rejected=${q.rejected} failed=${q.failed}`);
      }
    } catch (err) {
      // runOemPriceSweep already swallows its own failures; this catches the
      // import itself (e.g. a DB with no E-230 columns) so a broken sweep can
      // never take the ticker, or the boot, down with it.
      console.error(
        "[instrumentation:oem-price-sweep] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  // Last in the staggered kickoff queue — dialer (5s), Zoho (20s), dispatch
  // (35s), gateway (45s), dedup (60s), drive (90s). Nothing here is urgent to
  // the minute.
  const kickoff = setTimeout(trackTick(tick), 120_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), SWEEP_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log(
    `[instrumentation] oem-price-sweep (${Math.round(
      SWEEP_INTERVAL_MS / 60_000,
    )}m, ${WARN_DAYS}d notice) started in-process`,
  );
}

// ---------------------------------------------------------------------------
// Battery auction — open scheduled lots, close elapsed ones, pick winners.
// ---------------------------------------------------------------------------
// [E-234] The Battery Auction BRD calls for a BullMQ repeatable job. BullMQ is
// dead code here: `callQueue.add()` is never invoked, ecosystem.prod.config.js
// declares no worker process at all, and the sandbox worker is deliberately
// dormant (autorestart:false, after a 1136-restart loop). Vercel crons do not
// fire on the pm2 VPS either. An in-process ticker is the only mechanism that
// demonstrably runs in BOTH environments — the same conclusion, for the same
// reasons, as startBuybackDispatchTicker above.
//
// 15s, because the shortest legal auction window is 2 HOURS and the anti-snipe
// extension is 120s. A lot must not sit visibly "live" past its deadline for
// longer than a bidder would notice, and 15s is comfortably inside that while
// costing one cheap indexed query per tick (auction_lots_open_due_idx and
// auction_lots_close_due_idx are both partial, so they only cover the handful
// of lots actually in play).
export async function startAuctionTicker() {
  const TICK_INTERVAL_MS = 15_000;

  let inFlight = false;

  const tick = async () => {
    if (inFlight) return; // a slow tick must not stack
    inFlight = true;
    try {
      const { runAuctionTick } = await import("@/lib/nbfc/auction/scheduler");
      const r = await runAuctionTick();

      if (r.opened.length > 0 || r.closed.length > 0) {
        console.log(
          `[instrumentation:auction] opened=${r.opened.length} closed=${r.closed.length}` +
            (r.closed.length > 0
              ? ` (${r.closed
                  .map(
                    (c) =>
                      `${c.lot_code}:${c.winning_amount ?? "no-bid"}${c.reserve_met ? "" : " RESERVE-NOT-MET"}`,
                  )
                  .join(", ")})`
              : ""),
        );
      }

      // [E-234] The publish fan-out. Logged only when it did something, and
      // `failed` is called out separately from `skipped`: a skip is a dealer
      // with no email or the SMS gate being closed (expected), a failure is a
      // provider that rejected us (not).
      for (const f of r.fanned_out) {
        console.log(
          `[instrumentation:auction] ${f.lot_code} announced to ${f.dealers} dealer(s): ` +
            `sent=${f.sent} failed=${f.failed} skipped=${f.skipped}` +
            (f.remaining > 0 ? ` — ${f.remaining} dealer(s) still queued` : ""),
        );
      }

      // A lot that closed with bids but created no settlement is the one
      // outcome that needs a human: the money is agreed and nothing recorded
      // it. Loud, because it is silent everywhere else.
      const stuck = r.closed.filter(
        (c) => c.winning_bid_id !== null && c.reserve_met && !c.settlement_created,
      );
      if (stuck.length > 0) {
        console.error(
          `[instrumentation:auction] ${stuck.length} lot(s) closed with a winning bid but NO settlement ` +
            `(${stuck.map((c) => c.lot_code).join(", ")}) — most likely seller_tenant_id is null on a ` +
            `pre-E-232 lot. Investigate.`,
        );
      }
    } catch (err) {
      // Never let one bad tick kill the ticker — the lots are still in the
      // table and the next tick retries them.
      console.error(
        "[instrumentation:auction] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  // Staggered behind the dialer (5s), Zoho (20s) and buyback-dispatch (35s).
  const kickoff = setTimeout(trackTick(tick), 45_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] auction scheduler (15s) started in-process");
}

// ---------------------------------------------------------------------------
// Scraper batch queue — drain scraper_job_queue one job at a time.
// ---------------------------------------------------------------------------
// [E-241] This is the only thing that makes a batch move. A submission writes
// N rows to scraper_job_queue and returns; nothing else in the system would
// ever look at them again. Same reasoning as startAuctionTicker above and for
// the same three reasons: BullMQ is dead code here (`callQueue.add()` is never
// invoked and the sandbox worker is deliberately dormant), Vercel crons do not
// fire on the pm2 boxes, and an in-process ticker demonstrably runs in both.
//
// It is also what makes "recurring" work. A daily-window batch is not a
// schedule the app remembers — it is a pile of queued rows plus this tick
// asking, every 30 seconds, whether the window happens to be open right now. So
// the queue survives a pm2 restart, a deploy, and the end of the working day
// with no state to restore: the rows are on disk and the clock is Postgres's.
//
// 30s because the work behind one tick is one indexed claim query against a
// partial index (idx_scraper_job_queue_claim WHERE status='queued') plus a
// reconcile join, and the thing being waited for is a scrape that takes
// minutes. Ticking faster would only find the same run still running.
//
// runQueueTick() starts AT MOST ONE job and only when no run is in flight, so
// this cannot stack work no matter how long a scrape takes — the strictly
// serial behaviour the batch feature was specified with.
export async function startScraperQueueTicker() {
  // Skip on Vercel — a cron entry in vercel.json would own it there, and
  // /api/cron/scraper-queue/tick exists for exactly that.
  if (process.env.VERCEL === "1") return;

  // Explicit opt-out, e.g. to stop a second process competing. (It would not
  // corrupt anything — the FOR UPDATE SKIP LOCKED claim is the real guard —
  // but one draining process is easier to reason about in logs.)
  if (process.env.ENABLE_SCRAPER_QUEUE === "0") return;

  const TICK_INTERVAL_MS =
    Number(process.env.SCRAPER_QUEUE_INTERVAL_MS || "") || 30_000;

  let inFlight = false;

  const tick = async () => {
    if (inFlight) return; // a slow dispatch must not stack ticks
    inFlight = true;
    try {
      const { runQueueTick } = await import("@/lib/scraper/jobQueue");
      const r = await runQueueTick();

      // Log only when something happened. An empty queue is the steady state
      // and must not write a line every 30 seconds forever.
      if (r.dispatched) {
        console.log(
          `[instrumentation:scraper-queue] dispatched job ${r.dispatched.jobId} as run ${r.dispatched.runId}` +
            (r.reconciled > 0 ? ` (reconciled ${r.reconciled})` : ""),
        );
      }
    } catch (err) {
      // Never let one bad tick kill the ticker — the jobs are still queued and
      // the next tick retries them. The most likely cause by far is a database
      // without E-241, where every tick throws "relation scraper_job_queue does
      // not exist" and the pre-existing single-query scraper carries on fine.
      console.error(
        "[instrumentation:scraper-queue] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  // Last in the staggered kickoff queue — dialer (5s), Zoho (20s), dispatch
  // (35s), gateway (45s), auction (45s), dedup (60s), drive (90s), oem-price
  // (120s). Nothing here is urgent to the minute and a batch that waits an
  // extra two minutes on boot is indistinguishable from one that did not.
  const kickoff = setTimeout(trackTick(tick), 135_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log(
    `[instrumentation] scraper batch queue (${Math.round(
      TICK_INTERVAL_MS / 1000,
    )}s, serial) started in-process`,
  );
}

// ---------------------------------------------------------------------------
// KYC auto-approval SLA sweep — approve cases no admin acted on in time.
// ---------------------------------------------------------------------------
// [E-246] This is the only thing that makes the SLA expire. `submit-verification`
// stamps `admin_verification_queue.sla_due_at` and returns; without this tick
// the deadline is a column nobody reads. Same reasoning as startAuctionTicker
// and startScraperQueueTicker, and for the same three reasons: BullMQ is dead
// code here, the crons in vercel.json do not fire on the pm2 boxes, and an
// in-process ticker demonstrably runs in both environments.
//
// 10s (was 60s) — the settings screen allows per-card windows down to a single
// minute, and the team runs them that short in practice, so a card sitting
// visibly "pending" for up to a further minute past its own deadline reads as
// the feature being broken. The claim behind one tick is a single indexed
// UPDATE against a partial index (admin_verification_queue_sla_due_idx WHERE
// auto_approved_at IS NULL AND status='pending_itarang_verification'), so an
// idle tick is nearly free and six of them a minute still cost less than one
// dialer poll.
//
// runKycAutoApprovalTick() returns immediately when the feature is disabled,
// which is the shipped default — so this ticker is inert until an admin turns
// it on at /admin/settings → KYC Automation.
export async function startKycAutoApprovalTicker() {
  // Skip on Vercel — /api/cron/kyc-auto-approval owns it there.
  if (process.env.VERCEL === "1") return;

  const TICK_INTERVAL_MS = 10_000;

  let inFlight = false;

  const tick = async () => {
    if (inFlight) return; // a slow tick must not stack
    inFlight = true;
    try {
      const { runKycAutoApprovalTick } = await import("@/lib/kyc/auto-approval");
      await runKycAutoApprovalTick();
      // The tick logs its own counts when it did something; a quiet tick — the
      // overwhelmingly common case — says nothing.
    } catch (err) {
      // Never let one bad tick kill the ticker. The likeliest cause is a
      // database without E-246, where every tick throws "column sla_due_at does
      // not exist" and the manual KYC review carries on untouched.
      console.error(
        "[instrumentation:kyc-auto-approval] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  // Behind the scraper queue (135s) in the staggered kickoff — nothing here is
  // urgent to the minute and a case whose SLA expired hours ago can wait for
  // boot to settle.
  const kickoff = setTimeout(trackTick(tick), 150_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] KYC auto-approval SLA sweep (10s) started in-process");
}

// ---------------------------------------------------------------------------
// NBFC request SLA sweep — route NBFC document requests no admin acted on.
// ---------------------------------------------------------------------------
// [E-257] Same shape and same reasoning as startKycAutoApprovalTicker directly
// above: the write path stamps `nbfc_doc_requests.sla_due_at` /
// `nbfc_document_verifications.sla_due_at` and returns; without this tick the
// deadline is a column nobody reads. 60s because the windows are minutes to
// days, and an idle tick is three cheap claims against partial indexes.
//
// runNbfcRequestSlaTick() returns immediately when the feature is disabled,
// which is the shipped default — inert until an admin turns it on at
// /admin/settings/nbfc-request-sla.
/**
 * E-307 — Ecofy follow-up / meeting reminders. Every 5 minutes; each reminder
 * is claimed with UPDATE … RETURNING so it fires exactly once even with two
 * app instances. A database without E-307 throws on every tick ("column
 * next_follow_up_at does not exist") — logged, nothing else breaks.
 */
export async function startEcofyReminderTicker() {
  if (process.env.VERCEL === "1") return;

  const TICK_INTERVAL_MS = 5 * 60_000;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { runEcofyReminderTick } = await import("@/lib/ecofy/reminders");
      const r = await runEcofyReminderTick();
      if (r.followUps || r.appointments || r.synced) {
        console.log(`[instrumentation:ecofy-reminders] sent ${r.followUps} follow-up, ${r.appointments} meeting reminder(s); synced ${r.synced} CRM-kept entr(ies) to Ecofy`);
      }
    } catch (err) {
      console.error(
        "[instrumentation:ecofy-reminders] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  const kickoff = setTimeout(trackTick(tick), 170_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] Ecofy reminder sweep (5m) started in-process");
}

// D8 — the AI-call callback loop (src/lib/ai-dialer/callbackLoop.ts): 15 min
// before a promised callback the ISR is reminded (and, with the switch on, the
// lead is pushed into her NeoDove campaign); 30 min overdue with no call, the
// Sales Head is told. Each step claims its rows, so nothing is sent twice.
export async function startCallbackLoopTicker() {
  if (process.env.VERCEL === "1") return;

  const TICK_INTERVAL_MS = 5 * 60_000;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { runCallbackLoopTick } = await import("@/lib/ai-dialer/callbackLoop");
      const r = await runCallbackLoopTick();
      if (r.reminded || r.escalated || r.expired) {
        console.log(`[instrumentation:callback-loop] reminded ${r.reminded} (pushed ${r.pushed}), escalated ${r.escalated}, expired ${r.expired}`);
      }
    } catch (err) {
      console.error(
        "[instrumentation:callback-loop] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  const kickoff = setTimeout(trackTick(tick), 255_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] AI-call callback loop (5m) started in-process");
}

export async function startNbfcRequestSlaTicker() {
  // Skip on Vercel — /api/cron/nbfc-request-sla owns it there.
  if (process.env.VERCEL === "1") return;

  const TICK_INTERVAL_MS = 60_000;

  let inFlight = false;

  const tick = async () => {
    if (inFlight) return; // a slow tick must not stack
    inFlight = true;
    try {
      const { runNbfcRequestSlaTick } = await import("@/lib/nbfc/request-sla");
      await runNbfcRequestSlaTick();
    } catch (err) {
      // Never let one bad tick kill the ticker. The likeliest cause is a
      // database without E-257, where every tick throws "column sla_due_at
      // does not exist" and the manual NBFC Actions card carries on untouched.
      console.error(
        "[instrumentation:nbfc-request-sla] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  // Behind the KYC auto-approval sweep (150s) in the staggered kickoff.
  const kickoff = setTimeout(trackTick(tick), 165_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] NBFC request SLA sweep (60s) started in-process");
}

/**
 * Drain the attached-recording transcription queue.
 *
 * WHY AN IN-PROCESS TICKER AND NOT BullMQ
 *   The verdict is already recorded near the top of this file: BullMQ is dead
 *   code here (no worker in production, a deliberately dormant one in sandbox,
 *   callQueue.add() never called), and Vercel crons do not fire on the pm2 VPS.
 *   A ticker is the only mechanism that demonstrably runs in BOTH environments.
 *
 * WHY THE INTERVAL IS SHORTER THAN THE OTHERS
 *   Every other ticker here services background bookkeeping nobody is waiting
 *   on. This one services a person who just uploaded a recording and is
 *   watching a spinner. 15 seconds keeps that wait honest without meaningfully
 *   adding load — the claim query is a partial-index probe that matches nothing
 *   when the queue is empty, which is almost always.
 */
export async function startRecordingTranscriptionTicker() {
  // A cron entry would own it on Vercel.
  if (process.env.VERCEL === "1") return;

  // Explicit opt-out. Worth having: transcription is the one ticker in this
  // file that spends money per item, so an operator needs a way to stop it
  // without a deploy.
  if (process.env.ENABLE_RECORDING_TRANSCRIPTION === "0") return;

  const TICK_INTERVAL_MS =
    Number(process.env.RECORDING_TRANSCRIPTION_INTERVAL_MS || "") || 15_000;

  let inFlight = false;
  let tickCount = 0;

  const tick = async () => {
    // A 25 MB transcription can take the better part of a minute; without this
    // the 15s interval would stack four concurrent batches on one slow file.
    if (inFlight) return;
    inFlight = true;
    try {
      const { runTranscriptionTick, reapStuckRecordings } = await import(
        "@/lib/ai/transcription/recordingQueue"
      );

      // Free rows whose process died mid-transcription. Only occasionally —
      // it is a full-predicate scan and a pm2 restart is a rare event, but
      // without it a row killed mid-claim stays 'running' forever and shows
      // the reviewer a spinner that never resolves.
      if (tickCount % 20 === 0) {
        const reaped = await reapStuckRecordings();
        if (reaped > 0) {
          console.log(
            `[instrumentation:transcription] requeued ${reaped} interrupted recording(s)`,
          );
        }
      }
      tickCount += 1;

      const processed = await runTranscriptionTick();

      // Log only when something happened. An empty queue is the steady state
      // and must not write a line every 15 seconds forever.
      if (processed > 0) {
        console.log(
          `[instrumentation:transcription] processed ${processed} recording(s)`,
        );
      }
    } catch (err) {
      // Never let one bad tick kill the ticker. The likeliest cause by far is a
      // database without E-250, where every tick throws "relation
      // lead_call_recordings does not exist" — and everything else in the CRM,
      // including the AI dialer, carries on unaffected.
      console.error(
        "[instrumentation:transcription] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  // Staggered kickoff, after the scraper queue (135s) so boot is not a
  // thundering herd. Nothing here is urgent to the second on startup.
  const kickoff = setTimeout(trackTick(tick), 150_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log(
    `[instrumentation] recording transcription (${Math.round(
      TICK_INTERVAL_MS / 1000,
    )}s) started in-process`,
  );
}

// ---------------------------------------------------------------------------
// Google Drive mirror — back up every S3 object to Drive (E-255).
// ---------------------------------------------------------------------------
// The upload path (s3.ts → drive-mirror.ts) tries the Drive copy inline right
// after each S3 write; this ticker drains whatever that could not finish —
// rows written while the feature was off, uploads that failed on quota or a
// Google outage, presigned browser PUTs that never touched the server — and,
// every six hours, lists the S3 bucket to enqueue anything with no ledger row
// at all (the pre-existing corpus, and a safety net for missed hooks).
//
// runDriveMirrorTick() returns immediately while the feature is disabled,
// which is the shipped default — inert until an admin turns it on at
// /admin/settings/gdrive-mirror.
export async function startDriveMirrorTicker() {
  // Skip on Vercel — /api/cron/gdrive-mirror owns it there.
  if (process.env.VERCEL === "1") return;
  if (process.env.ENABLE_GDRIVE_MIRROR_TICKER === "0") return;

  const TICK_INTERVAL_MS = 60_000;
  const BACKFILL_EVERY_MS =
    Number(process.env.GDRIVE_MIRROR_BACKFILL_INTERVAL_MS || "") || 6 * 60 * 60_000;
  const MAX_PER_TICK = Number(process.env.GDRIVE_MIRROR_MAX_PER_TICK || "") || 25;

  let inFlight = false;
  let lastBackfillAt = 0;

  const tick = async () => {
    if (inFlight) return; // a slow tick must not stack
    inFlight = true;
    try {
      const { runDriveMirrorTick, runDriveMirrorBackfill } = await import(
        "@/lib/storage/drive-mirror"
      );
      const first = await runDriveMirrorTick({ max: MAX_PER_TICK, timeBudgetMs: 50_000 });
      if (first.skipped_reason) {
        // Disabled / unconfigured — nothing else to do this tick, and no
        // backfill either (the ledger would only pile up rows nobody drains).
        return;
      }
      if (first.done > 0 || first.failed > 0 || first.missing > 0) {
        console.log(
          `[instrumentation:gdrive-mirror] claimed=${first.claimed} done=${first.done} ` +
            `failed=${first.failed} missing=${first.missing} durationMs=${first.duration_ms}`,
        );
      }
      const now = Date.now();
      if (now - lastBackfillAt >= BACKFILL_EVERY_MS) {
        lastBackfillAt = now;
        const b = await runDriveMirrorBackfill();
        if (b.enqueued > 0) {
          console.log(
            `[instrumentation:gdrive-mirror] backfill listed=${b.listed} enqueued=${b.enqueued} durationMs=${b.duration_ms}`,
          );
        }
      }
    } catch (err) {
      // Never let one bad tick kill the ticker. The likeliest cause is a
      // database without E-255 ("relation storage_drive_mirror does not
      // exist"); uploads to S3 carry on untouched either way.
      console.error(
        "[instrumentation:gdrive-mirror] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  // Behind the NBFC request SLA sweep (165s) in the staggered kickoff.
  const kickoff = setTimeout(trackTick(tick), 180_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] Google Drive mirror sweep (60s) started in-process");
}
// ---------------------------------------------------------------------------
// Ops Console — the metric collector runner (E-210).
//
// One timer, per-collector cadence. This ticks every 60s and calls
// runDueCollectors(), which executes only the collectors whose last run is
// older than their own declared intervalMs. Adding a collector therefore does
// NOT mean adding a ticker — see src/lib/operations/collectors/index.ts.
//
// Deliberately no `VERCEL === "1"` guard, unlike the dialer and Zoho tickers
// above. Those short-circuit because vercel.json declares equivalent crons; the
// Ops Console has none, and in any case production runs on pm2 where Vercel
// crons never fire. This ticker is the only thing that runs the collectors.
//
// Each tick does three things: run due collectors, evaluate thresholds, and —
// once per IST day past 00:15 — freeze yesterday into ops_daily_snapshots and
// prune. One timer for all of it; there is no second scheduler to keep alive.
// ---------------------------------------------------------------------------
export async function startOpsMonitorTicker() {
  // Explicit opt-out, e.g. for a second process that also boots
  // instrumentation and would otherwise contend for every collector's lock.
  // (Contention is safe — the partial unique index makes the loser skip — but
  // it is pointless work and noisy in ops_collector_runs.)
  if (process.env.ENABLE_OPS_MONITOR === "0") {
    console.log("[instrumentation:ops-monitor] disabled via ENABLE_OPS_MONITOR=0");
    return;
  }

  const TICK_INTERVAL_MS = 60_000;

  // Which IST day the daily rollup last ran for. In memory on purpose — see the
  // rollup block in tick() for why that is safe.
  let lastDailyDate: string | null = null;

  let inFlight = false;
  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { runDueCollectors } = await import("@/lib/operations/runner");
      const outcomes = await runDueCollectors("ticker");

      if (outcomes.length > 0) {
        const ok = outcomes.filter((o) => o.status === "completed").length;
        const failed = outcomes.filter((o) => o.status === "failed");
        const samples = outcomes.reduce((sum, o) => sum + o.samples, 0);
        console.log(
          `[instrumentation:ops-monitor] ran=${outcomes.length} ok=${ok} failed=${failed.length} samples=${samples}`,
        );
        for (const f of failed) {
          console.error(
            `[instrumentation:ops-monitor] ${f.collector_id} failed: ${f.error}`,
          );
        }
      }

      // Threshold evaluation runs EVERY tick, not only when a collector fired.
      // It is cheap (one indexed read per metric) and it must not hang off
      // `outcomes.length` — the alerts it resolves are driven by samples that
      // may have landed on an earlier tick.
      const { evaluateAlerts } = await import("@/lib/operations/alerts");
      const alerts = await evaluateAlerts();
      if (alerts.opened > 0 || alerts.resolved > 0) {
        console.log(
          `[instrumentation:ops-monitor] alerts opened=${alerts.opened} ` +
            `resolved=${alerts.resolved} notified=${alerts.notified}`,
        );
      }

      // Daily rollup, once per IST day past 00:15. The last-run date is held in
      // memory: a restart just means the next tick past 00:15 redoes it, and
      // the UNIQUE(snapshot_date, metric_key, source) from E-210 makes that a
      // no-op rather than a duplicate.
      const { istDate, istHourMinute, previousIstDate, runDailySnapshot } =
        await import("@/lib/operations/daily");

      const today = istDate();
      const { hour, minute } = istHourMinute();
      // `>=` rather than `===`: a process that was down at 00:15 still catches
      // up on its first tick after boot instead of skipping the day entirely.
      if (lastDailyDate !== today && (hour > 0 || minute >= 15)) {
        const result = await runDailySnapshot(previousIstDate());
        // Stamped only on success — a failed rollup retries on the next tick.
        lastDailyDate = today;
        console.log(
          `[instrumentation:ops-monitor] daily rollup for ${result.snapshot_date}: ` +
            `${result.snapshots_written} snapshots, pruned ${result.samples_pruned} samples / ` +
            `${result.logs_pruned} logs / ${result.sessions_pruned} sessions / ` +
            `${result.login_events_pruned} login events / ` +
            `${result.module_visit_keys_pruned} module keys`,
        );
      }
    } catch (err) {
      // Never let a tick failure kill the ticker — the whole point of this
      // dashboard is that it keeps reporting when other things break.
      console.error(
        "[instrumentation:ops-monitor] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  // Staggered behind every other ticker (5s, 20s, 35s, 45s, 60s) so a cold
  // boot does not open five collectors' worth of queries while the dialer and
  // Zoho are already competing for the same max: 5 connection pool.
  const kickoff = setTimeout(trackTick(tick), 75_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] ops-monitor (60s) started in-process");
}

// ---------------------------------------------------------------------------
// E-287/E-288 — scheduled digest emails.
//
// Twice a day (09:00 and 19:00 IST by default, configurable per digest under
// Settings) mail a summary of a queue to its configured recipients: Dealer
// Validation and KYC Review today, whatever else is registered in
// src/lib/digests/registry.ts tomorrow. One ticker serves them all.
//
// Same runtime argument as every ticker above it: vercel.json's crons do not
// fire on the Hostinger PM2 boxes (docs/DEPLOY_RUNBOOK.md), so an in-process
// ticker is the only mechanism that demonstrably runs in BOTH sandbox and
// production. /api/cron/digest exists alongside it as a crontab backstop and a
// manual handle; the two are safe to run together because each send is CLAIMED
// by a (kind, digest_date, slot) row, so they can only ever split work, never
// duplicate it.
//
// WHY EVERY FIVE MINUTES FOR A TWICE-DAILY JOB. The tick is a cheap settings read
// that returns nothing 286 times out of 288; it is not the send. A slot stays due
// from its configured time until the end of its IST day, so five minutes is
// simply the worst-case lateness of a digest whose box was restarting when the
// clock struck — and the claim is what stops the other 287 ticks resending it.
// ---------------------------------------------------------------------------
export async function startDigestTicker() {
  // Skip on Vercel — a cron entry would own it there.
  if (process.env.VERCEL === "1") return;

  // Explicit opt-out, e.g. to stop a second process from contending for the
  // claim. Contention is safe (the loser is simply told the slot is taken) but
  // it is pointless work.
  if (process.env.ENABLE_DEALER_VALIDATION_DIGEST === "0") {
    console.log(
      "[instrumentation:digests] disabled via ENABLE_DEALER_VALIDATION_DIGEST=0",
    );
    return;
  }

  // OPT-IN OUTSIDE PRODUCTION — and this one is not paranoia, it is a bug that
  // already happened. `npm run dev` reads .env.local, .env.local points at a
  // shared AWS database (which of database-1/database-2 it names drifts), and
  // this ticker needs nothing else to fire: within 195 seconds of a developer
  // starting a dev server it claimed the day's slot and mailed a real digest to
  // care.itarang@gmail.com. The claim then made the slot terminal, so the
  // deployed app could not send the mail the recipients were actually waiting
  // for.
  //
  // Every OTHER ticker in this file is safe to run in dev because its work is
  // idempotent, internal, or self-correcting. This one is neither: it sends
  // once, to a fixed external address, and records that it did.
  //
  // So in development it stays dark unless somebody asks for it by name.
  // Testing the send has a purpose-built path that does NOT consume a slot:
  // Settings → <digest> → "Send test now", or
  // `scripts/verify-digests.ts <kind> <day> --render` to see the mail without
  // sending anything at all.
  if (
    process.env.NODE_ENV !== "production" &&
    process.env.ENABLE_DEALER_VALIDATION_DIGEST !== "1"
  ) {
    console.log(
      "[instrumentation:digests] not production — ticker dark. " +
        "Set ENABLE_DEALER_VALIDATION_DIGEST=1 to run it here (it sends REAL email " +
        "to the configured recipients and consumes the day's slot).",
    );
    return;
  }

  const TICK_INTERVAL_MS = 5 * 60_000;

  let inFlight = false;
  const tick = async () => {
    if (inFlight) return; // a slow mail provider must not stack ticks
    inFlight = true;
    try {
      // Imported inside the tick so the boot path stays light and the Drizzle
      // graph is never pulled into the Edge compile.
      const { runAllDigests } = await import("@/lib/digests/engine");
      const r = await runAllDigests({ triggeredBy: "ticker" });

      // Log only when something actually happened. A tick that finds no slot due
      // is the normal case ~286 times a day and must not write a line.
      for (const o of r.outcomes) {
        if (o.sent) {
          const headline = o.figures?.activity
            .filter((l) => !l.indent)
            .slice(0, 3)
            .map((l) => `${l.label}=${l.value}`)
            .join(" ");
          console.log(
            `[instrumentation:digests] sent ${o.kind} ${o.slot} digest for ${o.digestDate} ` +
              `to ${o.recipients?.length ?? 0} recipient(s)` +
              (headline ? ` — ${headline}` : ""),
          );
        } else if (o.error) {
          console.error(
            `[instrumentation:digests] ${o.kind} ${o.slot} digest for ${o.digestDate} FAILED: ${o.error}`,
          );
        }
        // A `skipped` outcome is the ordinary "someone else already sent it"
        // and is deliberately silent.
      }
    } catch (err) {
      // Never let a bad tick kill the ticker: the slot is still unclaimed (or
      // reclaimable), so the next tick retries it.
      console.error(
        "[instrumentation:digests] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  // Last in the staggered kickoff queue, behind ops-monitor (75s), drive (90s),
  // oem-price (120s), scraper (135s), kyc/transcription (150s), nbfc-sla (165s),
  // drive-mirror (180s) and drive-sales (195s). Nothing here is urgent to the
  // minute, and a digest is the last thing that should compete with the app
  // finishing its boot.
  const kickoff = setTimeout(trackTick(tick), 210_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] digests (5m) started in-process");
}

// ---------------------------------------------------------------------------
// E-280 — Google Drive sales-invoice scan.
//
// The revenue-side twin of startDriveExpenseTicker above. The company moved off
// Zoho onto Vyapar, which has no API, so sales invoices now arrive only as PDFs
// filed in Drive; without this the CEO's revenue figure stops moving.
//
// This is the mechanism that actually runs. Vercel crons do not fire on the
// Hostinger PM2 boxes, so /api/cron/drive-sales is the secondary path (VPS
// crontab) and this is the primary one.
//
// Concurrency is handled inside runSalesScan by a DB `running` row scoped to
// sales runs, so this tick, the admin button and the cron route cannot
// double-import — and a sales scan does not block an expense scan, since the
// two read disjoint folders and write different tables.
// ---------------------------------------------------------------------------
export async function startDriveSalesTicker() {
  // Skip on Vercel — the cron entry owns it there.
  if (process.env.VERCEL === "1") return;

  // Explicit opt-out, e.g. to stop a second process double-scanning.
  if (process.env.ENABLE_DRIVE_SALES_SCAN === "0") return;

  // No service-account credentials → nothing to scan. Say so once at boot
  // rather than failing silently every six hours.
  if (!process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || !process.env.GOOGLE_PRIVATE_KEY) {
    console.log(
      "[instrumentation:drive-sales] Google service account not configured — ticker disabled",
    );
    return;
  }

  const SCAN_INTERVAL_MS =
    Number(process.env.DRIVE_SALES_SCAN_INTERVAL_MS || "") || 6 * 60 * 60_000;
  const MAX_FILES = Number(process.env.DRIVE_SALES_MAX_FILES_PER_RUN || "") || 25;

  let inFlight = false;
  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      // Imported inside the tick so the boot path stays light and the
      // googleapis graph is never pulled into the Edge compile.
      const { runSalesScan } = await import("@/lib/sales/driveSalesScan");
      const r = await runSalesScan({ triggeredBy: null, maxFiles: MAX_FILES });

      // Log only when something actually happened — a quiet folder should not
      // write a line every six hours forever.
      if (r.status === "skipped") {
        if (r.skipped_reason) {
          console.log(`[instrumentation:drive-sales] skipped — ${r.skipped_reason}`);
        }
      } else if (r.files_new > 0 || r.failed > 0 || r.status === "failed") {
        console.log(
          `[instrumentation:drive-sales] status=${r.status} seen=${r.files_seen} ` +
            `new=${r.files_new} imported=${r.imported} duplicate=${r.skipped_duplicate} ` +
            `attention=${r.needs_attention} unsupported=${r.unsupported} failed=${r.failed} ` +
            `durationMs=${r.duration_ms}`,
        );
      }
      if (r.error) {
        console.error(`[instrumentation:drive-sales] run failed: ${r.error}`);
      }
    } catch (err) {
      // runSalesScan records its own failure to sales_scan_runs; surface it.
      console.error(
        "[instrumentation:drive-sales] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  // 195s — the next free slot after the Drive mirror sweep at 180s, so a cold
  // boot does not fire every job at once. This one is last on purpose: it is
  // the least urgent and the most expensive per tick.
  const kickoff = setTimeout(trackTick(tick), 195_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), SCAN_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  // Tracker ID 9 — one extra scan per IST day from 08:30, so the 09:00 Daily
  // Sales email reads Revenue at most ~30 minutes old instead of up to six
  // hours. A 5-minute tick that claims a digest_runs row per IST day (the
  // monitor-morning pattern), so it is ~1 cheap claim attempt per tick and
  // one scan per day across every process. Shares `inFlight` with the
  // interval scan so the two never overlap in this process.
  const DAILY_TICK_MS = 5 * 60_000;
  const dailyTick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { runDailySalesScan } = await import("@/lib/sales/driveSalesScanDaily");
      const r = await runDailySalesScan({ maxFiles: MAX_FILES, triggeredBy: "ticker" });
      // "not_due" / "already_claimed" are the normal case and stay silent.
      if (r.ran) {
        const line = `[instrumentation:drive-sales] daily 08:30 scan for ${r.istDate}: ${r.status} — ${r.detail}`;
        if (r.status === "failed") console.error(line);
        else console.log(line);
      }
    } catch (err) {
      console.error(
        "[instrumentation:drive-sales] daily tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };
  // Off outside production unless opted in: a dev process on a shared DB
  // would otherwise take the day's claim and the real box would skip it.
  const dailyEnabled =
    process.env.NODE_ENV === "production" || process.env.ENABLE_DRIVE_SALES_DAILY === "1";
  if (dailyEnabled) {
    const daily = setInterval(trackTick(dailyTick, "daily"), DAILY_TICK_MS);
    if (typeof daily.unref === "function") daily.unref();
  }

  console.log(
    `[instrumentation] drive-sales-scan (${Math.round(
      SCAN_INTERVAL_MS / 60_000,
    )}m + daily 08:30 IST) started in-process`,
  );
}

// ---------------------------------------------------------------------------
// E-298 — dealer payment-confirmation reminder.
// ---------------------------------------------------------------------------
// confirm-dispatch stamps loan_sanctions.dealer_payment_status = 'pending' and
// asks the dealer once. If they still haven't answered 48h later (compared
// against Postgres now(), never this process's clock) the dealer is re-pushed
// ONCE and dealer_payment_reminded_at is stamped — a claim-first UPDATE, so
// several app instances ticking together still send one reminder.
export async function startDealerPaymentReminderTicker() {
  if (process.env.VERCEL === "1") return;

  const TICK_INTERVAL_MS = 15 * 60_000;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { runDealerPaymentReminderTick } = await import(
        "@/lib/leads/dealer-payment-confirmation"
      );
      const n = await runDealerPaymentReminderTick();
      if (n > 0) console.log(`[instrumentation:dealer-payment-reminder] reminded ${n}`);
    } catch (err) {
      // Likeliest cause: a database without E-298 ("column dealer_payment_status
      // does not exist"). Nothing else depends on this tick.
      console.error(
        "[instrumentation:dealer-payment-reminder] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  // Low priority: behind the digest kickoff in the staggered start.
  const kickoff = setTimeout(trackTick(tick), 210_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] dealer payment reminder sweep (15m) started in-process");
}

// ---------------------------------------------------------------------------
// ID 204 — EMI messages to customers, hourly.
//
// Ages the EMIs first (runEmiAging: scheduled → overdue, DPD — it only ever
// ran as a Vercel cron, which never fires on the PM2 boxes), then sends the
// scheduled EMI messages for the pilot lender from the configured hour. Each
// message is claimed once per EMI (emi_customer_messages, E-365), so hourly
// ticks and a restart never send twice. Ships off (Admin > Settings > EMI
// messages); off the live site the job claims nothing (ID 125).
// ---------------------------------------------------------------------------

export async function startEmiMessagesTicker() {
  if (process.env.VERCEL === "1") return;

  const TICK_INTERVAL_MS = 60 * 60_000;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { runEmiMessages } = await import("@/lib/emi-messages/run");
      const r = await runEmiMessages();
      if (r.sent > 0) console.log(`[instrumentation:emi-messages] sent ${r.sent}`);
    } catch (err) {
      console.error(
        "[instrumentation:emi-messages] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  const kickoff = setTimeout(trackTick(tick), 260_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] EMI aging + EMI messages (1h) started in-process");
}

// ---------------------------------------------------------------------------
// ID 220 — dispatched sales become delivered after DISPATCH_TO_SOLD_DAYS.
//
// The job was only in vercel.json, which never fires on the PM2 live server,
// so a sale stayed 'Dispatched' until the dealer pressed Mark delivered. A
// 5-minute tick claims one run per IST day from 09:30 (digest_runs, the Drive
// 08:30 scan pattern). Off outside production unless opted in, so a dev
// process on a shared DB cannot take the day's claim.
// ---------------------------------------------------------------------------
export async function startDispatchToSoldTicker() {
  if (process.env.VERCEL === "1") return;
  if (process.env.NODE_ENV !== "production" && process.env.ENABLE_DISPATCH_TO_SOLD === undefined) return;
  if (process.env.ENABLE_DISPATCH_TO_SOLD === "0") return;

  const TICK_INTERVAL_MS = 5 * 60_000;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { runDailyDispatchToSold } = await import("@/lib/sales/dispatchToSold");
      const r = await runDailyDispatchToSold();
      if (r.ran) {
        console.log(`[instrumentation:dispatch-to-sold] ${r.istDate}: ${r.moved} delivered, ${r.failed} failed`);
      }
    } catch (err) {
      console.error(
        "[instrumentation:dispatch-to-sold] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  const kickoff = setTimeout(trackTick(tick), 265_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] dispatch-to-sold (daily 09:30 IST) started in-process");
}

// ---------------------------------------------------------------------------
// Fleet Monitor — the 08:00 IST card to Telegram.
//
// Same runtime argument as every ticker above: vercel.json's crons do not fire
// on the Hostinger PM2 boxes (docs/DEPLOY_RUNBOOK.md), so an in-process ticker
// is the only mechanism that demonstrably runs. /api/cron/monitor-morning is
// the crontab backstop and the manual handle; the two are safe to run together
// because the send is CLAIMED by a (kind, digest_date, slot) row in
// digest_runs, so they can only split work, never duplicate it.
//
// WHY EVERY FIVE MINUTES FOR A ONCE-DAILY JOB. The tick is a cheap env read
// plus one claim attempt that returns nothing 287 times out of 288. A slot
// stays due from 08:00 until the end of its IST day, so five minutes is simply
// the worst-case lateness of a card whose box was restarting when the clock
// struck — and the claim is what stops the other 287 ticks resending it.
//
// DARK OUTSIDE PRODUCTION, for the same reason startDigestTicker is: this
// sends to a fixed external chat and records that it did, so a developer
// running the app with a copy of the production env would both post to the
// real group and make the day's slot terminal, stopping the deployed app from
// sending the card anyone was waiting for. Force it with
// ENABLE_MONITOR_MORNING=1, or use `?force=1` on the cron route.
// ---------------------------------------------------------------------------
export async function startMonitorMorningTicker() {
  // Skip on Vercel — a cron entry would own it there.
  if (process.env.VERCEL === "1") return;

  if (process.env.ENABLE_MONITOR_MORNING === "0") {
    console.log("[instrumentation:monitor-morning] disabled via ENABLE_MONITOR_MORNING=0");
    return;
  }

  if (
    process.env.NODE_ENV !== "production" &&
    process.env.ENABLE_MONITOR_MORNING !== "1"
  ) {
    console.log(
      "[instrumentation:monitor-morning] not production — ticker dark. " +
        "Set ENABLE_MONITOR_MORNING=1 to run it here (it posts to the REAL Telegram " +
        "chat and consumes the day's slot).",
    );
    return;
  }

  // No bot token is the ordinary state on a box that is not meant to send.
  // Say so once at boot rather than failing quietly every five minutes.
  if (!process.env.TELEGRAM_BOT_TOKEN?.trim() || !process.env.TELEGRAM_CHAT_ID?.trim()) {
    console.log(
      "[instrumentation:monitor-morning] TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set — ticker dark.",
    );
    return;
  }

  const TICK_INTERVAL_MS = 5 * 60_000;

  let inFlight = false;
  const tick = async () => {
    if (inFlight) return; // Chromium is slow; ticks must not stack
    inFlight = true;
    try {
      // Imported inside the tick so the boot path stays light and the Drizzle
      // graph is never pulled into the Edge compile.
      const { runMonitorMorningReport } = await import("@/lib/monitor/morning-report");
      const r = await runMonitorMorningReport({ triggeredBy: "ticker" });

      // Log only when something happened. "not_due" is the normal case ~287
      // times a day and must not write a line.
      if (r.sent) {
        console.log(
          `[instrumentation:monitor-morning] sent ${r.kind} for ${r.istDate} (message ${r.messageId})`,
        );
      } else if (r.reason === "failed") {
        console.error(`[instrumentation:monitor-morning] FAILED: ${r.error}`);
      }
    } catch (err) {
      // Never let a bad tick kill the ticker: the slot is still unclaimed (or
      // reclaimable), so the next tick retries it.
      console.error(
        "[instrumentation:monitor-morning] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  // Behind the digests kickoff at 210s. Launching Chromium is the most
  // expensive thing any ticker in this file does, and 08:00 is a window hours
  // wide — there is nothing to gain by competing with the app's boot for it.
  const kickoff = setTimeout(trackTick(tick), 225_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] monitor-morning (5m, 08:00 IST slot) started in-process");
}

// ---------------------------------------------------------------------------
// Green Energy News (E-306) — the CEO dashboard's news aggregator.
//
// Every 30 minutes this ASKS for a refresh; runGreenNewsRefresh itself refuses
// to run again within 2 h of the last successful run, so the effective cadence
// is 2-hourly and a second process (or the /api/cron/green-news backstop) only
// ever splits work. The morning brief is written by the first run after
// 06:00 IST and is unique per IST day.
//
// Dark outside production unless ENABLE_GREEN_NEWS=1: a dev box pointed at the
// shared DB would otherwise spend Gemini quota and fill the shared table.
// ---------------------------------------------------------------------------
export async function startGreenNewsTicker() {
  if (process.env.VERCEL === "1") return;

  if (process.env.ENABLE_GREEN_NEWS === "0") {
    console.log("[instrumentation:green-news] disabled via ENABLE_GREEN_NEWS=0");
    return;
  }

  if (process.env.NODE_ENV !== "production" && process.env.ENABLE_GREEN_NEWS !== "1") {
    console.log(
      "[instrumentation:green-news] not production — ticker dark. " +
        "Set ENABLE_GREEN_NEWS=1 to run it here (it writes to the shared news tables and calls Gemini).",
    );
    return;
  }

  const TICK_INTERVAL_MS = 30 * 60_000;

  let inFlight = false;
  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { runGreenNewsRefresh } = await import("@/lib/news/run");
      const r = await runGreenNewsRefresh({ triggeredBy: "ticker" });
      if (r.ran) {
        console.log(
          `[instrumentation:green-news] run ${r.runId}: fetched ${r.fetched}, inserted ${r.inserted}, ` +
            `classified ${r.classified}, brief ${r.briefWritten ? "written" : "not due"}` +
            (r.failedSources.length ? `, ${r.failedSources.length} source(s) failed` : ""),
        );
      } else if (r.reason === "failed") {
        console.error(`[instrumentation:green-news] FAILED: ${r.error}`);
      }
    } catch (err) {
      console.error("[instrumentation:green-news] tick failed:", err instanceof Error ? err.message : err);
    } finally {
      inFlight = false;
    }
  };

  // 240s out — behind every other kickoff; a news fetch is the least urgent
  // thing a freshly-booted process could be doing.
  const kickoff = setTimeout(trackTick(tick), 240_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] green-news (30m ask, 2h effective) started in-process");
}

/**
 * WhatsApp Sales Assistant (docs/wa-assistant/PLAN.md) — every 60s:
 *   • pending previews past their 10-minute expiry → `expired` (the executor's
 *     own `expires_at > now()` check is the authority; this keeps the table and
 *     the log-review queries honest);
 *   • actions stuck in `executing` for 5 minutes → `failed` (the process died
 *     mid-write; its transaction rolled back, so nothing was written).
 * Also reports a WA_ASSIST_* misconfiguration ONCE at boot instead of throwing
 * at module load, which would break `next build` (plan (c)17). The rest of the
 * CRM is unaffected by a missing WA config — the webhook just answers 503.
 * Dark until E-309 is applied (the first tick finds no table and says so).
 */
export async function startWaAssistantSweepTicker() {
  if (process.env.VERCEL === "1") return;
  if (process.env.ENABLE_WA_ASSIST_SWEEP === "0") {
    console.log("[instrumentation:wa-assist] sweep disabled via ENABLE_WA_ASSIST_SWEEP=0");
    return;
  }

  const { readWaAssistEnv } = await import("@/lib/wa-assistant/env");
  const cfg = readWaAssistEnv();
  if (!cfg.ok) {
    console.warn(`[instrumentation:wa-assist] WhatsApp Assistant not configured (webhook will answer 503): ${cfg.problems.join("; ")}`);
  }

  const TICK_INTERVAL_MS = 60_000;
  let inFlight = false;
  let tableMissingLogged = false;
  const tick = async () => {
    if (inFlight) return; // a slow tick must not stack
    inFlight = true;
    try {
      const { sweepActions } = await import("@/lib/assistant/executor");
      const r = await sweepActions();
      if (r.expired || r.failed) {
        console.log(`[instrumentation:wa-assist] sweep: ${r.expired} expired, ${r.failed} stuck → failed`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // 42P01 = undefined_table: E-309 not applied on this database yet.
      if (/assistant_actions/.test(msg) && /does not exist/.test(msg)) {
        if (!tableMissingLogged) console.log("[instrumentation:wa-assist] assistant_actions missing (apply E-309) — sweep idle");
        tableMissingLogged = true;
      } else {
        console.error("[instrumentation:wa-assist] sweep failed:", msg);
      }
    } finally {
      inFlight = false;
    }
  };
  // After every other kickoff (last one is 225s).
  const kickoff = setTimeout(trackTick(tick), 240_000);
  if (typeof kickoff.unref === "function") kickoff.unref();
  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();
  console.log("[instrumentation] wa-assistant action sweep (60s) started in-process");
}

// ---------------------------------------------------------------------------
// Dealer agreement status refresh (tracker ID 53, 29 Sep 2026).
// ---------------------------------------------------------------------------
// The agreement status only moved while someone had the dealer review page
// open. This asks Digio about every open, initiated agreement every 15 minutes
// through the same refresh the button uses. Same shape and reasoning as the
// tickers above: the vercel.json crons do not fire on the pm2 boxes;
// /api/cron/dealer-agreement-refresh is the backstop.
export async function startDealerAgreementRefreshTicker() {
  if (process.env.VERCEL === "1") return;

  const TICK_INTERVAL_MS = 15 * 60_000;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { runDealerAgreementRefreshSweep } = await import("@/lib/agreement/autoRefreshSweep");
      const r = await runDealerAgreementRefreshSweep();
      if (r.changed || r.failed) {
        console.log(
          `[instrumentation:agreement-refresh] checked=${r.checked} changed=${r.changed} failed=${r.failed}`,
        );
      }
    } catch (err) {
      console.error(
        "[instrumentation:agreement-refresh] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  const kickoff = setTimeout(trackTick(tick), 210_000);
  if (typeof kickoff.unref === "function") kickoff.unref();
  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] dealer agreement refresh sweep (15 min) started in-process");
}

// ---------------------------------------------------------------------------
// Dealer agreement expiry reminder (tracker ID 53).
// ---------------------------------------------------------------------------
// /api/cron/dealer-agreement-expiry-reminder was only ever a Vercel cron, and
// those do not fire on the pm2 boxes — so no signer was ever reminded. This
// runs the same runner hourly in-process; it is idempotent per signer per ~20h
// through dealer_agreement_events, so hourly ticks (and the cron route as the
// backstop) still send at most one reminder a day.
export async function startAgreementExpiryReminderTicker() {
  if (process.env.VERCEL === "1") return;

  const TICK_INTERVAL_MS = 60 * 60_000;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { runAgreementExpiryReminders } = await import("@/lib/agreement/expiryReminder");
      const r = await runAgreementExpiryReminders();
      if (r.emailsSent || r.whatsappSent || r.errors.length) {
        console.log(
          `[instrumentation:agreement-expiry] considered=${r.signersConsidered} ` +
            `emails=${r.emailsSent} whatsapp=${r.whatsappSent} errors=${r.errors.length}`,
        );
      }
    } catch (err) {
      console.error(
        "[instrumentation:agreement-expiry] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  const kickoff = setTimeout(trackTick(tick), 215_000);
  if (typeof kickoff.unref === "function") kickoff.unref();
  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] dealer agreement expiry reminder (hourly) started in-process");
}

// ---------------------------------------------------------------------------
// Tracker ID 5 — dealer reorder reminders (E-334): the daily Orange nudge to
// each owner, the monthly Dormant win-back list, the CEO's "turned Dormant"
// alert. Hourly; each mail is claimed in account_reminder_log, so it goes out
// once per period whatever the restarts. Nothing before 10:00 IST.
// ---------------------------------------------------------------------------
export async function startDealerReorderReminderTicker() {
  if (process.env.VERCEL === "1") return;

  const TICK_INTERVAL_MS = 60 * 60_000;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { runReorderReminders } = await import("@/lib/accounts/reorderReminders");
      const r = await runReorderReminders();
      if (r.orange || r.winback || r.ceoAlerted || r.errors.length) {
        console.log(
          `[instrumentation:dealer-reorder] orange=${r.orange} winback=${r.winback} ` +
            `ceo=${r.ceoAlerted} errors=${r.errors.length}`,
          r.errors.length ? r.errors : "",
        );
      }
    } catch (err) {
      console.error(
        "[instrumentation:dealer-reorder] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  const kickoff = setTimeout(trackTick(tick), 220_000);
  if (typeof kickoff.unref === "function") kickoff.unref();
  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] dealer reorder reminders (hourly) started in-process");
}

// ---------------------------------------------------------------------------
// Tracker ID 86 — lead clocks. Rebuilds lead_clocks (E-337) for every lead
// from calls, visits, assignments and status moves: first attempt / contact,
// the time limit in force, and "Limit passed". Hourly; one full rebuild takes
// seconds (14k leads on prod). The daily email, dashboards, downloads and the
// event log read the table. A database without E-337 is a no-op.
// ---------------------------------------------------------------------------
export async function startLeadClocksTicker() {
  if (process.env.VERCEL === "1") return;

  const TICK_INTERVAL_MS = 60 * 60_000;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { refreshLeadClocks } = await import("@/lib/leads/clocks");
      await refreshLeadClocks();
    } catch (err) {
      console.error(
        "[instrumentation:lead-clocks] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  const kickoff = setTimeout(trackTick(tick), 225_000);
  if (typeof kickoff.unref === "function") kickoff.unref();
  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] lead clocks (hourly) started in-process");
}

// ---------------------------------------------------------------------------
// Tracker ID 171 — invoice data gap alert. Hourly from office opening (10:00
// IST): when no new invoice has been read for the `invoice_stale_days` time
// limit (3 working days by default, office calendar), every admin gets ONE
// bell a day — claimed in digest_runs, so restarts and several processes never
// ring twice (src/lib/sales/invoiceFreshness.ts).
// ---------------------------------------------------------------------------
export async function startInvoiceFreshnessTicker() {
  if (process.env.VERCEL === "1") return;

  const TICK_INTERVAL_MS = 60 * 60_000;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    const istHour = Number(
      new Date().toLocaleString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hour12: false }),
    );
    if (istHour < 10) return;
    inFlight = true;
    try {
      const { alertIfInvoicesStale } = await import("@/lib/sales/invoiceFreshness");
      const outcome = await alertIfInvoicesStale();
      if (outcome === "sent") console.log("[instrumentation:invoice-freshness] stale-invoice alert sent to admins");
    } catch (err) {
      console.error(
        "[instrumentation:invoice-freshness] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  const kickoff = setTimeout(trackTick(tick), 245_000);
  if (typeof kickoff.unref === "function") kickoff.unref();
  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] invoice freshness alert (hourly from 10:00 IST) started in-process");
}

// ---------------------------------------------------------------------------
// Tracker ID 174 — "Stock to upload" sweep (E-348). Hourly from 10:00 IST: re-checks every
// open task's serials against the buyer dealer's stock (closes complete ones)
// and escalates tasks still open after 2 working days — one bell to Admin and
// the CEO, claimed by the UPDATE so restarts never ring twice
// (src/lib/inventory/stockUploadTasks/service.ts). No-op without E-348.
// ---------------------------------------------------------------------------
export async function startStockUploadSweepTicker() {
  if (process.env.VERCEL === "1") return;

  const TICK_INTERVAL_MS = 60 * 60_000;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    // Office hours only (from 10:00 IST): an escalation bell at 01:00 helps nobody.
    const istHour = Number(
      new Date().toLocaleString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hour12: false }),
    );
    if (istHour < 10) return;
    inFlight = true;
    try {
      const { sweepStockTasks } = await import("@/lib/inventory/stockUploadTasks/service");
      const r = await sweepStockTasks();
      if (r.closed || r.escalated) {
        console.log(`[instrumentation:stock-upload] closed=${r.closed} escalated=${r.escalated}`);
      }
    } catch (err) {
      console.error(
        "[instrumentation:stock-upload] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  const kickoff = setTimeout(trackTick(tick), 250_000);
  if (typeof kickoff.unref === "function") kickoff.unref();
  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] stock-upload task sweep (hourly) started in-process");
}

// ---------------------------------------------------------------------------
// ID 227 — scheduled jobs that were only in vercel.json, which never fires on
// the PM2 servers. Each runs here now; Ops Console > Jobs shows its last run
// (scheduled_job_state, E-372). The list of every job, its runner and the
// ones deliberately left off: src/lib/operations/scheduledJobs.ts.
// ---------------------------------------------------------------------------

/** Offline-battery alerts every 15 min (only while the device feed is alive). */
export async function startIotOfflineScanTicker() {
  if (process.env.VERCEL === "1") return;
  if (process.env.ENABLE_IOT_OFFLINE_SCAN === "0") return;

  const TICK_INTERVAL_MS = 15 * 60_000;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { runOfflineScanTick } = await import("@/lib/iot/alerts/offlineScanTick");
      const r = await runOfflineScanTick();
      if (r.ran) console.log("[instrumentation:iot-offline-scan] scanned", JSON.stringify(r.result));
    } catch (err) {
      console.error(
        "[instrumentation:iot-offline-scan] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  const kickoff = setTimeout(trackTick(tick), 270_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] iot-offline-scan (15m) started in-process");
}

/** AI call costs fetched from Bolna / ElevenLabs every 15 min (the retry net). */
export async function startCallCostBackfillTicker() {
  if (process.env.VERCEL === "1") return;
  if (process.env.ENABLE_CALL_COST_BACKFILL === "0") return;

  const TICK_INTERVAL_MS = 15 * 60_000;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { backfillCallCosts } = await import("@/lib/ai/storage/backfillCallCosts");
      await backfillCallCosts();
    } catch (err) {
      console.error(
        "[instrumentation:call-cost-backfill] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  const kickoff = setTimeout(trackTick(tick), 275_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] call-cost-backfill (15m) started in-process");
}

/**
 * Priya KPI task 5 — the AI dialer daily report, emailed to Settings › Dialer
 * alerts once a day from 19:20 IST (dialling ends at 19:00). Since 3 Dec 2026
 * it is one "Current Campaign Snapshot" per active campaign (funnel, outcomes,
 * retries, drops, quality KPIs vs the previous day, AI-written issues and
 * actions — src/lib/ai-dialer/readout/campaignSnapshot*.ts), not one
 * all-campaigns table. A 5-minute tick claims the day in
 * digest_runs (kind 'ai_dialer_readout'). Off with ENABLE_AI_DIALER_READOUT=0;
 * like every job send, suppressed off the live site.
 */
export async function startAiDialerReadoutTicker() {
  if (process.env.VERCEL === "1") return;
  if (process.env.ENABLE_AI_DIALER_READOUT === "0") return;

  const TICK_INTERVAL_MS = 5 * 60_000;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { runOncePerIstDay } = await import("@/lib/runtime/dailyJob");
      // 3 Dec 2026: the all-campaigns readout became one "Current Campaign
      // Snapshot" email per active campaign. Same digest_runs kind and time.
      const { runDailyCampaignSnapshots } = await import("@/lib/ai-dialer/readout/campaignSnapshotQuery");
      const r = await runOncePerIstDay("ai_dialer_readout", { hour: 19, minute: 20 }, () => runDailyCampaignSnapshots());
      if (r.ran) console.log(`[instrumentation:ai-dialer-readout] ${r.istDate}: ${JSON.stringify(r.counts)}`);
    } catch (err) {
      console.error(
        "[instrumentation:ai-dialer-readout] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  const kickoff = setTimeout(trackTick(tick), 290_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] ai-dialer-readout (daily 19:20 IST) started in-process");
}

/**
 * E-401 — PJP (the ASM's weekly dealer plan): the Monday 09:00 week prompt,
 * the 07:00 today list, the 19:00 end-of-day reasons + tomorrow's confirm,
 * and the 00:10 nightly sweep (planned → not visited; Saturday closes the
 * week). One 5-minute tick; runOncePerIstDay claims each job's day in
 * digest_runs. Off outside production unless ENABLE_PJP_JOBS=1, and idle
 * until E-401 is applied (hasPjp). Pushes go out from the Assistant number.
 */
export async function startPjpTicker() {
  if (process.env.VERCEL === "1") return;
  if (process.env.NODE_ENV !== "production" && process.env.ENABLE_PJP_JOBS === undefined) return;
  if (process.env.ENABLE_PJP_JOBS === "0") return;

  const TICK_INTERVAL_MS = 5 * 60_000;
  let inFlight = false;
  let offLogged = false;

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { hasPjp } = await import("@/lib/pjp/pjpStore");
      if (!(await hasPjp())) {
        if (!offLogged) console.log("[instrumentation:pjp] pjp_plans missing (apply E-401) — jobs idle");
        offLogged = true;
        return;
      }
      const { runOncePerIstDay } = await import("@/lib/runtime/dailyJob");
      const jobs = await import("@/lib/pjp/pjpJobs");
      const slots: Array<[string, { hour: number; minute: number }, () => Promise<Record<string, unknown>>]> = [
        ["pjp_nightly", { hour: 0, minute: 10 }, () => jobs.runPjpNightly()],
        ["pjp_today", { hour: 7, minute: 0 }, () => jobs.runPjpTodayList()],
        ["pjp_week_prompt", { hour: 9, minute: 0 }, () => jobs.runPjpWeekPrompt()],
        ["pjp_tomorrow", { hour: 19, minute: 0 }, () => jobs.runPjpTomorrow()],
      ];
      for (const [kind, slot, fn] of slots) {
        try {
          const r = await runOncePerIstDay(kind, slot, fn);
          if (r.ran) console.log(`[instrumentation:pjp] ${kind} ${r.istDate}: ${JSON.stringify(r.counts)}`);
        } catch (err) {
          console.error(`[instrumentation:pjp] ${kind} failed:`, err instanceof Error ? err.message : err);
        }
      }
    } catch (err) {
      console.error("[instrumentation:pjp] tick failed:", err instanceof Error ? err.message : err);
    } finally {
      inFlight = false;
    }
  };

  const kickoff = setTimeout(trackTick(tick), 295_000);
  if (typeof kickoff.unref === "function") kickoff.unref();
  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();
  console.log("[instrumentation] pjp jobs (00:10 / 07:00 / Mon 09:00 / 19:00 IST) started in-process");
}

/**
 * NBFC nightly: CDS → PCI → anomaly flags → COR expiry, once a day from 05:30
 * IST (the old vercel.json time). A 5-minute tick claims the day in
 * digest_runs (kind 'nbfc_nightly'). Off outside production unless opted in,
 * so a dev process on a shared DB cannot take the day's claim.
 */
export async function startNbfcNightlyTicker() {
  if (process.env.VERCEL === "1") return;
  if (process.env.NODE_ENV !== "production" && process.env.ENABLE_NBFC_NIGHTLY === undefined) return;
  if (process.env.ENABLE_NBFC_NIGHTLY === "0") return;

  const TICK_INTERVAL_MS = 5 * 60_000;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { runOncePerIstDay } = await import("@/lib/runtime/dailyJob");
      const { runNbfcNightly } = await import("@/lib/nbfc/nightly");
      const r = await runOncePerIstDay("nbfc_nightly", { hour: 5, minute: 30 }, runNbfcNightly);
      if (r.ran) {
        const line = `[instrumentation:nbfc-nightly] ${r.istDate}: ${JSON.stringify(r.counts)}`;
        if (r.failed) console.error(`[instrumentation:nbfc-nightly] step failed: ${line}`);
        else console.log(line);
      }
    } catch (err) {
      console.error(
        "[instrumentation:nbfc-nightly] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  const kickoff = setTimeout(trackTick(tick), 280_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] nbfc-nightly (daily 05:30 IST) started in-process");
}

/**
 * ID 201 — "DigiLocker request expired" history lines for both borrowers, even
 * when nobody opens the Aadhaar card. Every 15 min; same once-keys as the
 * status routes, so a line is never written twice.
 */
export async function startDigilockerExpiryTicker() {
  if (process.env.VERCEL === "1") return;
  if (process.env.ENABLE_DIGILOCKER_EXPIRY_SWEEP === "0") return;

  const TICK_INTERVAL_MS = 15 * 60_000;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { runDigilockerExpirySweep } = await import("@/lib/kyc/digilockerExpirySweep");
      const r = await runDigilockerExpirySweep();
      if (r.main + r.coBorrower > 0) {
        console.log(`[instrumentation:digilocker-expiry] expired: ${r.main} main, ${r.coBorrower} co-borrower`);
      }
    } catch (err) {
      console.error(
        "[instrumentation:digilocker-expiry] tick failed:",
        err instanceof Error ? err.message : err,
      );
    } finally {
      inFlight = false;
    }
  };

  const kickoff = setTimeout(trackTick(tick), 285_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log("[instrumentation] digilocker-expiry (15m) started in-process");
}

/**
 * E-393 — LinkedIn Outreach (tasks/linkedin-outreach-dev-plan.md). One 60s tick
 * runs the three jobs the plan put on BullMQ queues (li-search, li-poll,
 * li-send): BullMQ is dead code on the pm2 boxes, so like every other worker
 * here this is an in-process ticker. Pacing lives in the data (caps counted
 * from li_action_log, a random gap from the last send, FOR UPDATE SKIP LOCKED
 * claims), so the tick rate does not change how fast anything is sent.
 * Sends happen only on the live CRM or with LI_ALLOW_SENDS=1 / ALLOW_JOB_SENDS=1.
 * Twin: /api/cron/linkedin/tick.
 */
export async function startLinkedInTicker() {
  if (process.env.VERCEL === "1") return;
  if (process.env.ENABLE_LI_WORKER === "0") return;

  const TICK_INTERVAL_MS = Number(process.env.LI_TICK_INTERVAL_MS || "") || 60_000;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const { runLinkedInTick } = await import("@/lib/linkedin/workers/searchTick");
      const r = await runLinkedInTick();
      if (r.send.sent || r.send.refused || r.poll.polled || r.search.started || r.search.refreshed) {
        console.log(
          `[instrumentation:linkedin] sent ${r.send.sent}, refused ${r.send.refused}, polled ${r.poll.polled}, ` +
            `search started ${r.search.started} / refreshed ${r.search.refreshed}`,
        );
      }
    } catch (err) {
      // Most likely a database without E-393 — every tick throws "relation li_accounts does not exist".
      console.error("[instrumentation:linkedin] tick failed:", err instanceof Error ? err.message : err);
    } finally {
      inFlight = false;
    }
  };

  const kickoff = setTimeout(trackTick(tick), 300_000);
  if (typeof kickoff.unref === "function") kickoff.unref();

  const interval = setInterval(trackTick(tick), TICK_INTERVAL_MS);
  if (typeof interval.unref === "function") interval.unref();

  console.log(`[instrumentation] linkedin outreach (${Math.round(TICK_INTERVAL_MS / 1000)}s) started in-process`);
}
