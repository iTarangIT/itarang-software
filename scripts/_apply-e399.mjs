// One-off: apply E-399 (post-sanction documents) to database-1 (sandbox) or database-2 (prod).
//
//   node scripts/_apply-e399.mjs database-1
//
// New table lead_post_sanction_docs + type check + index. Reads that host's URL from the env
// file, never prints it. Applies twice (the second pass must be a no-op), then re-checks the
// table on a FRESH connection.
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
const file = readFileSync("drizzle/E-399_post_sanction_documents.sql", "utf8");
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
    SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'lead_post_sanction_docs' ORDER BY ordinal_position`;
  console.table(cols);
  const [idx] = await check`SELECT 1 AS ok FROM pg_indexes WHERE indexname = 'lead_post_sanction_docs_lead_idx'`;
  const ok = cols.length === 15 && !!idx;
  console.log(ok ? "E-399 verified" : "E-399 NOT as expected");
  if (!ok) process.exitCode = 1;
} finally {
  await check.end();
}
