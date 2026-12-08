// One-off: apply E-405 (Other Finance Phase 2 + 3) to database-1 (sandbox) or database-2 (prod).
//
//   node scripts/_apply-e405.mjs database-1
//
// Device requests, customer messages, statements, alert notices + the new
// columns on dealer_wallets / other_finance_plans / dealer configs. Reads
// that host's URL from the env file, never prints it. Applies twice (the second
// pass must be a no-op), then re-checks the columns on a FRESH connection.
import postgres from "postgres";
import { readFileSync } from "node:fs";

const target = process.argv[2];
if (!["database-1", "database-2"].includes(target)) throw new Error("usage: database-1 | database-2");
const line = readFileSync(process.env.ENV_FILE ?? ".env.local", "utf8")
  .split(/\r?\n/)
  .find((l) => /^\s*#?\s*DATABASE_URL=/.test(l) && l.includes(`${target}.`));
if (!line) throw new Error(`no DATABASE_URL for ${target} in the env file`);
const url = line.replace(/^\s*#?\s*DATABASE_URL=/, "").trim().replace(/^["']|["']$/g, "");
const host = new URL(url).host;
if (!host.startsWith(`${target}.`)) throw new Error(`host mismatch: ${host}`);
console.log("target:", host.split(".")[0]);

const opts = { max: 1, prepare: false, ssl: { rejectUnauthorized: false } };
const file = readFileSync("drizzle/E-405_other_finance_phase2_3.sql", "utf8");
const sql = postgres(url, { ...opts, onnotice: (n) => console.log("notice:", n.message) });
try {
  for (const pass of [1, 2]) {
    await sql.begin((tx) => tx.unsafe(file));
    console.log(`pass ${pass}: ok`);
  }
} finally {
  await sql.end();
}

const check = postgres(url, opts);
try {
  const want = ["other_finance_device_requests", "other_finance_customer_messages", "other_finance_statements", "other_finance_alert_notices"];
  const rows = await check`
    SELECT table_name, count(*)::int AS cols FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ANY(${want}) GROUP BY 1 ORDER BY 1`;
  const cols = await check`
    SELECT table_name, column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND (
       (table_name = 'dealer_wallets' AND column_name LIKE 'auto_recharge_%') OR
       (table_name = 'other_finance_plans' AND column_name IN ('device_id','access_warned_at','access_ended_notified_at','renewed_count','renewal_ledger_id','immobilised_at','mobilised_at')) OR
       (table_name = 'other_finance_dealer_configs' AND column_name IN ('reminder_settings','alert_prefs')))
     ORDER BY 1, 2`;
  const idx = await check`SELECT indexname FROM pg_indexes WHERE tablename = ANY(${want}) ORDER BY indexname`;
  for (const r of rows) console.log(`${r.table_name}: ${r.cols} columns`);
  console.log("new columns:", cols.length, "(expect 18) indexes:", idx.length, "(expect ≥ 11)");
  const have = new Set(rows.map((r) => r.table_name));
  const ok = want.every((t) => have.has(t)) && cols.length === 18 && idx.length >= 11;
  console.log(ok ? "E-405 verified" : "E-405 NOT as expected");
  if (!ok) process.exitCode = 1;
} finally {
  await check.end();
}
