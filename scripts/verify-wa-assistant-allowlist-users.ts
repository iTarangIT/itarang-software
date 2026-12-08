// Read-only: resolve WhatsApp Assistant allow-list ids to users, and find the
// users to add (by name). Only SELECTs.
//   node --import tsx --env-file=.env.local      scripts/verify-wa-assistant-allowlist-users.ts   # db-1
//   node --import tsx --env-file=.env.production scripts/verify-wa-assistant-allowlist-users.ts   # db-2
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";

const CURRENT = [
    "d43e41ac-80c2-48f7-941c-ad77e9ec760d",
    "146cedf3-edb2-4085-b6d5-b83e4505a85b",
    "b0fa37b3-e420-4bc6-b711-1f6b69459eb2",
    "7ebcd14a-ae78-48ff-a304-3c9a76bdfc93",
    "cf63b438-b979-4ebb-b2f5-a796b4a6a2d7",
];
const WANTED = ["nidhi", "rupali", "chirag"];

async function main() {
    console.log(`DB host: ${new URL(process.env.DATABASE_URL ?? "postgres://unset").host.split(".")[0]}\n`);
    const cur = await db.execute<{ id: string; name: string; email: string; role: string; is_active: boolean }>(sql`
        select id::text, name, email, role, is_active from users where id::text in (${sql.join(CURRENT.map((i) => sql`${i}`), sql`, `)})`);
    console.log("Currently on the allow-list:");
    for (const r of cur) console.log(`  ${r.id}  ${r.name}  ${r.email}  ${r.role}  active=${r.is_active}`);
    console.log("\nCandidates to add:");
    for (const w of WANTED) {
        const rows = await db.execute<{ id: string; name: string; email: string; role: string; is_active: boolean; wa: string | null }>(sql`
            select u.id::text, u.name, u.email, u.role, u.is_active,
                   (select b.status from assistant_wa_bindings b where b.user_id = u.id order by b.updated_at desc limit 1) as wa
            from users u where u.name ilike ${"%" + w + "%"} or u.email ilike ${"%" + w + "%"}`);
        if (rows.length === 0) console.log(`  ${w}: NOT FOUND`);
        for (const r of rows) console.log(`  ${w}: ${r.id}  ${r.name}  ${r.email}  ${r.role}  active=${r.is_active}  wa_link=${r.wa ?? "none"}`);
    }
    process.exit(0);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
