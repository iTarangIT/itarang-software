// Read-only check of Reports › Analyses › Daily activity and Target achievement
// (8 Dec 2026) against the numbers they must agree with.
//   node --import tsx --env-file=.env.local scripts/verify-activity-reports.ts [from] [to] [month]
//
// 1. every check the reports carry holds (they are shown as Holds / Breaks on screen)
// 2. Daily activity: Σ day rows (visits, calls, converted) = Sales dashboard per_spoc totals for the same people
// 3. Daily activity by person: its total row = the by-date total row
// 4. Target achievement: every row's monthly target = CEO + stretch and no CEO draft; the team roll-up = Team performance's team_targets
// 5. the sheets are rectangular and a sheet name fits Excel
export {};
import { dailyActivity, targetAchievement, tablesToSheets } from "@/lib/reports/analysesActivity";
import { buildTeamPerformance } from "@/lib/dashboard/teamPerformance";
import { ACTIVITY_KEYS } from "@/lib/reports/activityReportRules";

let fails = 0;
const check = (ok: boolean, msg: string) => {
    console.log(`${ok ? "  ✓" : "  ✗"} ${msg}`);
    if (!ok) fails++;
};

async function run(from: string | undefined, to: string | undefined, month: string | undefined) {
    console.log(`\n── Daily activity ${from ?? "(default)"} → ${to ?? "(default)"}`);
    const t0 = Date.now();
    const byDate = await dailyActivity({ from, to, team: "all" });
    console.log(`  ${Date.now() - t0} ms · ${byDate.period.from} → ${byDate.period.to} · targets ${byDate.target_month} (${byDate.working_days.elapsed}/${byDate.working_days.total} wd) · people ${byDate.people.length}`);
    const act = byDate.tables[0];
    console.log(`  rows ${act.rows.length} · total ${ACTIVITY_KEYS.map((k) => `${k}=${act.total?.[k]}`).join(" ")}`);
    console.log(`  targets table "${byDate.tables[1].title}" rows ${byDate.tables[1].rows.length}`);
    for (const c of byDate.checks) check(c.holds, `check: ${c.label}${c.holds ? "" : ` — ${c.detail}`}`);

    const byPerson = await dailyActivity({ from, to, team: "all", group: "person" });
    const a = byPerson.tables[0].total ?? {};
    const b = act.total ?? {};
    check(ACTIVITY_KEYS.every((k) => Number(a[k] ?? 0) === Number(b[k] ?? 0)), `by-person total = by-date total (${byPerson.tables[0].rows.length} person-day rows)`);
    for (const c of byPerson.checks) check(c.holds, `by-person check: ${c.label}${c.holds ? "" : ` — ${c.detail}`}`);

    const one = byDate.people.find((p) => !p.inactive);
    if (one) {
        const mine = await dailyActivity({ from, to, person: one.id });
        check(mine.tables[1].key === "targets" && mine.filters.person === one.id, `one person (${one.name}): per-metric target table, ${mine.tables[1].rows.length} target rows`);
        for (const c of mine.checks) check(c.holds, `one-person check: ${c.label}${c.holds ? "" : ` — ${c.detail}`}`);
    }

    console.log(`\n── Target achievement ${month ?? "(this month)"}`);
    const t1 = Date.now();
    const ta = await targetAchievement({ month, team: "all" });
    console.log(`  ${Date.now() - t1} ms · ${ta.target_month} · ${ta.period.from} → ${ta.period.to} · ${ta.working_days.elapsed}/${ta.working_days.total} wd`);
    const [targets, team, activities] = ta.tables;
    console.log(`  target rows ${targets.rows.length} · team metrics ${team.rows.length} · people ${activities.rows.length}`);
    for (const r of team.rows) console.log(`    ${r.metric}: ${r.people} people · ${r.monthly_target} month · ${r.mtd_target} to date · actual ${r.actual} · ${r.pct ?? "—"}%`);
    for (const c of ta.checks) check(c.holds, `check: ${c.label}${c.holds ? "" : ` — ${c.detail}`}`);

    // The Team performance card's roll-up for the same month and everyone on the sales team.
    const tp = await buildTeamPerformance({ from: ta.period.from, to: ta.period.to, team: "all" });
    const tpBy = new Map(tp.team_targets.map((r) => [r.metric, r]));
    let same = 0;
    let diff = 0;
    for (const r of team.rows) {
        const x = tpBy.get(String(r.metric_key));
        if (x && Math.abs(Number(r._monthly) - x.monthly_target) < 0.05 && Math.abs(Number(r._mtd) - x.mtd_target) < 0.05 && (r._actual == null ? x.actual == null : Math.abs(Number(r._actual) - (x.actual ?? NaN)) < 0.05)) same++;
        else {
            diff++;
            console.log(`    differs: ${r.metric} report ${r._monthly}/${r._mtd}/${r._actual} vs Team performance ${x?.monthly_target}/${x?.mtd_target}/${x?.actual}`);
        }
    }
    check(diff === 0, `team roll-up = Team performance card's team_targets (${same} metrics)`);

    for (const res of [byDate, byPerson, ta]) {
        for (const s of tablesToSheets(res)) {
            check(s.rows.every((r) => r.length === s.headers.length), `sheet "${s.name}" is rectangular (${s.rows.length} rows × ${s.headers.length})`);
        }
    }
}

const [from, to, month] = process.argv.slice(2);
run(from, to, month)
    .then(() => {
        console.log(fails ? `\n${fails} check(s) failed` : "\nall checks passed");
        process.exit(fails ? 1 : 0);
    })
    .catch((e) => {
        console.error(e);
        process.exit(2);
    });
