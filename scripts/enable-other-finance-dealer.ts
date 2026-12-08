// Switch Other/Self Finance on (or off) for one dealer — the same write the
// Admin › Other/Self Finance › Dealers screen does. Writes to the DB in .env.local.
//   node --import tsx --env-file=.env.local scripts/enable-other-finance-dealer.ts <accounts.id> [--off]
export {};
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";
import { getDealerConfig, setDealerConfig, effectivePrices } from "@/lib/other-finance/settings";

async function main() {
    const [code, flag] = process.argv.slice(2);
    if (!code) throw new Error("Give the dealer's accounts.id (= users.dealer_id).");
    const enabled = flag !== "--off";
    console.log("host:", new URL(process.env.DATABASE_URL ?? "postgres://x").host.split(".")[0]);
    const acc = (await db.execute(sql`select business_entity_name from accounts where id = ${code}`)) as unknown as Array<{ business_entity_name: string }>;
    if (acc.length !== 1) throw new Error(`account ${code} not found`);
    const before = await getDealerConfig(code);
    console.log(`${acc[0].business_entity_name}: enabled ${before.enabled} → ${enabled}`);
    const after = await setDealerConfig(code, { enabled }, null);
    const prices = await effectivePrices(code, after);
    console.log("now:", JSON.stringify({ enabled: after.enabled, auto_credit_report: after.auto_credit_report, auto_approve: after.auto_approve, prices }));
    process.exit(0);
}
main().catch((e) => { console.error("ERR", e?.cause?.message ?? e.message); process.exit(1); });
