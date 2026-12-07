// Read-only: E-403 on one database — is the review loop on, and what the
// enriched week (new / repeat, previous visit, activity, outcome, targets)
// looks like for every ASM who has a plan this week. Imports the real
// builders (pjpReview.weekView / teamWeek) rather than restating them.
//
//   node --import tsx --env-file=.env.local scripts/verify-pjp-review.ts [YYYY-MM-DD]
//
// Only SELECTs. A missing table / column shows as a line, never a crash.

import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { hasPjp } from "@/lib/pjp/pjpStore";
import { hasPjpReview, weekView, teamWeek } from "@/lib/pjp/pjpReview";
import { istToday, weekOf, REVIEW_LABEL } from "@/lib/pjp/pjpRules";

type Row = Record<string, unknown>;
const rows = async (q: ReturnType<typeof sql>): Promise<Row[]> => (await db.execute(q)) as unknown as Row[];

async function main() {
    const host = (await rows(sql`SELECT inet_server_addr()::text AS a, current_database() AS d`))[0];
    console.log(`db: ${String(host?.d)} @ ${String(host?.a)}`);
    const anchor = process.argv[2] && /^\d{4}-\d{2}-\d{2}$/.test(process.argv[2]) ? process.argv[2] : istToday();
    const week = weekOf(anchor).start;
    console.log(`week: ${week} (today ${istToday()})`);

    const pjp = await hasPjp();
    console.log(`E-401 pjp tables:        ${pjp ? "yes" : "NO — nothing else to check"}`);
    if (!pjp) return;
    const review = await hasPjpReview();
    console.log(`E-403 review columns:    ${review ? "yes" : "NO — apply drizzle/E-403_pjp_review_visit_report.sql"}`);

    if (review) {
        const dist = await rows(sql`SELECT review_status, count(*)::int AS n FROM pjp_plans GROUP BY 1 ORDER BY 1`);
        console.log(`review_status rows:      ${dist.map((r) => `${String(r.review_status)}=${String(r.n)}`).join(", ") || "(no plans)"}`);
        const vr = await rows(sql`SELECT count(*)::int AS n FROM pjp_plan_stops WHERE visit_report IS NOT NULL`);
        console.log(`stops with visit_report: ${String(vr[0]?.n ?? 0)}`);
    }

    const owners = await rows(sql`
        SELECT p.owner_user_id AS id, COALESCE(NULLIF(u.name, ''), u.email) AS name
          FROM pjp_plans p LEFT JOIN users u ON u.id::text = p.owner_user_id::text
         WHERE p.period_start = ${week}::date ORDER BY 2 NULLS LAST`);
    console.log(`plans this week:         ${owners.length}`);

    for (const o of owners) {
        const id = String(o.id);
        const w = await weekView(id, week);
        const stops = w.days.flatMap((d) => d.stops);
        const withPrev = stops.filter((s) => s.prev_visit).length;
        const withActs = stops.filter((s) => s.activities.length > 0).length;
        const outcomes = stops.filter((s) => s.outcome.done).length;
        const t = w.targets;
        console.log(
            `- ${String(o.name ?? id)}: ${REVIEW_LABEL[w.plan?.review_status ?? "not_submitted"]}; planned ${t.planned}/${t.target_week} (${t.target_per_day}/day, ${t.working_days} days; short ${t.short_days.length}, empty ${t.empty_days.length}); ` +
                `new ${w.new_repeat.new} (${w.new_repeat.new_done} done) / repeat ${w.new_repeat.repeat} (${w.new_repeat.repeat_done} done); ` +
                `${stops.length} stops: ${withPrev} with a previous visit, ${withActs} with same-day lead activity, ${outcomes} with an outcome`,
        );
        for (const d of w.days) {
            for (const s of d.stops) {
                const prev = s.prev_visit ? `last ${s.prev_visit.date}${s.prev_visit.remarks ? ` "${s.prev_visit.remarks.slice(0, 40)}"` : ""}` : "first visit";
                const out = s.outcome.done ? `${s.outcome.question}: ${s.outcome.done} (${s.outcome.from})` : "";
                console.log(`    ${d.date} [${d.flag}] ${s.dealer_name ?? "?"} · ${s.purpose} · ${s.plan_status} · ${s.visit_kind} · ${prev}${s.activities.length ? ` · ${s.activities.length} activities` : ""}${out ? ` · ${out}` : ""}${s.visit_report ? " · report ✓" : ""}`);
            }
        }
    }

    // The manager view for a CEO-like scope (all) — one line per ASM row.
    const ceo = (await rows(sql`SELECT id, role FROM users WHERE role = 'ceo' ORDER BY created_at LIMIT 1`))[0];
    if (ceo) {
        const team = await teamWeek({ id: String(ceo.id), role: "ceo" }, { all: true, ownerIds: [], people: [] }, week);
        console.log(`teamWeek (all scope):    ${team.length} ASM rows; ${team.filter((r) => r.plan).length} with a plan; ${team.filter((r) => r.can_review).length} reviewable`);
    }
}

main()
    .catch((e) => {
        console.error("verify failed:", e instanceof Error ? e.message : e);
        process.exitCode = 1;
    })
    .finally(() => process.exit());
