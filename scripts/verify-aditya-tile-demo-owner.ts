// Read-only: who owns "Aditya Tile DEMO" — as a dealer account and as a lead. Only SELECTs.
//   node --import tsx --env-file=.env.local scripts/verify-aditya-tile-demo-owner.ts
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";

async function main() {
    console.log(`DB host: ${new URL(process.env.DATABASE_URL ?? "postgres://unset").host.split(".")[0]}\n`);
    const acc = await db.execute<Record<string, unknown>>(sql`
        select a.id, a.business_entity_name, a.city, a.state, a.status, a.onboarding_status, a.came_through,
               a.account_owner_id::text as account_owner_id, ou.name as owner_name, ou.role as owner_role, a.account_owner_since,
               a.onboarded_by_user_id::text as onboarded_by, ob.name as onboarded_by_name, ob.role as onboarded_by_role,
               a.originating_dealer_lead_id as source_lead_id, a.created_by::text as created_by, cb.name as created_by_name, a.created_at
          from accounts a
          left join users ou on ou.id::text = a.account_owner_id::text
          left join users ob on ob.id::text = a.onboarded_by_user_id::text
          left join users cb on cb.id::text = a.created_by::text
         where a.business_entity_name ilike '%aditya tile%' or a.id::text ilike '%cbed5a%'`);
    console.log("ACCOUNTS:");
    for (const r of acc) console.log(" ", JSON.stringify(r));
    const dealerLogins = await db.execute<Record<string, unknown>>(sql`
        select u.id::text as user_id, u.name, u.email, u.role, u.dealer_id::text as dealer_id, u.is_active
          from users u where u.name ilike '%aditya tile%' or u.dealer_id::text in (select id::text from accounts where business_entity_name ilike '%aditya tile%')`);
    console.log("\nDEALER LOGINS:");
    for (const r of dealerLogins) console.log(" ", JSON.stringify(r));
    const leads = await db.execute<Record<string, unknown>>(sql`
        select dl.id, dl.shop_name, dl.dealer_name, dl.phone, dl.city, dl.lead_status, dl.is_active,
               dl.current_owner_id::text as owner_id, o.name as owner_name, o.role as owner_role,
               dl.assigned_to::text as assigned_to, dl.asm_id::text as asm_id, a.name as asm_name, dl.created_at
          from dealer_leads dl
          left join users o on o.id::text = dl.current_owner_id::text
          left join users a on a.id::text = dl.asm_id::text
         where dl.shop_name ilike '%aditya tile%' or dl.dealer_name ilike '%aditya tile%'
            or dl.id in (select originating_dealer_lead_id from accounts where business_entity_name ilike '%aditya tile%' and originating_dealer_lead_id is not null)`);
    console.log("\nLEADS:");
    for (const r of leads) console.log(" ", JSON.stringify(r));
    process.exit(0);
}
main().catch((e) => { console.error("ERR", e?.cause?.message ?? e.message); process.exit(1); });
