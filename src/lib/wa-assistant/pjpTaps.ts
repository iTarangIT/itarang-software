// E-401 — PJP taps (ast:pjp:…) and the typed "PJP" entry, answered WITHOUT
// the model. Reads go straight to the store (scoped by the user's id); writes
// go through the Assistant tools (runToolDirect → a pending card with Confirm
// / Cancel, the executor as the only write path). Anything that needs words
// from the user (a dealer name, an "other" remark) leaves a memory note so the
// agent's next turn knows what is being done.
//
// Token grammar: ast:pjp:<verb>[:<id>[:<arg>]]
//   suggest · write · leave · week · today
//   ok:<date>       19:00 "Theek hai" → confirmTomorrow (audit only)
//   add:<date>      ask the dealer name (note)
//   dm:<date>       that day's list              off:<date> → reasons → ofr:<date>:<reason>
//   working:<date>  Off → working day card
//   stop:<id>       the stop card (today → Check-in + Cancel only)
//   drop:<id>       reasons → dr:<id>:<reason>    eod:<id>:<reason> (the 19:00 push) = dr
//   mv:<id>         open days → mvd:<id>:<date>
//   pp:<id>         purposes → ppv:<id>:<purpose>
//   ci:<id>         the Check-in link (note: [check-in stop …])
//   out:<id>        outcome questions (note)
//   pur:<purpose>   a planning-time purpose pick (note)
//   vr:<id>         E-403: ask for the visit report (voice note / words) — note → record_pjp_visit_report
//   submit:<date>   E-403: send that week to the manager for review (direct, audit + bell)

import type { AssistantUser, PjpStopSummary, ToolResult, WriteToolName } from "@/lib/assistant/types";
import { runToolDirect } from "@/lib/assistant/turn";
import { assistantConfig, writesEnabledFor } from "@/lib/assistant/config";
import { WRITES_OFF } from "@/lib/assistant/tools/spec";
import { pjpUrl, toDaySummary, toStopSummary, PJP_OFF } from "@/lib/assistant/tools/pjp/common";
import { confirmTomorrow, hasPjp, lastChange, listWeek, loadOwnStop, type StopRow } from "@/lib/pjp/pjpStore";
import { hasPjpReview, submitWeek } from "@/lib/pjp/pjpReview";
import { notifyWeekSubmitted } from "@/lib/pjp/pjpNotify";
import { ISO_DATE_RE, LOCK_MESSAGE, PURPOSE_LABEL, PURPOSE_QUESTIONS, isDropReason, isOffReason, isPurpose, istToday, lockedDay, shortDate, weekLabel, weekOf, type PjpPurpose } from "@/lib/pjp/pjpRules";
import { renderTurn, type WaPayload } from "./render";
import {
    renderMoveDays,
    renderOffReasons,
    renderPjpDay,
    renderPjpStopCard,
    renderPjpWeek,
    renderPurposeList,
    renderReasonList,
} from "./renderPjp";

export type PjpTapOutcome = { payload: WaPayload; note?: { human: string; ai: string } };

const VERBS = new Set(["suggest", "write", "leave", "week", "today", "ok", "add", "dm", "off", "ofr", "working", "stop", "drop", "dr", "eod", "mv", "mvd", "pp", "ppv", "ci", "out", "pur", "vr", "submit"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (body: string): PjpTapOutcome => ({ payload: { kind: "text", body } });
const oneLine = (p: WaPayload) => p.body.replace(/\*/g, "").split("\n").map((l) => l.trim()).filter(Boolean).join(" · ").slice(0, 300);

/** Is this token one of ours? Pure — the router asks before calling the handler. */
export function parsePjpToken(token: string): { verb: string; id: string | null; arg: string | null } | null {
    const [verb, id = null, ...rest] = token.split(":");
    if (!verb || !VERBS.has(verb)) return null;
    return { verb, id, arg: rest.length ? rest.join(":") : null };
}

async function weekResult(user: AssistantUser, weekStart: string, now: Date) {
    const w = await listWeek(user.id, weekStart, now);
    const result: Extract<ToolResult, { kind: "pjp_week" }> = {
        kind: "pjp_week",
        week_start: w.week_start,
        week_end: w.week_end,
        label: weekLabel(w.week_start),
        today: w.today,
        plan_status: w.plan ? (w.plan.status === "completed" ? "closed" : "active") : null,
        days: w.days.map(toDaySummary),
        summary: w.summary,
        focus_day: null,
        crm_url: pjpUrl(),
    };
    return { w, result };
}

async function ownStop(user: AssistantUser, stopId: string | null, now: Date): Promise<{ row: StopRow; s: PjpStopSummary; lock: "past" | "today" | "open" } | null> {
    if (!stopId || !UUID_RE.test(stopId)) return null;
    const row = await loadOwnStop(stopId, user.id);
    if (!row) return null;
    return { row, s: toStopSummary(row), lock: lockedDay(row.planned_date, istToday(now)) };
}

/** A write through its tool: the card, or why not (lock, writes off). */
async function propose(user: AssistantUser, tool: WriteToolName, args: Record<string, unknown>, messageRowId: string): Promise<PjpTapOutcome> {
    if (!writesEnabledFor(user.id, assistantConfig())) {
        return { payload: renderTurn({ text: "", results: [{ tool, result: WRITES_OFF }] }) };
    }
    const result = await runToolDirect(user, tool, args, { messageId: messageRowId });
    const payload = renderTurn({ text: "", results: [{ tool, result }] });
    const human = `[tapped ${tool.replace(/_/g, " ")} ${JSON.stringify(args)}]`;
    return { payload, note: { human: human.slice(0, 300), ai: oneLine(payload) } };
}

const STOP_GONE = "Yeh stop ab plan mein nahi hai (shayad cancel ya move ho gaya). 'PJP' likho aur dobara dekho.";

/** The typed "PJP" / "mera plan": this week — or, with no plan yet, the three ways in. */
export async function openPjp(user: AssistantUser, messageRowId: string, now: Date = new Date(), typed?: string): Promise<PjpTapOutcome> {
    if (user.role !== "asm") return text("PJP sirf ASM login ke liye hai.");
    if (!(await hasPjp())) return text(PJP_OFF.kind === "unavailable" ? PJP_OFF.message : "PJP abhi on nahi hai.");
    // E-403: "PJP submit" / "week submit" = this week to the manager for review.
    if (typed && /submit/i.test(typed)) {
        const r = await handlePjpTap(user, `submit:${istToday(now)}`, messageRowId, now);
        if (r) return r;
    }
    const { result } = await weekResult(user, weekOf(istToday(now)).start, now);
    const payload = renderPjpWeek(result);
    return { payload, note: { human: "[typed PJP — shown the week plan]", ai: oneLine(payload) } };
}

export async function handlePjpTap(user: AssistantUser, token: string, messageRowId: string, now: Date = new Date()): Promise<PjpTapOutcome | null> {
    const t = parsePjpToken(token);
    if (!t) return null;
    if (user.role !== "asm") return text("PJP sirf ASM login ke liye hai.");
    if (!(await hasPjp())) return text(PJP_OFF.kind === "unavailable" ? PJP_OFF.message : "PJP abhi on nahi hai.");
    const today = istToday(now);
    const dateArg = t.id && ISO_DATE_RE.test(t.id) ? t.id : null;

    switch (t.verb) {
        case "week": {
            const { result } = await weekResult(user, weekOf(today).start, now);
            return { payload: renderPjpWeek(result) };
        }
        case "today": {
            const { result } = await weekResult(user, weekOf(today).start, now);
            const day = result.days.find((d) => d.date === today);
            return day ? { payload: renderPjpDay(day) } : text("Aaj Sunday hai – plan Monday se.");
        }
        case "dm": {
            if (!dateArg) return text(STOP_GONE);
            const { result } = await weekResult(user, weekOf(dateArg).start, now);
            const day = result.days.find((d) => d.date === dateArg);
            return day ? { payload: renderPjpDay(day), note: { human: `[opened PJP day ${dateArg}]`, ai: oneLine(renderPjpDay(day)) } } : text("Yeh din plan mein nahi hai.");
        }
        case "suggest": {
            // Monday / Tuesday: this week; later in the week the suggestions are for next week.
            const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
            const result = await runToolDirect(user, "get_pjp_suggestions", { week: dow >= 1 && dow <= 2 ? "this" : "next" }, { messageId: messageRowId });
            const payload = renderTurn({ text: "", results: [{ tool: "get_pjp_suggestions", result }] });
            return { payload, note: { human: "[tapped Suggest karo on the PJP prompt]", ai: oneLine(payload) } };
        }
        case "write":
            return {
                payload: {
                    kind: "text",
                    body: "Theek hai – din ke hisaab se likho, ek line mein ek din:\nMon – Rk Agency, Infinity Motors\nTue – Avadh Battery\nSat – off\n\nHar dealer ka purpose bhi bata do (onboarding / sale / finance file / payment / buyback / service) – nahi to main poochh lunga.",
                },
                note: { human: "[tapped Khud likhunga: the ASM will type the week plan day-wise]", ai: "Asked for the plan day-wise; collect every day, find_dealer each name, then ONE save_pjp_week." },
            };
        case "leave":
            return {
                payload: { kind: "text", body: "Kaunse din leave? (e.g. 'Mon Tue leave' ya 'poora hafta'). Reason: leave / week off / travel / holiday." },
                note: { human: "[tapped Is hafte leave on the PJP prompt]", ai: "Asked which days; then set_pjp_day_off per day (reason leave unless said otherwise)." },
            };
        case "ok": {
            if (!dateArg) return text(STOP_GONE);
            await confirmTomorrow(user.id, dateArg, { id: user.id, source: "whatsapp" });
            return { payload: { kind: "text", body: `👍 ${shortDate(dateArg)} ka plan confirm. Subah 7 baje list aayegi. Shop par pahunch ke Check-in dabana.` }, note: { human: `[confirmed PJP for ${dateArg}]`, ai: "Confirmed." } };
        }
        case "add": {
            if (!dateArg) return text(STOP_GONE);
            // 5 Dec: today is open for adding (a closed shop → go somewhere else); only a past day is not.
            if (lockedDay(dateArg, today) === "past") return text("Yeh din beet gaya – add nahi ho sakta.");
            return {
                payload: { kind: "text", body: `${shortDate(dateArg)} ko kaunsa dealer? Naam likho (aur purpose: onboarding / sale / finance file / payment / buyback / service).` },
                note: { human: `[tapped + Add stop for ${dateArg}]`, ai: `Asked the dealer name. Next: find_dealer, then add_pjp_stop date=${dateArg}.` },
            };
        }
        case "off": {
            if (!dateArg) return text(STOP_GONE);
            const lock = lockedDay(dateArg, today);
            if (lock !== "open") return text(lock === "today" ? LOCK_MESSAGE : "Yeh din beet gaya.");
            return { payload: renderOffReasons(dateArg) };
        }
        case "ofr": {
            if (!dateArg || !t.arg || !isOffReason(t.arg)) return text(STOP_GONE);
            return propose(user, "set_pjp_day_off", { date: dateArg, reason: t.arg }, messageRowId);
        }
        case "working": {
            if (!dateArg) return text(STOP_GONE);
            return propose(user, "set_pjp_day_off", { date: dateArg, reason: null }, messageRowId);
        }
        case "stop": {
            const st = await ownStop(user, t.id, now);
            if (!st) return text(STOP_GONE);
            const last = await lastChange(st.row.id);
            const payload = renderPjpStopCard(st.s, st.lock, last ? { by: last.performed_by_name, source: last.source, at: last.created_at?.slice(0, 16).replace("T", " ") ?? null } : null);
            return { payload, note: { human: `[opened PJP stop ${st.row.id} "${st.s.dealer_name}" ${st.s.date}]`, ai: oneLine(payload) } };
        }
        case "drop": {
            const st = await ownStop(user, t.id, now);
            if (!st) return text(STOP_GONE);
            if (st.s.status !== "planned") return text(`${st.s.dealer_name} already ${st.s.status_label} hai.`);
            if (st.lock === "past") return text("Yeh din beet gaya – ab cancel nahi hota.");
            return { payload: renderReasonList(st.s) };
        }
        case "dr":
        case "eod": {
            const st = await ownStop(user, t.id, now);
            if (!st) return text(STOP_GONE);
            if (!t.arg || !isDropReason(t.arg)) return text(STOP_GONE);
            if (t.arg === "other") {
                return {
                    payload: { kind: "text", body: `${st.s.dealer_name} – kya hua? Ek line likho, phir cancel ka card bhejta hoon.` },
                    note: { human: `[cancelling PJP stop ${st.row.id} "${st.s.dealer_name}" with reason other — awaiting the remark]`, ai: `Asked what happened. Next: drop_pjp_stop stop_id=${st.row.id} reason=other remark=<their words>.` },
                };
            }
            return propose(user, "drop_pjp_stop", { stop_id: st.row.id, reason: t.arg }, messageRowId);
        }
        case "mv": {
            const st = await ownStop(user, t.id, now);
            if (!st) return text(STOP_GONE);
            if (st.lock !== "open") return text(st.lock === "today" ? LOCK_MESSAGE : "Yeh din beet gaya.");
            const { result } = await weekResult(user, weekOf(st.s.date).start, now);
            return { payload: renderMoveDays(st.s, result.days) };
        }
        case "mvd": {
            const st = await ownStop(user, t.id, now);
            if (!st || !t.arg || !ISO_DATE_RE.test(t.arg)) return text(STOP_GONE);
            return propose(user, "move_pjp_stop", { stop_id: st.row.id, to_date: t.arg }, messageRowId);
        }
        case "pp": {
            const st = await ownStop(user, t.id, now);
            if (!st) return text(STOP_GONE);
            if (st.lock !== "open") return text(st.lock === "today" ? LOCK_MESSAGE : "Yeh din beet gaya.");
            return { payload: renderPurposeList(st.s) };
        }
        case "ppv": {
            const st = await ownStop(user, t.id, now);
            if (!st || !t.arg || !isPurpose(t.arg)) return text(STOP_GONE);
            if (t.arg === "other" && !st.s.remark) {
                return {
                    payload: { kind: "text", body: `${st.s.dealer_name} – 'Other' ke saath ek line remark chahiye: kya kaam hai?` },
                    note: { human: `[changing purpose of PJP stop ${st.row.id} "${st.s.dealer_name}" to other — awaiting the remark]`, ai: `Asked for the remark. Next: set_pjp_purpose stop_id=${st.row.id} purpose=other remark=<their words>.` },
                };
            }
            return propose(user, "set_pjp_purpose", { stop_id: st.row.id, purpose: t.arg }, messageRowId);
        }
        case "ci": {
            const st = await ownStop(user, t.id, now);
            if (!st) return text(STOP_GONE);
            const result = await runToolDirect(user, "pjp_checkin_link", { stop_id: st.row.id }, { messageId: messageRowId });
            const payload = renderTurn({ text: "", results: [{ tool: "pjp_checkin_link", result }] });
            const note =
                result.kind === "link"
                    ? { human: `[check-in stop ${st.row.id} "${st.s.dealer_name}" — the ASM is at the shop; a visit reported here = log_visit with stop_id=${st.row.id}]`, ai: oneLine(payload) }
                    : { human: `[tapped Check-in on PJP stop ${st.row.id} "${st.s.dealer_name}"]`, ai: oneLine(payload) };
            return { payload, note };
        }
        case "out": {
            const st = await ownStop(user, t.id, now);
            if (!st) return text(STOP_GONE);
            const qs = PURPOSE_QUESTIONS[st.s.purpose as PjpPurpose] ?? ["Kya hua?", "Agla step?"];
            return {
                payload: { kind: "text", body: `${st.s.dealer_name} (${st.s.purpose_label}):\n1. ${qs[0]}\n2. ${qs[1]}\nAur agli visit kab? (optional)` },
                note: { human: `[recording outcome for PJP stop ${st.row.id} "${st.s.dealer_name}" — asked the ${st.s.purpose} questions]`, ai: `Next: record_pjp_outcome stop_id=${st.row.id} answers={q1,q2} next_visit_date?` },
            };
        }
        case "pur": {
            if (!t.id || !isPurpose(t.id)) return text(STOP_GONE);
            return { payload: { kind: "text", body: `Purpose: ${PURPOSE_LABEL[t.id]}. Ab din aur dealer batao.` }, note: { human: `[picked PJP purpose ${t.id}]`, ai: `Purpose ${t.id} noted for the next stop.` } };
        }
        case "vr": {
            // E-403 (D): the visit report. The next voice note / message is the report; the agent stores it via the tool.
            const st = await ownStop(user, t.id, now);
            if (!st) return text(STOP_GONE);
            if (!(await hasPjpReview())) return text("Visit report abhi is server par on nahi hai. Thodi der baad try karo.");
            if (!["verified", "partial", "off_plan"].includes(st.s.status)) return text(`${st.s.dealer_name} abhi ${st.s.status_label} hai – pehle check-in, phir visit report.`);
            return {
                payload: {
                    kind: "text",
                    body: `${st.s.dealer_name} (${st.s.purpose_label}) – kya hua? Ek voice note bhejo ya likho: kya baat hui, kya ho gaya, kya pending hai, agla step. Main summary bana ke card dikhaunga.`,
                },
                note: {
                    human: `[visit report awaited for PJP stop ${st.row.id} "${st.s.dealer_name}" ${st.s.date} — the next voice note / message IS the report]`,
                    ai: `Next free-text or voice message = the visit report → record_pjp_visit_report stop_id=${st.row.id} text=<their words verbatim> source=voice|text.`,
                },
            };
        }
        case "submit": {
            // E-403 (7): send the week to the manager. Direct (no card) — nothing in the plan changes; it is a flag + a bell.
            if (!dateArg) return text(STOP_GONE);
            if (!(await hasPjpReview())) return text("Week submit abhi is server par on nahi hai. Thodi der baad try karo.");
            try {
                const r = await submitWeek(user.id, weekOf(dateArg).start, { id: user.id, source: "whatsapp" }, now);
                await notifyWeekSubmitted(r.plan, { stops: r.stops, days: r.days }, { id: user.id, name: user.name }).catch(() => undefined);
                return {
                    payload: { kind: "text", body: `✅ ${weekLabel(r.plan.period_start)} ka plan review ke liye bhej diya (${r.stops} stops, ${r.days} din). Manager approve karega ya wapas bhejega – yahin pata chalega.` },
                    note: { human: `[submitted PJP week ${r.plan.period_start} for review — ${r.stops} stops]`, ai: "Week submitted for review." },
                };
            } catch (e) {
                return text(e instanceof Error ? e.message : "Submit nahi ho paya. Thodi der baad try karo.");
            }
        }
        default:
            return null;
    }
}
