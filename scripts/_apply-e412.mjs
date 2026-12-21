// One-off: apply E-412 (Trontek customers without a dealer) to database-1 (sandbox) or database-2 (prod).
//
//   node scripts/_apply-e412.mjs database-1
//
// Creates one table, partner_leads, and adds the "Trontek (Direct)" account (4 rows).
// Changes no existing row. Reads that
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
const file = readFileSync("drizzle/E-412_trontek_direct_customers.sql", "utf8");
const columns = async (db) =>
  (await db`SELECT column_name AS c FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'partner_leads' ORDER BY 1`).map((r) => r.c);

const sql = postgres(url, { ...opts, onnotice: () => {} });
try {
  console.log("partner_leads before:", (await columns(sql)).join(", ") || "none");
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
  const [seed] = await check`
    SELECT (SELECT count(*) FROM accounts a JOIN dealers d ON d.dealer_id = a.id JOIN users u ON u.dealer_id = a.id
              JOIN partner_applications p ON p.account_id = a.id
             WHERE a.id = 'ACC-TRONTEK-HOUSE' AND u.role = 'dealer' AND u.is_active)::int AS n`;
  const ok = (await columns(check)).join() === "created_at,executive_id,lead_id,org_id" && seed.n === 1;
  console.log(ok ? "E-412 verified" : "E-412 NOT as expected");
  if (!ok) process.exitCode = 1;
} finally {
  await check.end();
}
