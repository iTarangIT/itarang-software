// Seed 3 demo batteries into the Aditya Tile DEMO dealer's stock so the
// new-lead form's Product Category list has something to show (8 Dec 2026).
// Idempotent: a serial that already exists is skipped. Writes to the DB in
// .env.local. Remove later with:
//   delete from inventory where serial_number like 'DEMO-ADITYA-%';
//   node --import tsx --env-file=.env.local scripts/seed-demo-batteries-aditya-tile.ts [--dry]
export {};
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";

const DEALER = "ACC-ITARANG-20261120-cbed5a"; // accounts.id = users.dealer_id of tilebablu180@gmail.com
const SERIALS = ["DEMO-ADITYA-0001", "DEMO-ADITYA-0002", "DEMO-ADITYA-0003"];

async function main() {
    const dry = process.argv.includes("--dry");
    console.log("host:", new URL(process.env.DATABASE_URL ?? "postgres://x").host.split(".")[0], dry ? "(dry run)" : "");
    const acc = (await db.execute(sql`select id, business_entity_name from accounts where id = ${DEALER}`)) as unknown as Array<{ id: string; business_entity_name: string }>;
    if (acc.length !== 1) throw new Error(`account ${DEALER} not found`);
    console.log("dealer:", acc[0].business_entity_name);
    // created_by is NOT NULL: attribute the demo rows to the demo dealer's own login.
    const me = (await db.execute(sql`select id::text as id, name from users where dealer_id = ${DEALER} and role = 'dealer' limit 1`)) as unknown as Array<{ id: string; name: string }>;
    if (me.length !== 1) throw new Error("no dealer login for created_by");
    console.log("created_by:", me[0].name, me[0].id);

    const today = new Date();
    const ymd = today.toISOString().slice(0, 10);
    const expiry = new Date(today); expiry.setMonth(expiry.getMonth() + 36);
    const existing = new Set(((await db.execute(sql`select serial_number from inventory where serial_number = any(${sql.raw(`array['${SERIALS.join("','")}']`)})`)) as unknown as Array<{ serial_number: string }>).map((r) => r.serial_number));

    for (const serial of SERIALS) {
        if (existing.has(serial)) { console.log("skip (exists):", serial); continue; }
        const id = `INV-${ymd.replace(/-/g, "")}-${randomBytes(4).toString("hex")}`;
        console.log(dry ? "would insert:" : "insert:", id, serial);
        if (dry) continue;
        await db.execute(sql`
            insert into inventory (id, oem_name, hsn_code, asset_category, asset_type, model_type, serial_number, is_serialized,
                warranty_months, status, batch_number, pdi_status, dealer_id, allocated_to_dealer_at, created_by,
                inventory_amount, gst_percent, gst_amount, final_amount, price_inclusive_gst, oem_invoice_number, oem_invoice_date,
                warehouse_location, material_code, inventory_type, sub_category, iot_enabled, voltage_v, capacity_ah,
                star_rating, physical_condition, oem_warranty_date, oem_warranty_months, oem_warranty_expiry, oem_warranty_clauses)
            values (${id}, 'Trontek', '85076000', '3W', 'battery', 'TKLiEV-51105-IOT', ${serial}, true,
                36, 'available', 'DEMO', 'pending', ${DEALER}, now(), ${me[0].id},
                41000.00, 18.00, 7380.00, 48380.00, 48380.00, 'DEMO', now(),
                'Nashik', 'Trontek-L3 (51.2&105) - IOT', 'battery', 'E-Rickshaw', false, 51.00, 105.00,
                5, 'new', ${ymd}, 36, ${expiry.toISOString().slice(0, 10)}, 'DEMO stock - not a real battery')`);
    }

    // What the new-lead form's category endpoint will now count for this dealer.
    const check = await db.execute(sql`select asset_category, count(*)::int as available from inventory
        where dealer_id = ${DEALER} and status = 'available' and lower(asset_type) = 'battery' and inventory_type is distinct from 'paraphernalia_lot' group by 1`);
    console.log("available batteries by category:", JSON.stringify(check));
    process.exit(0);
}
main().catch((e) => { console.error("ERR", e?.cause?.message ?? e.message); process.exit(1); });
