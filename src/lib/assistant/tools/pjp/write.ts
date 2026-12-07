// PJP write tools (ASM only). Each PROPOSES: checks the lock and the dealer,
// stores the resolved plan as a pending action with a preview, returns the
// preview. On Confirm its applier runs the matching pjpStore function inside
// the executor's transaction (ownership "none": there is no lead to lock — a
// claim locks its own lead row inside addStop). The store writes the audit
// trail with source "whatsapp"; a lock or conflict it raises becomes the
// rep's own sentence (ActionRejected "refused").
//
// The lock (src/lib/pjp/pjpRules.ts) is answered BEFORE a card exists: a
// locked day gets `declined` with the lock line, never a preview.

import { z } from "zod";
import { db } from "@/lib/db";
import type { Preview, ToolResult } from "../../types";
import { defineTool, NOT_FOUND, type ToolFactory } from "../spec";
import { createPending } from "../../actions";
import { ActionRejected, defineApplier } from "../../applierSpec";
import {
    addStop,
    dropStop,
    duplicateOn,
    getPlan,
    moveStop,
    recordOutcome,
    resolveDealer,
    saveWeekIn,
    setDayOff,
    setPurpose,
    type ResolvedDealer,
} from "@/lib/pjp/pjpStore";
import {
    ACHIEVED,
    ACHIEVED_LABEL,
    DROP_REASONS,
    DROP_REASON_LABEL,
    OFF_REASONS,
    OFF_REASON_LABEL,
    OUTCOME_QUESTION,
    PJP_PURPOSES,
    PJP_SOURCES,
    PURPOSE_QUESTIONS,
    PjpConflictError,
    PjpLockedError,
    isPlanDay,
    istToday,
    lockedDay,
    nextPlannableDay,
    opAllowed,
    shortDate,
    weekLabel,
    weekOf,
    type DropReason,
    type OffReason,
    type PjpPurpose,
} from "@/lib/pjp/pjpRules";
import { hasPjpReview, saveVisitReport } from "@/lib/pjp/pjpReview";
import { buildVisitReport, extractVisitReport } from "@/lib/pjp/visitReport";
import { assistantConfig } from "../../config";
import { lockOr, ownStopOr, pjpPreview, pjpUrl, pjpWriteGate, purposeLabel, statusLabel, stopBefore, waActor } from "./common";

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD").describe("YYYY-MM-DD (IST)");
const Purpose = z.enum(PJP_PURPOSES).describe("Why the visit: onboarding, battery_sale, finance_file, payment, finance_pitch, buyback, service, other (needs remark)");
const Remark = z.string().trim().max(500).optional();
const StopId = z.string().uuid().describe("A stop_id from get_pjp");

const dealerShape = {
    account_id: z.string().trim().min(1).max(64).optional().describe("A dealer account id from find_dealer / my_dealers"),
    lead_id: z.string().trim().min(1).max(64).optional().describe("A lead id from find_dealer (the user's own lead, or an unowned lead in the territory)"),
    dealer_name: z.string().trim().min(1).max(200).optional().describe("The name the user said — only until find_dealer has given an id"),
    claim: z.boolean().optional().describe("true ONLY after the user agreed to claim an unowned lead ('haan claim karo')"),
};
type DealerIn = { account_id?: string; lead_id?: string; dealer_name?: string; claim?: boolean };

/** A lock / conflict the store raised, as the sentence the rep reads. Anything else is a real failure. */
function refused(e: unknown): never {
    if (e instanceof PjpLockedError || e instanceof PjpConflictError) throw new ActionRejected("refused", e.message);
    throw e;
}

type Resolved = { ok: true; dealer: ResolvedDealer; claim: boolean } | { ok: false; result: ToolResult };

/**
 * The dealer behind a tool input: must be one the ASM may plan (his account,
 * his lead, or an unowned territory lead he has AGREED to claim).
 */
async function resolveFor(userId: string, d: DealerIn): Promise<Resolved> {
    if (!d.account_id && !d.lead_id) {
        return {
            ok: false,
            result: { kind: "question", question: `"${d.dealer_name ?? "Dealer"}" kaunsa dealer hai? Pehle dealer dhundna hoga (naam ya number bhejo).` },
        };
    }
    const rd = await resolveDealer(db, userId, { account_id: d.account_id ?? null, dealer_lead_id: d.lead_id ?? null });
    if (!rd) return { ok: false, result: NOT_FOUND };
    if (rd.kind === "unowned_lead" && !d.claim) {
        return { ok: false, result: { kind: "question", question: `${rd.name} abhi kisi ke paas nahi hai. Aapke naam karke plan mein add karun?` } };
    }
    return { ok: true, dealer: rd, claim: rd.kind === "unowned_lead" };
}

const dealerLine = (d: ResolvedDealer) => `${d.name}${d.city ? `, ${d.city}` : ""}${d.kind === "unowned_lead" ? " (abhi kisi ke paas nahi – aapke naam ho jayegi)" : ""}`;
const CLAIM_WARNING = "Yeh lead abhi kisi ke paas nahi hai: Confirm karte hi aapke naam ho jayegi aur plan mein aa jayegi.";

// ── add_pjp_stop ────────────────────────────────────────────────────────────

export const AddPjpStopPlan = z.object({
    planned_date: IsoDate,
    account_id: z.string().nullable(),
    dealer_lead_id: z.string().nullable(),
    claim_lead_id: z.string().nullable(),
    dealer_name: z.string(),
    purpose: z.enum(PJP_PURPOSES),
    remark: z.string().nullable(),
    force: z.boolean().default(false),
});
export type AddPjpStopPlan = z.infer<typeof AddPjpStopPlan>;

export const addPjpStop: ToolFactory = () =>
    defineTool({
        name: "add_pjp_stop",
        kind: "write",
        description:
            "Propose ONE dealer stop on the PJP for a future day (today is locked — never today, never Sunday). " +
            "Needs the dealer's account_id or lead_id from find_dealer, the date and the purpose. " +
            "An unowned territory lead is claimed on Confirm — pass claim:true only after the user agreed. " +
            "If the tool says the dealer is already on that day, ask, then pass force:true. Nothing is saved until Confirm. " +
            "For a whole week said in one go, use save_pjp_week instead.",
        schema: z.object({
            date: IsoDate,
            ...dealerShape,
            purpose: Purpose,
            remark: Remark,
            force: z.boolean().optional().describe("true = add even though the dealer is already on that day (after asking)"),
        }),
        run: async (ctx, input): Promise<ToolResult> => {
            const off = await pjpWriteGate(ctx);
            if (off) return off;
            const locked = lockOr("add", input.date, ctx.now);
            if (locked) return locked;
            if (!isPlanDay(input.date)) return { kind: "declined", reason: "Sunday plan mein nahi aata – Mon se Sat ka din batao.", crm_url: pjpUrl() };
            if (input.purpose === "other" && !input.remark) return { kind: "question", question: "Purpose 'Other' ke saath ek line remark chahiye – kya kaam hai?" };
            const r = await resolveFor(ctx.user.id, input);
            if (!r.ok) return r.result;
            const d = r.dealer;

            const plan = await getPlan(ctx.user.id, weekOf(input.date).start);
            if (plan?.days_off.some((o) => o.date === input.date)) {
                return { kind: "declined", reason: `${shortDate(input.date)} Off hai. Pehle us din ko working day karo, phir stop add hoga.`, crm_url: pjpUrl() };
            }
            if (plan && !input.force) {
                const dup = await duplicateOn(db, plan.id, input.date, { account_id: d.account_id, dealer_lead_id: d.dealer_lead_id });
                if (dup) {
                    return {
                        kind: "question",
                        question: `${d.name} ${shortDate(input.date)} ko already plan mein hai (${purposeLabel(dup.purpose)}). Phir bhi dobara add karun?`,
                    };
                }
            }

            const stored: AddPjpStopPlan = {
                planned_date: input.date,
                account_id: d.account_id,
                dealer_lead_id: r.claim ? null : d.dealer_lead_id,
                claim_lead_id: r.claim ? d.dealer_lead_id : null,
                dealer_name: d.name,
                purpose: input.purpose,
                remark: input.remark?.trim() || null,
                force: !!input.force,
            };
            const lines: Preview["lines"] = [
                { label: "Day", value: shortDate(input.date) },
                { label: "Dealer", value: dealerLine(d) },
                { label: "Purpose", value: purposeLabel(input.purpose) },
            ];
            if (stored.remark) lines.push({ label: "Remark", value: stored.remark });
            const preview = pjpPreview(`Add stop — ${d.name}`, lines, r.claim ? CLAIM_WARNING : null);
            const { id } = await createPending({
                userId: ctx.user.id,
                tool: "add_pjp_stop",
                leadId: null,
                leadVersion: null,
                plan: stored,
                preview,
                before: {},
                sourceMessageId: ctx.messageId,
            });
            return { kind: "preview", action_id: id, preview };
        },
    });

export const addPjpStopApplier = defineApplier<AddPjpStopPlan>({
    schema: AddPjpStopPlan,
    ownership: "none",
    apply: async ({ tx, user }, p) => {
        if (user.role !== "asm") throw new Error("PJP plan does not match the user's role");
        try {
            const stop = await addStop(tx, { ownerId: user.id, ...p }, waActor({ user }));
            return { stop_id: stop.id, planned_date: stop.planned_date, claimed: !!p.claim_lead_id, crm_url: pjpUrl() };
        } catch (e) {
            return refused(e);
        }
    },
});

// ── save_pjp_week ───────────────────────────────────────────────────────────

const WeekStop = z.object({
    planned_date: IsoDate,
    account_id: z.string().nullable(),
    dealer_lead_id: z.string().nullable(),
    claim_lead_id: z.string().nullable(),
    dealer_name: z.string(),
    purpose: z.enum(PJP_PURPOSES),
    remark: z.string().nullable(),
});
export const SavePjpWeekPlan = z.object({
    week_start: IsoDate,
    stops: z.array(WeekStop).max(60),
    days_off: z.array(z.object({ date: IsoDate, reason: z.enum(OFF_REASONS) })).max(6),
});
export type SavePjpWeekPlan = z.infer<typeof SavePjpWeekPlan>;

export const savePjpWeek: ToolFactory = () =>
    defineTool({
        name: "save_pjp_week",
        kind: "write",
        description:
            "Propose the whole week's PJP in ONE card: every stop (date + dealer id + purpose) and the Off days. " +
            "Collect the full week first ('Mon – A, B; Tue – C; Sat off'), resolve every dealer with find_dealer, then call this ONCE. " +
            "Stops on today or past days are skipped with a note (today is locked). Adds to a week that already has a plan. " +
            "Unowned territory leads need claim:true (ask first). Nothing is saved until Confirm.",
        schema: z.object({
            week_start: IsoDate.optional().describe("The Monday; defaults to the week of the first stop"),
            stops: z
                .array(
                    z.object({
                        date: IsoDate,
                        ...dealerShape,
                        purpose: Purpose,
                        remark: Remark,
                    }),
                )
                .min(0)
                .max(40),
            days_off: z.array(z.object({ date: IsoDate, reason: z.enum(OFF_REASONS) })).max(6).optional(),
        }),
        run: async (ctx, input): Promise<ToolResult> => {
            const off = await pjpWriteGate(ctx);
            if (off) return off;
            const first = input.stops[0]?.date ?? input.days_off?.[0]?.date;
            if (!input.week_start && !first) return { kind: "question", question: "Plan mein kuch nahi hai – kaunse din kaunse dealer?" };
            const weekStart = weekOf(input.week_start ?? first!).start;
            const { end } = weekOf(weekStart);
            const today = istToday(ctx.now);

            const questions: string[] = [];
            const skipped: string[] = [];
            const stops: SavePjpWeekPlan["stops"] = [];
            for (const s of input.stops) {
                if (s.date < weekStart || s.date > end) {
                    questions.push(`${s.dealer_name ?? s.account_id ?? s.lead_id} ${shortDate(s.date)} – yeh ${weekLabel(weekStart)} ke bahar hai; is hafte ka din batao.`);
                    continue;
                }
                if (!isPlanDay(s.date)) {
                    skipped.push(`${s.dealer_name ?? "stop"} (Sunday – plan mein nahi aata)`);
                    continue;
                }
                const lock = opAllowed("add", lockedDay(s.date, today));
                if (!lock.ok) {
                    skipped.push(`${s.dealer_name ?? "stop"} ${shortDate(s.date)} – ${lock.reason}`);
                    continue;
                }
                if (s.purpose === "other" && !s.remark) {
                    questions.push(`${s.dealer_name ?? "stop"} ${shortDate(s.date)}: purpose 'Other' ke saath remark chahiye – kya kaam hai?`);
                    continue;
                }
                const r = await resolveFor(ctx.user.id, s);
                if (!r.ok) {
                    questions.push(
                        r.result.kind === "question" ? r.result.question : `${s.dealer_name ?? s.lead_id ?? s.account_id}: yeh dealer nahi mila. Naam check karo ya naya lead banao.`,
                    );
                    continue;
                }
                const d = r.dealer;
                stops.push({
                    planned_date: s.date,
                    account_id: d.account_id,
                    dealer_lead_id: r.claim ? null : d.dealer_lead_id,
                    claim_lead_id: r.claim ? d.dealer_lead_id : null,
                    dealer_name: d.name,
                    purpose: s.purpose,
                    remark: s.remark?.trim() || null,
                });
            }
            const daysOff: SavePjpWeekPlan["days_off"] = [];
            for (const o of input.days_off ?? []) {
                if (o.date < weekStart || o.date > end || !isPlanDay(o.date)) {
                    questions.push(`${shortDate(o.date)} Off – yeh is hafte ka working day nahi hai.`);
                    continue;
                }
                const lock = opAllowed("day_off", lockedDay(o.date, today));
                if (!lock.ok) {
                    skipped.push(`${shortDate(o.date)} Off – ${lock.reason}`);
                    continue;
                }
                daysOff.push(o);
            }
            if (questions.length) return { kind: "question", question: questions.slice(0, 5).join("\n") };
            if (stops.length === 0 && daysOff.length === 0) {
                return { kind: "declined", reason: skipped.length ? `Kuch save nahi ho sakta:\n${skipped.join("\n")}` : "Plan mein koi stop nahi hai.", crm_url: pjpUrl() };
            }

            const stored: SavePjpWeekPlan = { week_start: weekStart, stops, days_off: daysOff };
            const byDay = new Map<string, string[]>();
            for (const s of stops) byDay.set(s.planned_date, [...(byDay.get(s.planned_date) ?? []), `${s.dealer_name} (${purposeLabel(s.purpose)})`]);
            const lines: Preview["lines"] = [...byDay.entries()]
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([date, names]) => ({ label: shortDate(date), value: names.join(", ") }));
            for (const o of daysOff) lines.push({ label: shortDate(o.date), value: `Off – ${OFF_REASON_LABEL[o.reason]}` });
            const claims = stops.filter((s) => s.claim_lead_id).map((s) => s.dealer_name);
            const warnings: string[] = [];
            if (claims.length) warnings.push(`Aapke naam ho jayegi: ${claims.join(", ")}.`);
            if (skipped.length) warnings.push(`Skip: ${skipped.join("; ")}`);
            const preview = pjpPreview(`PJP ${weekLabel(weekStart)} — ${stops.length} stop${stops.length === 1 ? "" : "s"}`, lines, warnings.length ? warnings.join(" ") : null);
            const { id } = await createPending({
                userId: ctx.user.id,
                tool: "save_pjp_week",
                leadId: null,
                leadVersion: null,
                plan: stored,
                preview,
                before: {},
                sourceMessageId: ctx.messageId,
            });
            return { kind: "preview", action_id: id, preview };
        },
    });

export const savePjpWeekApplier = defineApplier<SavePjpWeekPlan>({
    schema: SavePjpWeekPlan,
    ownership: "none",
    apply: async ({ tx, user }, p) => {
        if (user.role !== "asm") throw new Error("PJP plan does not match the user's role");
        const r = await saveWeekIn(tx, user.id, p, waActor({ user }));
        if (r.added.length === 0 && p.stops.length > 0) {
            throw new ActionRejected("refused", r.skipped.map((s) => `${s.dealer}: ${s.reason}`).join("; ") || "Kuch save nahi hua.");
        }
        return {
            plan_id: r.plan.id,
            added: r.added.length,
            skipped: r.skipped,
            crm_url: `${pjpUrl()}?week=${p.week_start}`,
        };
    },
});

// ── drop_pjp_stop ───────────────────────────────────────────────────────────

export const DropPjpStopPlan = z.object({ stop_id: z.string().uuid(), reason: z.enum(DROP_REASONS), remark: z.string().nullable() });
export type DropPjpStopPlan = z.infer<typeof DropPjpStopPlan>;

/** What a cancel does, said before Confirm — depends on the day's lock. */
export function dropEffect(lock: "today" | "open" | "past", reason: DropReason, date: string, daysOff: string[]): string {
    if (lock !== "today") return "Stop us din se hat jayega (history mein rahega).";
    if (reason === "kal_jaunga") {
        const next = nextPlannableDay(date, daysOff);
        return next ? `Aaj ka stop Rescheduled; ${shortDate(next)} ko copy ban jayega.` : "Aaj ka stop Rescheduled (is hafte agla din nahi – agle hafte add karo).";
    }
    if (reason === "visit_kiya_tha") return "Stop Partial ho jayega (visit bina check-in).";
    return "Aaj ka stop Not visited rahega, is reason ke saath.";
}

export const dropPjpStop: ToolFactory = () =>
    defineTool({
        name: "drop_pjp_stop",
        kind: "write",
        description:
            "Propose cancelling a planned PJP stop with a reason — the ONLY change allowed on today's plan. " +
            "reasons: dukaan_band, time_nahi_mila, dealer_unavailable, kal_jaunga (copies the stop to the next working day), " +
            "visit_kiya_tha (visited without check-in → Partial), other (needs remark). Nothing is saved until Confirm.",
        schema: z.object({ stop_id: StopId, reason: z.enum(DROP_REASONS), remark: Remark }),
        run: async (ctx, input): Promise<ToolResult> => {
            const off = await pjpWriteGate(ctx);
            if (off) return off;
            const own = await ownStopOr(ctx, input.stop_id);
            if (own.result) return own.result;
            const stop = own.stop;
            if (stop.plan_status !== "planned") {
                return { kind: "declined", reason: `${stop.dealer_name ?? "Yeh stop"} already ${statusLabel(stop.plan_status)} hai – cancel nahi hota.`, crm_url: pjpUrl() };
            }
            const locked = lockOr("drop", stop.planned_date, ctx.now);
            if (locked) return locked;
            if (input.reason === "other" && !input.remark) return { kind: "question", question: "Kya hua? Ek line likho (reason 'other' ke saath zaroori hai)." };
            const plan = await getPlan(ctx.user.id, weekOf(stop.planned_date).start);
            const lock = lockedDay(stop.planned_date, istToday(ctx.now));
            const stored: DropPjpStopPlan = { stop_id: stop.id, reason: input.reason, remark: input.remark?.trim() || null };
            const lines: Preview["lines"] = [
                { label: "Day", value: shortDate(stop.planned_date) },
                { label: "Purpose", value: purposeLabel(stop.purpose) },
                { label: "Reason", value: stored.remark ? `${DROP_REASON_LABEL[input.reason]} – ${stored.remark}` : DROP_REASON_LABEL[input.reason] },
                { label: "Effect", value: dropEffect(lock, input.reason, stop.planned_date, (plan?.days_off ?? []).map((o) => o.date)) },
            ];
            const preview = pjpPreview(`Cancel stop — ${stop.dealer_name ?? "Dealer"}`, lines);
            const { id } = await createPending({
                userId: ctx.user.id,
                tool: "drop_pjp_stop",
                leadId: null,
                leadVersion: null,
                plan: stored,
                preview,
                before: stopBefore(stop),
                sourceMessageId: ctx.messageId,
            });
            return { kind: "preview", action_id: id, preview };
        },
    });

export const dropPjpStopApplier = defineApplier<DropPjpStopPlan>({
    schema: DropPjpStopPlan,
    ownership: "none",
    apply: async ({ tx, user }, p) => {
        if (user.role !== "asm") throw new Error("PJP plan does not match the user's role");
        try {
            const r = await dropStop(tx, p.stop_id, user.id, { reason: p.reason, remark: p.remark }, waActor({ user }));
            return { stop_id: p.stop_id, deleted: r.deleted, status: r.stop.plan_status, copy_stop_id: r.copy?.id ?? null, copy_date: r.copy?.planned_date ?? null, crm_url: pjpUrl() };
        } catch (e) {
            return refused(e);
        }
    },
});

// ── move_pjp_stop ───────────────────────────────────────────────────────────

export const MovePjpStopPlan = z.object({ stop_id: z.string().uuid(), to_date: IsoDate });
export type MovePjpStopPlan = z.infer<typeof MovePjpStopPlan>;

export const movePjpStop: ToolFactory = () =>
    defineTool({
        name: "move_pjp_stop",
        kind: "write",
        description:
            "Propose moving a planned PJP stop to another FUTURE day of the same week. Today's stops cannot move (locked) and nothing moves onto today — " +
            "for today use drop_pjp_stop with reason kal_jaunga. Nothing is saved until Confirm.",
        schema: z.object({ stop_id: StopId, to_date: IsoDate }),
        run: async (ctx, input): Promise<ToolResult> => {
            const off = await pjpWriteGate(ctx);
            if (off) return off;
            const own = await ownStopOr(ctx, input.stop_id);
            if (own.result) return own.result;
            const stop = own.stop;
            if (stop.plan_status !== "planned") {
                return { kind: "declined", reason: `${stop.dealer_name ?? "Yeh stop"} already ${statusLabel(stop.plan_status)} hai – move nahi hota.`, crm_url: pjpUrl() };
            }
            const from = lockOr("move_from", stop.planned_date, ctx.now);
            if (from) return from;
            const to = lockOr("move_to", input.to_date, ctx.now);
            if (to) return to;
            if (!isPlanDay(input.to_date)) return { kind: "declined", reason: "Sunday plan mein nahi aata.", crm_url: pjpUrl() };
            if (weekOf(input.to_date).start !== weekOf(stop.planned_date).start) {
                return { kind: "declined", reason: "Move sirf isi hafte ke andar hota hai – agle hafte ke liye naya stop add karo aur yeh cancel karo.", crm_url: pjpUrl() };
            }
            if (input.to_date === stop.planned_date) return { kind: "question", question: `${stop.dealer_name} already ${shortDate(stop.planned_date)} ko hai – kis din le jaana hai?` };
            const stored: MovePjpStopPlan = { stop_id: stop.id, to_date: input.to_date };
            const preview = pjpPreview(`Move stop — ${stop.dealer_name ?? "Dealer"}`, [
                { label: "From", value: shortDate(stop.planned_date) },
                { label: "To", value: shortDate(input.to_date) },
                { label: "Purpose", value: purposeLabel(stop.purpose) },
            ]);
            const { id } = await createPending({
                userId: ctx.user.id,
                tool: "move_pjp_stop",
                leadId: null,
                leadVersion: null,
                plan: stored,
                preview,
                before: stopBefore(stop),
                sourceMessageId: ctx.messageId,
            });
            return { kind: "preview", action_id: id, preview };
        },
    });

export const movePjpStopApplier = defineApplier<MovePjpStopPlan>({
    schema: MovePjpStopPlan,
    ownership: "none",
    apply: async ({ tx, user }, p) => {
        if (user.role !== "asm") throw new Error("PJP plan does not match the user's role");
        try {
            const moved = await moveStop(tx, p.stop_id, user.id, p.to_date, waActor({ user }));
            return { stop_id: p.stop_id, new_stop_id: moved.id, planned_date: moved.planned_date, crm_url: pjpUrl() };
        } catch (e) {
            return refused(e);
        }
    },
});

// ── set_pjp_purpose ─────────────────────────────────────────────────────────

export const SetPjpPurposePlan = z.object({ stop_id: z.string().uuid(), purpose: z.enum(PJP_PURPOSES), remark: z.string().nullable() });
export type SetPjpPurposePlan = z.infer<typeof SetPjpPurposePlan>;

export const setPjpPurpose: ToolFactory = () =>
    defineTool({
        name: "set_pjp_purpose",
        kind: "write",
        description: "Propose changing the purpose (and remark) of a planned PJP stop on a FUTURE day. Today is locked. Nothing is saved until Confirm.",
        schema: z.object({ stop_id: StopId, purpose: Purpose, remark: Remark }),
        run: async (ctx, input): Promise<ToolResult> => {
            const off = await pjpWriteGate(ctx);
            if (off) return off;
            const own = await ownStopOr(ctx, input.stop_id);
            if (own.result) return own.result;
            const stop = own.stop;
            if (stop.plan_status !== "planned") {
                return { kind: "declined", reason: `${stop.dealer_name ?? "Yeh stop"} already ${statusLabel(stop.plan_status)} hai.`, crm_url: pjpUrl() };
            }
            const locked = lockOr("purpose", stop.planned_date, ctx.now);
            if (locked) return locked;
            if (input.purpose === "other" && !input.remark && !stop.remark) return { kind: "question", question: "Purpose 'Other' ke saath remark chahiye – kya kaam hai?" };
            const stored: SetPjpPurposePlan = { stop_id: stop.id, purpose: input.purpose, remark: input.remark?.trim() || null };
            const lines: Preview["lines"] = [
                { label: "Day", value: shortDate(stop.planned_date) },
                { label: "Purpose", value: `${purposeLabel(stop.purpose)} → ${purposeLabel(input.purpose)}` },
            ];
            if (stored.remark) lines.push({ label: "Remark", value: stored.remark });
            const preview = pjpPreview(`Change purpose — ${stop.dealer_name ?? "Dealer"}`, lines);
            const { id } = await createPending({
                userId: ctx.user.id,
                tool: "set_pjp_purpose",
                leadId: null,
                leadVersion: null,
                plan: stored,
                preview,
                before: stopBefore(stop),
                sourceMessageId: ctx.messageId,
            });
            return { kind: "preview", action_id: id, preview };
        },
    });

export const setPjpPurposeApplier = defineApplier<SetPjpPurposePlan>({
    schema: SetPjpPurposePlan,
    ownership: "none",
    apply: async ({ tx, user }, p) => {
        if (user.role !== "asm") throw new Error("PJP plan does not match the user's role");
        try {
            const s = await setPurpose(tx, p.stop_id, user.id, p.purpose, p.remark, waActor({ user }));
            return { stop_id: s.id, purpose: s.purpose, crm_url: pjpUrl() };
        } catch (e) {
            return refused(e);
        }
    },
});

// ── set_pjp_day_off ─────────────────────────────────────────────────────────

export const SetPjpDayOffPlan = z.object({ date: IsoDate, reason: z.enum(OFF_REASONS).nullable() });
export type SetPjpDayOffPlan = z.infer<typeof SetPjpDayOffPlan>;

export const setPjpDayOff: ToolFactory = () =>
    defineTool({
        name: "set_pjp_day_off",
        kind: "write",
        description:
            "Propose marking a FUTURE PJP day Off (leave, week_off, travel, holiday) — or back to a working day with reason null. " +
            "A day with planned stops must have them cancelled first. Today is locked. Nothing is saved until Confirm.",
        schema: z.object({ date: IsoDate, reason: z.enum(OFF_REASONS).nullable().describe("null = make it a working day again") }),
        run: async (ctx, input): Promise<ToolResult> => {
            const off = await pjpWriteGate(ctx);
            if (off) return off;
            const locked = lockOr("day_off", input.date, ctx.now);
            if (locked) return locked;
            if (!isPlanDay(input.date)) return { kind: "declined", reason: "Sunday already off hai.", crm_url: pjpUrl() };
            const plan = await getPlan(ctx.user.id, weekOf(input.date).start);
            const already = plan?.days_off.find((o) => o.date === input.date) ?? null;
            if (input.reason && already) return { kind: "declined", reason: `${shortDate(input.date)} already Off hai (${already.reason}).`, crm_url: pjpUrl() };
            if (!input.reason && !already) return { kind: "declined", reason: `${shortDate(input.date)} already working day hai.`, crm_url: pjpUrl() };
            const stored: SetPjpDayOffPlan = { date: input.date, reason: input.reason };
            const preview = pjpPreview(input.reason ? `Mark ${shortDate(input.date)} Off` : `${shortDate(input.date)} working day`, [
                { label: "Day", value: shortDate(input.date) },
                { label: input.reason ? "Reason" : "Change", value: input.reason ? OFF_REASON_LABEL[input.reason as OffReason] : "Off hataya – ab stops add ho sakte hain" },
            ]);
            const { id } = await createPending({
                userId: ctx.user.id,
                tool: "set_pjp_day_off",
                leadId: null,
                leadVersion: null,
                plan: stored,
                preview,
                before: { date: input.date, off: already },
                sourceMessageId: ctx.messageId,
            });
            return { kind: "preview", action_id: id, preview };
        },
    });

export const setPjpDayOffApplier = defineApplier<SetPjpDayOffPlan>({
    schema: SetPjpDayOffPlan,
    ownership: "none",
    apply: async ({ tx, user }, p) => {
        if (user.role !== "asm") throw new Error("PJP plan does not match the user's role");
        try {
            const plan = await setDayOff(tx, user.id, p.date, p.reason, waActor({ user }));
            return { plan_id: plan.id, date: p.date, off: p.reason, crm_url: pjpUrl() };
        } catch (e) {
            return refused(e);
        }
    },
});

// ── record_pjp_outcome ──────────────────────────────────────────────────────

const Answer = z.string().trim().min(1).max(300);

export const RecordPjpOutcomePlan = z.object({
    stop_id: z.string().uuid(),
    answers: z.record(z.string(), z.string()),
    next_visit_date: IsoDate.nullable(),
});
export type RecordPjpOutcomePlan = z.infer<typeof RecordPjpOutcomePlan>;

export const recordPjpOutcome: ToolFactory = () =>
    defineTool({
        name: "record_pjp_outcome",
        kind: "write",
        description:
            "Propose recording what happened at a PJP stop AFTER its check-in (verified / partial / off-plan): the purpose's two questions as answers " +
            "{\"q1\": …, \"q2\": …}, and optionally the next visit date (a follow-up stop is added on that day if it is open). " +
            "Not for a stop still planned — that needs the check-in first. Nothing is saved until Confirm.",
        schema: z.object({
            stop_id: StopId,
            // An explicit object, not z.record: a record's JSON schema carries
            // `propertyNames`, which Gemini's function declarations reject (400) —
            // and with it every model call of the role (4 Dec 2026).
            answers: z
                .object({ q1: Answer.optional(), q2: Answer.optional(), q3: Answer.optional() })
                .describe("The purpose's questions in order: q1, q2 (q3 when there are three). Send {} to be told the questions."),
            next_visit_date: IsoDate.optional(),
        }),
        run: async (ctx, input): Promise<ToolResult> => {
            const off = await pjpWriteGate(ctx);
            if (off) return off;
            const own = await ownStopOr(ctx, input.stop_id);
            if (own.result) return own.result;
            const stop = own.stop;
            if (!["verified", "partial", "off_plan"].includes(stop.plan_status)) {
                return {
                    kind: "declined",
                    reason:
                        stop.plan_status === "planned"
                            ? `${stop.dealer_name ?? "Yeh stop"} abhi ${statusLabel(stop.plan_status)} hai – pehle check-in karo (pjp_checkin_link), phir outcome.`
                            : `${stop.dealer_name ?? "Yeh stop"} ${statusLabel(stop.plan_status)} hai – outcome nahi banta.`,
                    crm_url: pjpUrl(),
                };
            }
            const answers: Record<string, string> = Object.fromEntries(Object.entries(input.answers).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length > 0));
            if (Object.keys(answers).length === 0) return { kind: "question", question: PURPOSE_QUESTIONS[stop.purpose as PjpPurpose]?.join(" ") ?? "Kya hua?" };
            if (input.next_visit_date) {
                const locked = lockOr("add", input.next_visit_date, ctx.now);
                if (locked) return { kind: "question", question: `Agli visit ${shortDate(input.next_visit_date)} ko plan nahi ho sakti (${(locked as { reason: string }).reason}) – koi aur din?` };
            }
            const qs = PURPOSE_QUESTIONS[stop.purpose as PjpPurpose] ?? [];
            const lines: Preview["lines"] = [
                { label: "Day", value: shortDate(stop.planned_date) },
                { label: "Purpose", value: purposeLabel(stop.purpose) },
            ];
            Object.entries(answers).forEach(([k, v], i) => {
                const q = /^q(\d+)$/i.test(k) ? qs[Number(k.slice(1)) - 1] : undefined;
                lines.push({ label: q ?? (qs[i] ?? k), value: v });
            });
            if (input.next_visit_date) lines.push({ label: "Next visit", value: shortDate(input.next_visit_date) });
            const stored: RecordPjpOutcomePlan = { stop_id: stop.id, answers, next_visit_date: input.next_visit_date ?? null };
            const preview = pjpPreview(`Visit outcome — ${stop.dealer_name ?? "Dealer"}`, lines);
            const { id } = await createPending({
                userId: ctx.user.id,
                tool: "record_pjp_outcome",
                leadId: null,
                leadVersion: null,
                plan: stored,
                preview,
                before: { ...stopBefore(stop), outcome_json: stop.outcome_json },
                sourceMessageId: ctx.messageId,
            });
            return { kind: "preview", action_id: id, preview };
        },
    });

export const recordPjpOutcomeApplier = defineApplier<RecordPjpOutcomePlan>({
    schema: RecordPjpOutcomePlan,
    ownership: "none",
    apply: async ({ tx, user }, p) => {
        if (user.role !== "asm") throw new Error("PJP plan does not match the user's role");
        try {
            const r = await recordOutcome(tx, p.stop_id, user.id, { answers: p.answers, next_visit_date: p.next_visit_date }, waActor({ user }));
            return { stop_id: r.stop.id, follow_up_stop_id: r.followUp?.id ?? null, follow_up_date: r.followUp?.planned_date ?? null, crm_url: pjpUrl() };
        } catch (e) {
            return refused(e);
        }
    },
});

// ── record_pjp_visit_report (E-403, D) ──────────────────────────────────────
// The visit report after a stop: the ASM's voice note (already transcribed by
// the channel) or typed words. The tool itself asks Gemini for the structured
// bits (discussed / completed / pending / next step / achieved) so the preview
// card shows what will be stored; the applier stores the finished report — no
// model call inside the transaction. Without a key, the words are kept as they
// came ("extracted_by: none").

const Line = z.string().trim().max(300);
export const RecordPjpVisitReportPlan = z.object({
    stop_id: z.string().uuid(),
    report: z.object({
        transcript: z.string(),
        summary: z.string(),
        discussed: z.array(Line),
        completed: z.array(Line),
        pending: z.array(Line),
        next_step: z.string().nullable(),
        achieved: z.enum(ACHIEVED).nullable(),
        source: z.enum(["voice", "text"]),
        channel: z.enum(PJP_SOURCES),
        recorded_at: z.string(),
        extracted_by: z.string(),
    }),
});
export type RecordPjpVisitReportPlan = z.infer<typeof RecordPjpVisitReportPlan>;

export const recordPjpVisitReport: ToolFactory = () =>
    defineTool({
        name: "record_pjp_visit_report",
        kind: "write",
        description:
            "Propose storing the visit report of a PJP stop AFTER its check-in (verified / partial / off-plan): the ASM's own words about the visit — " +
            "a voice note (pass its transcript, source \"voice\") or a typed message (source \"text\"). The AI pulls out what was discussed, done and pending " +
            "and whether the planned purpose was achieved; the words are kept too. Not for a stop still planned. Nothing is saved until Confirm.",
        schema: z.object({
            stop_id: StopId,
            text: z.string().trim().min(3).max(2000).describe("The ASM's words about the visit, as said or typed (Hinglish fine)"),
            source: z.enum(["voice", "text"]).optional().describe("voice when the words came as a voice note, else text"),
            achieved: z.enum(ACHIEVED).optional().describe("Only when the ASM said it plainly: yes = done, partial = partly, no = not done"),
        }),
        run: async (ctx, input): Promise<ToolResult> => {
            const off = await pjpWriteGate(ctx);
            if (off) return off;
            if (!(await hasPjpReview())) return { kind: "unavailable", message: "Visit report abhi is server par on nahi hai (E-403). Thodi der baad try karo." };
            const own = await ownStopOr(ctx, input.stop_id);
            if (own.result) return own.result;
            const stop = own.stop;
            if (!["verified", "partial", "off_plan"].includes(stop.plan_status)) {
                return {
                    kind: "declined",
                    reason:
                        stop.plan_status === "planned"
                            ? `${stop.dealer_name ?? "Yeh stop"} abhi ${statusLabel(stop.plan_status)} hai – pehle check-in karo, phir visit report.`
                            : `${stop.dealer_name ?? "Yeh stop"} ${statusLabel(stop.plan_status)} hai – visit report nahi banti.`,
                    crm_url: pjpUrl(),
                };
            }
            const cfg = assistantConfig();
            const extracted = await extractVisitReport({ text: input.text, purpose: stop.purpose, dealerName: stop.dealer_name, apiKey: cfg.apiKey, model: cfg.model });
            const report = buildVisitReport(input.text, extracted, { source: input.source ?? "text", channel: "whatsapp", now: ctx.now, achieved: input.achieved ?? null });
            const question = OUTCOME_QUESTION[stop.purpose as PjpPurpose] ?? "Discussion";
            const lines: Preview["lines"] = [
                { label: "Day", value: shortDate(stop.planned_date) },
                { label: "Purpose", value: purposeLabel(stop.purpose) },
                { label: "Summary", value: report.summary },
            ];
            if (report.completed.length) lines.push({ label: "Done", value: report.completed.join("; ") });
            if (report.pending.length) lines.push({ label: "Pending", value: report.pending.join("; ") });
            if (report.next_step) lines.push({ label: "Next", value: report.next_step });
            lines.push({ label: question, value: report.achieved ? ACHIEVED_LABEL[report.achieved] : "not said" });
            const stored: RecordPjpVisitReportPlan = { stop_id: stop.id, report };
            const preview = pjpPreview(`Visit report — ${stop.dealer_name ?? "Dealer"}`, lines);
            const { id } = await createPending({
                userId: ctx.user.id,
                tool: "record_pjp_visit_report",
                leadId: null,
                leadVersion: null,
                plan: stored,
                preview,
                before: { ...stopBefore(stop), visit_report: stop.visit_report ?? null },
                sourceMessageId: ctx.messageId,
            });
            return { kind: "preview", action_id: id, preview };
        },
    });

export const recordPjpVisitReportApplier = defineApplier<RecordPjpVisitReportPlan>({
    schema: RecordPjpVisitReportPlan,
    ownership: "none",
    apply: async ({ tx, user }, p) => {
        if (user.role !== "asm") throw new Error("PJP plan does not match the user's role");
        try {
            const stop = await saveVisitReport(tx, p.stop_id, user.id, p.report, waActor({ user }));
            return { stop_id: stop.id, summary: p.report.summary, achieved: p.report.achieved, crm_url: pjpUrl() };
        } catch (e) {
            return refused(e);
        }
    },
});
