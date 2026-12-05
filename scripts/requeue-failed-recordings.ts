/**
 * Put call recordings that failed during an OpenAI outage back in the queue.
 *
 * The recording queue (src/lib/ai/transcription/recordingQueue.ts) gives up
 * after 3 attempts, and a recording that transcribed but could not be scored is
 * stored as `done` with "Transcribed, but scoring failed: …". Neither is
 * retried later. So recordings that failed while the OpenAI account was out of
 * credit (Dec 2026) stay without a band after the balance is topped up.
 *
 * This resets those rows to `pending` (attempts 0, next attempt now). The live
 * server's recording ticker then transcribes and scores them as usual. No model
 * call is made here.
 *
 * Only rows whose error points at the model provider are touched (credits,
 * quota, 429/5xx, scoring failed). A recording whose audio cannot be read is
 * left alone. Evidence uploads are never transcribed, so they are skipped too.
 *
 * DRY RUN BY DEFAULT:
 *   node --import tsx --env-file=.env.local scripts/requeue-failed-recordings.ts [--days=14]
 *   node --import tsx --env-file=.env.local scripts/requeue-failed-recordings.ts --apply
 */
import { sql } from "drizzle-orm";

import { db } from "@/lib/db";

const apply = process.argv.includes("--apply");
const days = Number(process.argv.find((a) => a.startsWith("--days="))?.split("=")[1] ?? 14);

// Errors a retry can fix: the provider was out of credit, rate-limited or down,
// or the transcript was fine and only the scoring call failed.
const PROVIDER_ERROR = String.raw`credit|quota|insufficient|429|rate.?limit|openai|5\d\d|timed? ?out|network|scoring failed`;

function rowsOf<T>(result: unknown): T[] {
    return (((result as { rows?: T[] }).rows ?? (result as T[])) || []) as T[];
}

async function main() {
    console.log(`database: ${(process.env.DATABASE_URL ?? "").match(/@([^.:/]+)/)?.[1] ?? "?"} · ${apply ? "APPLY" : "dry run"} · last ${days} day(s)`);

    const where = sql`
        created_at > now() - make_interval(days => ${days})
        AND purpose <> 'evidence'
        AND (status = 'failed' OR (status = 'done' AND error LIKE 'Transcribed, but scoring failed%'))
        AND error ~* ${PROVIDER_ERROR}
    `;

    const rows = rowsOf<{ id: string; lead_id: string; status: string; error: string; created_at: string }>(
        await db.execute(sql`
            SELECT id, lead_id, status, left(error, 120) AS error, created_at
              FROM lead_call_recordings
             WHERE ${where}
             ORDER BY created_at
        `),
    );

    const byReason = new Map<string, number>();
    for (const r of rows) byReason.set(`${r.status}: ${r.error}`, (byReason.get(`${r.status}: ${r.error}`) ?? 0) + 1);
    console.log(`${rows.length} recording(s) to requeue`);
    for (const [reason, n] of [...byReason].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${reason}`);

    if (!apply) {
        console.log(`\ndry run — pass --apply to requeue them.`);
        return;
    }
    if (rows.length === 0) return;

    const updated = rowsOf<{ id: string }>(
        await db.execute(sql`
            UPDATE lead_call_recordings
               SET status = 'pending', attempts = 0, next_attempt_at = now(), claimed_at = NULL, error = NULL
             WHERE ${where}
            RETURNING id
        `),
    );
    console.log(`\nrequeued ${updated.length}. The server's recording ticker picks them up (2 per tick).`);
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error(err);
        process.exit(1);
    });
