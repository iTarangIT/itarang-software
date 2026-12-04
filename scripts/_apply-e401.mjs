// One-off: apply E-401 (PJP plans + stops) to database-1 (sandbox) or database-2 (prod).
//
//   node scripts/_apply-e401.mjs database-1
//
// New tables pjp_plans + pjp_plan_stops, CHECKs and indexes. Reads that host's URL
// from the env file, never prints it. Applies twice (the second pass must be a
// no-op), then re-checks both tables on a FRESH connection.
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
const file = readFileSync("drizzle/E-401_pjp_plans.sql", "utf8");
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
  const plans = await check`
    SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'pjp_plans' ORDER BY ordinal_position`;
  const stops = await check`
    SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'pjp_plan_stops' ORDER BY ordinal_position`;
  const idx = await check`
    SELECT indexname FROM pg_indexes
     WHERE tablename IN ('pjp_plans', 'pjp_plan_stops') ORDER BY indexname`;
  console.log("pjp_plans columns:", plans.length, plans.map((c) => c.column_name).join(", "));
  console.log("pjp_plan_stops columns:", stops.length, stops.map((c) => c.column_name).join(", "));
  console.log("indexes:", idx.map((i) => i.indexname).join(", "));
  const names = new Set(idx.map((i) => i.indexname));
  const ok =
    plans.length === 17 &&
    stops.length === 22 &&
    ["pjp_plans_owner_week_open_uniq", "pjp_plan_stops_plan_day_idx", "pjp_plan_stops_day_status_idx", "pjp_plan_stops_visit_uniq"].every((n) => names.has(n));
  console.log(ok ? "E-401 verified" : "E-401 NOT as expected");
  if (!ok) process.exitCode = 1;
} finally {
  await check.end();
}
