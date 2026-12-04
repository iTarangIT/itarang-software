// E-401 — the PJP scheduled jobs (ASM side). Each runs once per IST day from
// its time (runOncePerIstDay claims the day in digest_runs), returns counts,
// and never throws for one ASM's failure.
//
//   Mon 09:00  runPjpWeekPrompt   "let's plan the week" to ASMs with no plan yet
//   07:00      runPjpTodayList    today's stops with Check-in buttons
//   19:00      runPjpTomorrow     end-of-day reasons for today's still-planned
//                                 stops, then tomorrow's plan to confirm
//   00:10      runPjpNightly      yesterday: bind stray visits, planned → not
//                                 visited; Saturday night closes the week
//
// Pushes go through pjpPush (24-h window → interactive, else template, else
// skipped). Days Off, no stops, Sunday: skipped per ASM.

import { log } from "@/lib/log";
import { toStopSummary } from "@/lib/assistant/tools/pjp/common";
import { eodCard, todayCard, tomorrowCard, weekPromptCard } from "@/lib/wa-assistant/renderPjp";
import { addDays, istToday, weekLabel, weekOf } from "./pjpRules";
import { closeWeek, hasPjp, ownersWithPlan, plannedFor, pushCandidates, suggestions, sweepNotVisited, type PushCandidate } from "./pjpStore";
import { defaultPushDeps, pushTo, tally, type PushDeps, type PushOutcome } from "./pjpPush";

type Counts = Record<string, unknown>;

const dow = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday

async function setup(now: Date): Promise<{ today: string; deps: PushDeps; candidates: PushCandidate[] } | Counts> {
    if (!(await hasPjp())) return { skipped: "not_configured" };
    const deps = await defaultPushDeps();
    if (!deps) return { skipped: "whatsapp_not_configured" };
    return { today: istToday(now), deps, candidates: await pushCandidates() };
}

const isReady = (s: Awaited<ReturnType<typeof setup>>): s is { today: string; deps: PushDeps; candidates: PushCandidate[] } => "deps" in s;

/** Monday 09:00 — only ASMs without a plan for this week. */
export async function runPjpWeekPrompt(now: Date = new Date()): Promise<Counts> {
    const s = await setup(now);
    if (!isReady(s)) return s;
    if (dow(s.today) !== 1) return { skipped: "not_monday", istDate: s.today };
    const weekStart = weekOf(s.today).start;
    const planned = await ownersWithPlan(weekStart);
    const outcomes: PushOutcome[] = [];
    let skippedHasPlan = 0;
    for (const c of s.candidates) {
        if (planned.has(c.user_id)) {
            skippedHasPlan++;
            continue;
        }
        try {
            const sug = await suggestions({ id: c.user_id, role: "asm" }, weekStart);
            const card = weekPromptCard(c.name.split(" ")[0] || c.name, weekLabel(weekStart), {
                pending: sug.filter((x) => x.kind === "pending").length,
                due: sug.filter((x) => x.kind === "due").length,
            });
            outcomes.push(await pushTo(c, "week_prompt", card, s.deps));
        } catch (err) {
            outcomes.push("failed");
            log.error("[pjp] week prompt failed", { userId: c.user_id, error: err instanceof Error ? err.message : String(err) });
        }
    }
    return { istDate: s.today, candidates: s.candidates.length, skipped_has_plan: skippedHasPlan, ...tally(outcomes) };
}

/** 07:00 — today's list to every ASM with stops today (not on an Off day). */
export async function runPjpTodayList(now: Date = new Date()): Promise<Counts> {
    const s = await setup(now);
    if (!isReady(s)) return s;
    if (dow(s.today) === 0) return { skipped: "sunday", istDate: s.today };
    const byOwner = await plannedFor(s.today);
    const outcomes: PushOutcome[] = [];
    let noStops = 0;
    for (const c of s.candidates) {
        const day = byOwner.get(c.user_id);
        if (!day || day.off || day.stops.length === 0) {
            noStops++;
            continue;
        }
        try {
            outcomes.push(await pushTo(c, "today", todayCard(s.today, day.stops.map(toStopSummary)), s.deps));
        } catch (err) {
            outcomes.push("failed");
            log.error("[pjp] today list failed", { userId: c.user_id, error: err instanceof Error ? err.message : String(err) });
        }
    }
    return { istDate: s.today, candidates: s.candidates.length, no_stops: noStops, ...tally(outcomes) };
}

/** 19:00 — EOD reasons for today's still-planned stops, then tomorrow's plan to confirm. */
export async function runPjpTomorrow(now: Date = new Date()): Promise<Counts> {
    const s = await setup(now);
    if (!isReady(s)) return s;
    const tomorrow = addDays(s.today, 1);
    const [todayMap, tomorrowMap, tomorrowPlans] = await Promise.all([
        plannedFor(s.today),
        dow(tomorrow) === 0 ? Promise.resolve(new Map<string, never>()) : plannedFor(tomorrow),
        dow(tomorrow) === 0 ? Promise.resolve(new Set<string>()) : ownersWithPlan(weekOf(tomorrow).start),
    ]);
    const eod: PushOutcome[] = [];
    const tom: PushOutcome[] = [];
    let eodStops = 0;
    for (const c of s.candidates) {
        try {
            const today = todayMap.get(c.user_id);
            const stillPlanned = today && !today.off ? today.stops.filter((x) => x.plan_status === "planned") : [];
            // At most 3 EOD cards; the rest are reachable from the stop list ("PJP").
            for (const stop of stillPlanned.slice(0, 3)) {
                eodStops++;
                eod.push(await pushTo(c, "eod", eodCard(toStopSummary(stop)), s.deps));
            }
            if (dow(tomorrow) === 0 || !tomorrowPlans.has(c.user_id)) continue;
            const t = tomorrowMap.get(c.user_id);
            if (t?.off) continue;
            tom.push(await pushTo(c, "tomorrow", tomorrowCard(tomorrow, (t?.stops ?? []).filter((x) => x.plan_status === "planned").map(toStopSummary)), s.deps));
        } catch (err) {
            tom.push("failed");
            log.error("[pjp] tomorrow push failed", { userId: c.user_id, error: err instanceof Error ? err.message : String(err) });
        }
    }
    return { istDate: s.today, candidates: s.candidates.length, eod_stops: eodStops, eod: tally(eod), tomorrow: tally(tom) };
}

/** 00:10 — the day that just ended: stray visits bound, planned → not visited; Saturday closes the week. */
export async function runPjpNightly(now: Date = new Date()): Promise<Counts> {
    if (!(await hasPjp())) return { skipped: "not_configured" };
    const today = istToday(now);
    const prev = addDays(today, -1);
    const swept = dow(prev) === 0 ? { bound: 0, off_plan: 0, swept: 0 } : await sweepNotVisited(prev);
    // Saturday night closes the week; Sunday night retries it (closeWeek only touches active plans).
    const closed = dow(prev) === 6 ? await closeWeek(weekOf(prev).start) : dow(prev) === 0 ? await closeWeek(weekOf(addDays(prev, -1)).start) : 0;
    return { istDate: today, swept_day: prev, ...swept, weeks_closed: closed };
}
