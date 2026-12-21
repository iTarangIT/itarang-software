// One-off: apply E-410 (Trontek partner module) to database-1 (sandbox) or database-2 (prod).
//
//   node scripts/_apply-e410.mjs database-1
//
// Creates nine partner_* tables and touches no existing one. Reads that host's
// URL from the env file, never prints it. Stops if a partner_* table that is not
// ours is already there. Applies twice (the second pass must be a no-op), then
// re-checks on a FRESH connection.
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
const file = readFileSync("drizzle/E-410_trontek_partner.sql", "utf8");
const expected = [...file.matchAll(/CREATE TABLE IF NOT EXISTS "(\w+)"/g)].map((m) => m[1]).sort();
const partnerTables = async (db) =>
  (await db`SELECT table_name AS t FROM information_schema.tables
             WHERE table_schema = 'public' AND table_name LIKE 'partner\_%' ORDER BY 1`).map((r) => r.t);

const sql = postgres(url, { ...opts, onnotice: () => {} });
try {
  const before = await partnerTables(sql);
  console.log("partner_* tables before:", before.length ? before.join(", ") : "none");
  const clash = before.filter((t) => expected.includes(t));
  if (clash.length && clash.length !== expected.length) throw new Error(`some tables already exist: ${clash.join(", ")}`);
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
  const after = (await partnerTables(check)).filter((t) => expected.includes(t));
  const [{ n }] = await check`SELECT count(*)::int AS n FROM information_schema.columns
                               WHERE table_schema = 'public' AND table_name IN ${check(expected)}`;
  const orgs = await check`SELECT slug, name, is_active FROM partner_orgs`;
  console.log(`tables ${after.length} of ${expected.length}, columns ${n}, companies: ${orgs.map((o) => o.slug).join(", ")}`);
  const ok = after.length === 9 && n === 87 && orgs.length === 1;
  console.log(ok ? "E-410 verified" : "E-410 NOT as expected");
  if (!ok) process.exitCode = 1;
} finally {
  await check.end();
}
