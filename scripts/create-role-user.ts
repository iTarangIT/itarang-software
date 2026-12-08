/**
 * Seeds (or refreshes) one CRM login for any internal role — the generic form
 * of create-partner-user.ts.
 *
 *   node --import tsx --env-file=.env.local scripts/create-role-user.ts \
 *        --role sales_head --email sales_head@itarang.com --name "Sales Head" --password password
 *
 * Writes to BOTH stores, because they are read by different layers and a login
 * that exists in only one fails in a confusing way:
 *   - Supabase Auth        → app_metadata.role is what src/middleware.ts reads
 *                            to resolve the role and pick the landing page.
 *   - public.users on RDS  → what requireAuth()/requireRole() read. A missing
 *                            row degrades to a synthetic {role:"user"} object
 *                            and every page 403s with no clue why.
 *
 * Supabase Auth is ONE shared project for sandbox and prod; only the users row
 * is per database. Run once per database (point DATABASE_URL / the env file at
 * each in turn) — the second run finds the auth user and only refreshes it.
 *
 * Keyed on the Supabase auth UUID, never on email — Supabase lowercases emails
 * while users.email is mixed-case across historical rows.
 *
 * Idempotent: re-running resets the password, refreshes app_metadata and the
 * RDS row. It REFUSES to change the role of an auth user that already carries
 * a different role unless --force is given (a typo must not demote a real
 * account).
 *
 * Requires: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, DATABASE_URL.
 */

import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";

const ROLES = [
  "ceo",
  "business_head",
  "sales_head",
  "sales_manager",
  "sales_executive",
  "asm",
  "inside_sales_rep",
  "finance_controller",
  "inventory_manager",
  "service_engineer",
  "sales_order_manager",
  "admin",
  "partner",
  "operations",
  "it",
] as const;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const role = arg("role");
const email = arg("email")?.trim();
const name = arg("name")?.trim() || (email ? email.split("@")[0] : "");
const password = arg("password") ?? "password";
const force = process.argv.includes("--force");

if (!role || !(ROLES as readonly string[]).includes(role)) {
  console.error(`--role must be one of: ${ROLES.join(", ")}`);
  process.exit(1);
}
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error("--email is required");
  process.exit(1);
}
if (password.length < 6) {
  console.error("--password must be at least 6 characters (Supabase minimum)");
  process.exit(1);
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const databaseUrl = process.env.DATABASE_URL;
if (!supabaseUrl || !serviceRoleKey) {
  console.error("NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not set");
  process.exit(1);
}
if (!databaseUrl) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

// Narrowed copies: the guards above exit the process, but TypeScript does not
// carry a module-level narrowing into run().
const EMAIL: string = email;
const ROLE: string = role;

const supabase = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });
const sql = postgres(databaseUrl, { ssl: { rejectUnauthorized: false }, max: 1 });

/** GoTrue admin has no by-email getter; page listUsers so a big tenant never truncates. */
async function findAuthUserByEmail(target: string) {
  const want = target.toLowerCase();
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`listUsers page ${page} failed: ${error.message}`);
    const hit = data.users.find((u) => (u.email || "").toLowerCase() === want);
    if (hit) return hit;
    if (data.users.length < 200) return null;
  }
  return null;
}

async function run() {
  const dbHost = new URL(databaseUrl!).hostname;
  console.log(`Seeding ${ROLE} user: ${EMAIL}`);
  console.log(`  target DB: ${dbHost.split(".")[0]}`);

  const existing = await findAuthUserByEmail(EMAIL);
  let authId: string;
  if (existing) {
    const current = (existing.app_metadata as Record<string, unknown> | null)?.role;
    if (current && current !== ROLE && !force) {
      throw new Error(`auth user exists with role "${String(current)}" — re-run with --force to change it to ${ROLE}`);
    }
    authId = existing.id;
    const { error } = await supabase.auth.admin.updateUserById(authId, {
      password,
      email_confirm: true,
      app_metadata: { ...(existing.app_metadata || {}), role: ROLE },
      user_metadata: { ...(existing.user_metadata || {}), role: ROLE, full_name: name },
    });
    if (error) throw new Error(`Failed to update auth user: ${error.message}`);
    console.log(`  auth user existed — password + role refreshed (id: ${authId})`);
  } else {
    const { data, error } = await supabase.auth.admin.createUser({
      email: EMAIL,
      password,
      email_confirm: true,
      app_metadata: { role: ROLE },
      user_metadata: { role: ROLE, full_name: name },
    });
    if (error) throw new Error(`Failed to create auth user: ${error.message}`);
    authId = data.user.id;
    console.log(`  auth user created (id: ${authId})`);
  }

  // RDS users row — password_hash stays NULL: authentication is Supabase's.
  const before = await sql`SELECT id, role, is_active FROM users WHERE id = ${authId}::uuid OR LOWER(email) = LOWER(${EMAIL})`;
  for (const r of before) {
    if (r.id !== authId && r.role !== ROLE && !force) {
      throw new Error(`users row ${String(r.id)} already carries ${EMAIL} with role "${String(r.role)}" — re-run with --force to repoint it`);
    }
  }
  await sql`
    INSERT INTO users (id, email, name, role, is_active, must_change_password, created_at, updated_at)
    VALUES (${authId}::uuid, ${EMAIL}, ${name}, ${ROLE}, true, false, NOW(), NOW())
    ON CONFLICT (id) DO UPDATE SET
      email = EXCLUDED.email,
      name = EXCLUDED.name,
      role = EXCLUDED.role,
      is_active = true,
      must_change_password = false,
      updated_at = NOW()
  `;
  // A legacy row with the same email under another id would win requireAuth()'s email fallback.
  await sql`
    UPDATE users SET role = ${ROLE}, is_active = true, must_change_password = false, updated_at = NOW()
    WHERE LOWER(email) = LOWER(${EMAIL}) AND id <> ${authId}::uuid
  `;
  console.log(`  RDS users row ready (${before.length ? "updated" : "inserted"})`);

  const { error: loginErr } = await supabase.auth.signInWithPassword({ email: EMAIL, password });
  if (loginErr) throw new Error(`Login test failed: ${loginErr.message}`);
  console.log("  login verified");
  console.log(`\n  ${EMAIL}  /  ${password}  →  role ${ROLE}\n`);
  await sql.end();
  process.exit(0);
}

run().catch(async (err) => {
  console.error("Fatal:", err instanceof Error ? err.message : err);
  try {
    await sql.end();
  } catch {
    /* already closed */
  }
  process.exit(1);
});
