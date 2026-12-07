// One-off: apply E-403 (PJP review + visit report) to database-1 (sandbox) or database-2 (prod).
//
//   node scripts/_apply-e403.mjs database-1
//
// Adds pjp_plans.review_status / submitted_at / reviewed_by / reviewed_at /
// review_note (+ CHECK + index) and pjp_plan_stops.visit_report jsonb. Reads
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
const file = readFileSync("drizzle/E-403_pjp_review_visit_report.sql", "utf8");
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
  const idx = await check`SELECT indexname FROM pg_indexes WHERE tablename = 'pjp_plans' ORDER BY indexname`;
  const chk = await check`SELECT conname FROM pg_constraint WHERE conname = 'pjp_plans_review_status_chk'`;
  const dist = await check`SELECT review_status, count(*)::int AS n FROM pjp_plans GROUP BY 1 ORDER BY 1`;
  const p = new Set(plans.map((c) => c.column_name));
  const s = new Set(stops.map((c) => c.column_name));
  console.log("pjp_plans columns:", plans.length, [...p].join(", "));
  console.log("pjp_plan_stops has visit_report:", s.has("visit_report"));
  console.log("indexes:", idx.map((i) => i.indexname).join(", "));
  console.log("review_status rows:", dist.map((r) => `${r.review_status}=${r.n}`).join(", ") || "(no plans)");
  const ok =
    ["review_status", "submitted_at", "reviewed_by", "reviewed_at", "review_note"].every((c) => p.has(c)) &&
    s.has("visit_report") &&
    idx.some((i) => i.indexname === "pjp_plans_review_status_idx") &&
    chk.length === 1;
  console.log(ok ? "E-403 verified" : "E-403 NOT as expected");
  if (!ok) process.exitCode = 1;
} finally {
  await check.end();
}
