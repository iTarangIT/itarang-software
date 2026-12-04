// Read-only: is PJP (E-401) in place on one database, and what does it hold?
//
//   node --import tsx --env-file=.env.local      scripts/verify-pjp.ts            # sandbox (db-1)
//   node --import tsx --env-file=.env.production scripts/verify-pjp.ts            # live (db-2)
//   node --import tsx --env-file=.env.local      scripts/verify-pjp.ts <asm-user-id> [dealer name]
//
// Probes the tables and indexes the migration creates, the lock as the DB's
// own clock sees it, the audit trail per action, and — given an ASM's user id
// — the four groups a PJP dealer search returns for them (accounts, own
// leads, unowned territory leads, leads owned by someone else) through the
// real query builder, and the visit→stop match hook (bindVisit) against their
// first planned stop of today. Only SELECTs — the hook runs inside a
// transaction that is always rolled back (4 Dec: it had failed on real rows
// with a Drizzle array parameter and sank every done-visit save on sandbox).

import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { hasPjp, findDealers, suggestions, pushCandidates, bindVisit } from "@/lib/pjp/pjpStore";
import { istToday, lockedDay, weekOf, LOCK_MESSAGE } from "@/lib/pjp/pjpRules";
import { listPjpHistory, trackingFiltersFromParams, trackingPeople } from "@/lib/pjp/pjpTracking";
import { teamScopeFor } from "@/lib/team/teamLeads";

type Row = Record<string, unknown>;
const rows = async (q: ReturnType<typeof sql>): Promise<Row[]> => (await db.execute(q)) as unknown as Row[];
const one = async (q: ReturnType<typeof sql>): Promise<Row> => (await rows(q))[0] ?? {};

async function line(label: string, read: () => Promise<string>) {
    try {
        console.log(`${label.padEnd(26)} ${await read()}`);
    } catch (e) {
        console.log(`${label.padEnd(26)} could not read: ${(e as Error).message.split("\n")[0]}`);
    }
}

async function main() {
    const [asmId, ...nameParts] = process.argv.slice(2);
    const query = nameParts.join(" ");
    console.log(`DB host: ${new URL(process.env.DATABASE_URL ?? "postgres://unset").host.split(".")[0]}  (${new Date().toISOString()})\n`);

    await line("E-401 tables", async () => {
        const r = await one(sql`SELECT to_regclass('public.pjp_plans') IS NOT NULL AS plans, to_regclass('public.pjp_plan_stops') IS NOT NULL AS stops`);
        return r.plans && r.stops ? "pjp_plans + pjp_plan_stops present" : `MISSING: ${[!r.plans && "pjp_plans", !r.stops && "pjp_plan_stops"].filter(Boolean).join(", ")} → apply drizzle/E-401_pjp_plans.sql`;
    });
    await line("E-401 indexes", async () => {
        const r = await rows(sql`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename IN ('pjp_plans', 'pjp_plan_stops') ORDER BY 1`);
        const names = r.map((x) => String(x.indexname));
        const want = ["pjp_plans_owner_week_open_uniq", "pjp_plan_stops_plan_day_idx", "pjp_plan_stops_day_status_idx", "pjp_plan_stops_visit_uniq"];
        const missing = want.filter((w) => !names.includes(w));
        return missing.length ? `MISSING ${missing.join(", ")} (have: ${names.join(", ")})` : `${names.length} indexes incl. the partial unique owner+week`;
    });
    await line("hasPjp() probe", async () => ((await hasPjp()) ? "true — the page and the Assistant tools are on" : "false — the page says not set up; tools answer 'PJP abhi on nahi hai'"));

    await line("Lock vs DB clock", async () => {
        const r = await one(sql`SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS ist_today, now()::text AS db_now`);
        const app = istToday();
        const dbDay = String(r.ist_today);
        const yesterday = new Date(Date.parse(`${dbDay}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
        const tomorrow = new Date(Date.parse(`${dbDay}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
        return `DB IST day ${dbDay} ${app === dbDay ? "= app" : `≠ app ${app} (CLOCK SKEW)`} · ${yesterday}→${lockedDay(yesterday, dbDay)} · ${dbDay}→${lockedDay(dbDay, dbDay)} · ${tomorrow}→${lockedDay(tomorrow, dbDay)} · week ${weekOf(dbDay).start}..${weekOf(dbDay).end}`;
    });
    console.log(`${"Lock line".padEnd(26)} "${LOCK_MESSAGE}"`);

    await line("Plans", async () => {
        const r = await rows(sql`SELECT status, count(*)::int AS n, min(period_start)::text AS first, max(period_start)::text AS last FROM pjp_plans GROUP BY status ORDER BY status`);
        return r.length ? r.map((x) => `${x.status} ${x.n} (${x.first}..${x.last})`).join(" · ") : "none yet";
    });
    await line("Stops by status", async () => {
        const r = await rows(sql`SELECT plan_status, count(*)::int AS n FROM pjp_plan_stops GROUP BY plan_status ORDER BY 2 DESC`);
        return r.length ? r.map((x) => `${x.plan_status} ${x.n}`).join(" · ") : "none yet";
    });
    await line("Stops by source", async () => {
        const r = await rows(sql`SELECT source, count(*)::int AS n FROM pjp_plan_stops GROUP BY source ORDER BY 2 DESC`);
        return r.length ? r.map((x) => `${x.source} ${x.n}`).join(" · ") : "none yet";
    });
    await line("Audit trail", async () => {
        const r = await rows(sql`
            SELECT action, count(*)::int AS n, count(*) FILTER (WHERE performed_by IS NULL)::int AS system
              FROM audit_logs WHERE entity_type IN ('pjp_plan', 'pjp_stop') GROUP BY action ORDER BY action`);
        return r.length ? r.map((x) => `${x.action} ${x.n}${Number(x.system) ? ` (${x.system} auto)` : ""}`).join(" · ") : "no PJP audit rows yet";
    });
    await line("Tracking (all ASMs)", async () => {
        // The /leads/team/pjp page's query as a Sales Head sees it: default range, then by changed-day.
        const scope = await teamScopeFor({ id: "verify", role: "sales_head" });
        const people = await trackingPeople(scope);
        const a = await listPjpHistory(scope, trackingFiltersFromParams(new URLSearchParams("")));
        const b = await listPjpHistory(scope, trackingFiltersFromParams(new URLSearchParams("dateBy=changed")));
        return `${people.length} ASM(s) with a plan · ${a.rows.length} rows by planned day (default range) · ${b.rows.length} by changed-day (30 d)${a.truncated || b.truncated ? " · truncated" : ""}`;
    });
    await line("Visits bound to stops", async () => {
        const r = await one(sql`SELECT count(*)::int AS bound, count(*) FILTER (WHERE plan_status = 'off_plan')::int AS off_plan FROM pjp_plan_stops WHERE visit_id IS NOT NULL`);
        return `${r.bound} stops carry a visit_id · ${r.off_plan} off-plan`;
    });
    await line("Push candidates", async () => {
        const c = await pushCandidates();
        return `${c.length} active ASM(s) with a linked Assistant number${c.length ? `: ${c.map((x) => x.name).slice(0, 8).join(", ")}${c.length > 8 ? "…" : ""}` : " — pushes have no one to reach"}`;
    });
    await line("Job ledger", async () => {
        const r = await rows(sql`SELECT kind, max(digest_date)::text AS last FROM digest_runs WHERE kind LIKE 'pjp_%' GROUP BY kind ORDER BY kind`);
        return r.length ? r.map((x) => `${x.kind} last ${x.last}`).join(" · ") : "no pjp_* runs yet (ticker off or not yet due)";
    });

    if (asmId) {
        console.log(`\nASM ${asmId}`);
        await line("Territory rows", async () => {
            const r = await one(sql`SELECT count(*)::int AS n FROM asm_territories WHERE asm_id = ${asmId}`);
            return Number(r.n) ? `${r.n} (unowned group can be non-empty)` : "0 — the unowned group will be empty for this ASM";
        });
        await line(`findDealers("${query || "a"}")`, async () => {
            const r = await findDealers({ id: asmId, role: "asm" }, query || "a", 5);
            const fmt = (xs: { name: string; city: string | null }[]) => (xs.length ? xs.map((x) => `${x.name}${x.city ? ` (${x.city})` : ""}`).join(", ") : "—");
            return `accounts: ${fmt(r.accounts)} | own leads: ${fmt(r.leads)} | unowned (claimable): ${fmt(r.unowned)} | owned by others (request): ${fmt(r.others)}`;
        });
        await line("bindVisit (rolled back)", async () => {
            const stop = await one(sql`
                SELECT s.id::text AS id, s.dealer_lead_id, s.account_id, s.dealer_name, s.planned_date::text AS day
                  FROM pjp_plan_stops s JOIN pjp_plans p ON p.id = s.plan_id
                 WHERE p.owner_user_id = ${asmId} AND s.planned_date = (now() AT TIME ZONE 'Asia/Kolkata')::date AND s.plan_status = 'planned'
                 ORDER BY s.sequence LIMIT 1`);
            if (!stop.id) return "no planned stop today for this ASM — nothing to match against";
            class Rollback extends Error {}
            const out: string[] = [];
            for (const prefer of [null, String(stop.id)]) {
                try {
                    await db.transaction(async (tx) => {
                        const r = await bindVisit(tx, {
                            userId: asmId,
                            visitId: "00000000-0000-4000-8000-000000000001",
                            captureId: "00000000-0000-4000-8000-000000000002",
                            leadId: (stop.dealer_lead_id as string | null) ?? null,
                            accountId: (stop.account_id as string | null) ?? null,
                            dayIst: String(stop.day),
                            preferStopId: prefer,
                        });
                        out.push(`${prefer ? "by stop id" : "by dealer"} → ${r}`);
                        throw new Rollback();
                    });
                } catch (e) {
                    if (!(e instanceof Rollback)) out.push(`${prefer ? "by stop id" : "by dealer"} → FAILED: ${(e as Error).message.split("\n")[0].slice(0, 80)}`);
                }
            }
            return `${stop.dealer_name}: ${out.join(" · ")}`;
        });
        await line("Suggestions", async () => {
            const s = await suggestions({ id: asmId, role: "asm" }, weekOf(istToday()).start);
            const by = s.reduce<Record<string, number>>((m, x) => ((m[x.kind] = (m[x.kind] ?? 0) + 1), m), {});
            return s.length ? Object.entries(by).map(([k, n]) => `${k} ${n}`).join(" · ") : "none for this week";
        });
    } else {
        console.log("\n(pass an ASM user id to check the dealer search groups and suggestions for them)");
    }
}

main()
    .catch((e) => {
        console.error(e);
        process.exitCode = 1;
    })
    .finally(() => setTimeout(() => process.exit(), 200));
