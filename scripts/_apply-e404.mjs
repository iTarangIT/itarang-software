// One-off: apply E-404 (Other Finance + dealer wallet) to database-1 (sandbox) or database-2 (prod).
//
//   node scripts/_apply-e404.mjs database-1
//
// Creates the dealer wallet trio + the five other_finance_* tables and the
// file-number sequence (docs/other-finance-plan-v3.html). Reads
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
const file = readFileSync("drizzle/E-404_other_finance.sql", "utf8");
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
  const want = [
    "dealer_wallets", "dealer_wallet_ledger", "dealer_wallet_inflows",
    "other_finance_dealer_configs", "other_finance_plans", "other_finance_verifications",
    "other_finance_installments", "other_finance_payments",
  ];
  const rows = await check`
    SELECT table_name, count(*)::int AS cols FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ANY(${want}) GROUP BY 1 ORDER BY 1`;
  const seq = await check`SELECT 1 FROM pg_class WHERE relkind = 'S' AND relname = 'other_finance_file_seq'`;
  const idx = await check`SELECT indexname FROM pg_indexes WHERE tablename = ANY(${want}) ORDER BY indexname`;
  for (const r of rows) console.log(`${r.table_name}: ${r.cols} columns`);
  console.log("indexes:", idx.length, "sequence:", seq.length === 1);
  const have = new Set(rows.map((r) => r.table_name));
  const ok = want.every((t) => have.has(t)) && seq.length === 1 && idx.length >= 14;
  console.log(ok ? "E-404 verified" : "E-404 NOT as expected");
  if (!ok) process.exitCode = 1;
} finally {
  await check.end();
}
