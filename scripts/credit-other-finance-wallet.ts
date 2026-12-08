// Manual credit to one dealer's Other/Self Finance wallet — the same ledger
// write the Admin › Other/Self Finance › Wallets "Add credit" button does
// (kind manual_credit, reason mandatory). Writes to the DB in the env file given.
//   node --import tsx --env-file=.env.local scripts/credit-other-finance-wallet.ts <accounts.id> <amount> --reason "Pilot credit, Dec 2026"
export {};
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";
import { postManualCredit, walletSummary } from "@/lib/other-finance/wallet";

function arg(name: string): string | undefined {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
    const [code, amountRaw] = process.argv.slice(2).filter((a) => !a.startsWith("--") && a !== arg("reason"));
    const amount = Number(amountRaw);
    const reason = arg("reason")?.trim();
    if (!code) throw new Error("Give the dealer's accounts.id (= users.dealer_id).");
    if (!Number.isFinite(amount) || amount <= 0) throw new Error("Give a positive rupee amount.");
    if (!reason) throw new Error("--reason is mandatory (it goes on the ledger).");
    console.log("host:", new URL(process.env.DATABASE_URL ?? "postgres://x").host.split(".")[0]);
    const acc = (await db.execute(sql`select business_entity_name from accounts where id = ${code}`)) as unknown as Array<{ business_entity_name: string }>;
    if (acc.length !== 1) throw new Error(`account ${code} not found`);
    const before = await walletSummary(code);
    const line = await postManualCredit({ dealerCode: code, amount, description: `Manual credit (CLI) · ${reason}`, reason, postedBy: null });
    const after = await walletSummary(code);
    console.log(`${acc[0].business_entity_name}: balance ₹${before.balance} → ₹${after.balance} (ledger ${line.id}, +₹${amount}, "${reason}")`);
    process.exit(0);
}
main().catch((e) => { console.error("ERR", e?.cause?.message ?? e.message); process.exit(1); });
