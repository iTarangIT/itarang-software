// One-off: apply E-408 (Other Finance charge mode) to database-1 (sandbox) or database-2 (prod).
//
//   node scripts/_apply-e408.mjs database-1
//
// Adds charge_mode / full_file_charge / verification_prices (dealer configs) and charge_mode / full_file_charge_ledger_id / verification_charges (plans). Reads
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
const file = readFileSync("drizzle/E-408_other_finance_charge_mode.sql", "utf8");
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
  const cols = await check`
    SELECT table_name, column_name, data_type, character_maximum_length AS len
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name IN ('other_finance_dealer_configs', 'other_finance_plans')
       AND column_name IN ('charge_mode', 'full_file_charge', 'verification_prices', 'full_file_charge_ledger_id', 'verification_charges')
     ORDER BY 1, 2`;
  for (const c of cols) console.log(`${c.table_name}.${c.column_name}: ${c.data_type}(${c.len})`);
  const ok = cols.length === 6;
  console.log(ok ? "E-408 verified (6 columns)" : `E-408 NOT as expected (${cols.length} of 6 columns)`);
  if (!ok) process.exitCode = 1;
} finally {
  await check.end();
}
