// One-off: apply E-402 (lead transfer requests) to database-1 (sandbox) or database-2 (prod).
//
//   node scripts/_apply-e402.mjs database-1
//
// New table lead_transfer_requests, its CHECK and indexes. Reads that host's URL
// from the env file, never prints it. Applies twice (the second pass must be a
// no-op), then re-checks the table on a FRESH connection.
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
const file = readFileSync("drizzle/E-402_lead_transfer_requests.sql", "utf8");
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
    SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'lead_transfer_requests' ORDER BY ordinal_position`;
  const idx = await check`
    SELECT indexname FROM pg_indexes WHERE tablename = 'lead_transfer_requests' ORDER BY indexname`;
  console.log("lead_transfer_requests columns:", cols.length, cols.map((c) => c.column_name).join(", "));
  console.log("indexes:", idx.map((i) => i.indexname).join(", "));
  const names = new Set(idx.map((i) => i.indexname));
  const ok =
    cols.length === 12 &&
    ["lead_transfer_requests_open_uniq", "lead_transfer_requests_owner_idx", "lead_transfer_requests_requester_idx", "lead_transfer_requests_status_idx", "lead_transfer_requests_lead_idx"].every((n) => names.has(n));
  console.log(ok ? "E-402 verified" : "E-402 NOT as expected");
  if (!ok) process.exitCode = 1;
} finally {
  await check.end();
}
