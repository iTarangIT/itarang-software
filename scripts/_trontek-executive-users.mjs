// One-off (22 Dec 2026): give every Trontek sales executive their login-less users row
// (src/lib/trontek/executiveUser.ts) and link their WhatsApp number to it, so the Sales
// Head can tag them as a dealer's owner and their number works like an iTarang
// salesperson's. New executives get this automatically; this covers the ones before.
//
//   node scripts/_trontek-executive-users.mjs database-1            # dry run: lists what would change
//   node scripts/_trontek-executive-users.mjs database-1 --apply    # writes
//
// users.id = partner_members.id; email exec-<id>@no-login.trontek.invalid; role trontek_executive.
// No Supabase sign-in is created, so nobody can log in. Re-running is a no-op.
// Never prints the database URL or anyone's personal details (only counts and ids).
import postgres from "postgres";
import { readFileSync } from "node:fs";

const [target, flag] = process.argv.slice(2);
if (!["database-1", "database-2"].includes(target)) throw new Error("usage: database-1 | database-2 [--apply]");
const apply = flag === "--apply";
const line = readFileSync(".env.local", "utf8")
  .split(/\r?\n/)
  .find((l) => /^\s*#?\s*DATABASE_URL=/.test(l) && l.includes(`${target}.`));
if (!line) throw new Error(`no DATABASE_URL for ${target} in .env.local`);
const url = line.replace(/^\s*#?\s*DATABASE_URL=/, "").trim().replace(/^["']|["']$/g, "");
if (!new URL(url).host.startsWith(`${target}.`)) throw new Error("host mismatch");
console.log("target:", target, apply ? "(APPLY)" : "(dry run)");

const sql = postgres(url, { max: 1, prepare: false, ssl: { rejectUnauthorized: false } });
try {
  const execs = await sql`
    SELECT m.id, m.full_name, m.is_active, u.id AS user_id, u.role AS user_role
      FROM partner_members m LEFT JOIN users u ON u.id = m.id
     WHERE m.kind = 'executive'`;
  const clash = execs.filter((e) => e.user_id && e.user_role !== "trontek_executive");
  if (clash.length) throw new Error(`users id already taken by another role: ${clash.map((e) => e.id).join(", ")}`);
  const missing = execs.filter((e) => !e.user_id);
  const numbers = await sql`
    SELECT o.id, po.member_id FROM partner_operators po JOIN whatsapp_operators o ON o.id = po.operator_id
     WHERE o.user_id IS DISTINCT FROM po.member_id`;
  console.log(`executives: ${execs.length}; users rows to add: ${missing.length}; WhatsApp numbers to link: ${numbers.length}`);
  if (!apply) {
    console.log("dry run: nothing written. Re-run with --apply to write.");
  } else {
    await sql.begin(async (tx) => {
      for (const e of execs) {
        await tx`
          INSERT INTO users (id, email, name, role, is_active)
          VALUES (${e.id}, ${`exec-${e.id}@no-login.trontek.invalid`}, ${e.full_name}, 'trontek_executive', ${e.is_active})
          ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, is_active = EXCLUDED.is_active, updated_at = now()
          WHERE users.role = 'trontek_executive'`;
      }
      await tx`
        UPDATE whatsapp_operators o SET user_id = po.member_id, updated_at = now()
          FROM partner_operators po WHERE po.operator_id = o.id AND o.user_id IS DISTINCT FROM po.member_id`;
    });
    const [after] = await sql`
      SELECT count(*)::int AS n FROM partner_members m JOIN users u ON u.id = m.id AND u.role = 'trontek_executive'
       WHERE m.kind = 'executive'`;
    console.log(`done: ${after.n} of ${execs.length} executives have their users row.`);
  }
} finally {
  await sql.end();
}
