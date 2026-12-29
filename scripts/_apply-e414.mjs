// One-off: apply E-414 (Other/Self Finance payment receipts) to database-1 (sandbox) or database-2 (prod).
//
//   node scripts/_apply-e414.mjs database-1
//
// Creates one table, other_finance_receipts, and touches no existing one. Reads that
// host's URL from the env file, never prints it. Applies twice (the second pass
// must be a no-op), then re-checks on a FRESH connection.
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
const file = readFileSync("drizzle/E-414_other_finance_receipts.sql", "utf8");
const columns = async (db) =>
  (await db`SELECT column_name AS c FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'other_finance_receipts' ORDER BY 1`).map((r) => r.c);

const sql = postgres(url, { ...opts, onnotice: () => {} });
try {
  console.log("other_finance_receipts before:", (await columns(sql)).join(", ") || "none");
  for (const pass of [1, 2]) {
    await sql.begin(async (tx) => {
      await tx`SET LOCAL lock_timeout = '10s'`;
      await tx.unsafe(file);
    });
    console.log(`pass ${pass}: ok`);
  }
} finally {
  await sql.end();
}

const check = postgres(url, opts);
try {
  const ok = (await columns(check)).join() === "attempts,created_at,dealer_code,email_error,email_status,id,ledger_id,receipt_no,sms_error,sms_status,updated_at,whatsapp_error,whatsapp_status";
  console.log(ok ? "E-414 verified" : "E-414 NOT as expected");
  if (!ok) process.exitCode = 1;
} finally {
  await check.end();
}
