// E-401 — PJP (the ASM's weekly dealer plan) on WhatsApp: tool results and
// push cards → WhatsApp messages, DETERMINISTICALLY from the rows (the model's
// one line is only a lead-in). Button / row ids follow the tap grammar
// `ast:pjp:<verb>[:<id>[:<arg>]]` that pjpTaps.ts answers without the model.
//
// Limits (client.ts WA_LIMITS): list ≤ 10 rows, row title ≤ 24, description
// ≤ 72, ≤ 3 buttons with titles ≤ 20, interactive body ≤ 1024.

import type { PjpDaySummary, PjpStopSummary, ToolResult } from "@/lib/assistant/types";
import type { ListRow } from "./client";
import { fit, RENDER_LIMITS, type WaPayload } from "./render";
import {
    DROP_REASONS,
    DROP_REASON_LABEL,
    LOCK_MESSAGE,
    OFF_REASONS,
    OFF_REASON_LABEL,
    PAST_MESSAGE,
    PJP_PURPOSES,
    PURPOSE_LABEL,
    STATUS_EMOJI,
    shortDate,
    type StopStatus,
} from "@/lib/pjp/pjpRules";

type PjpWeek = Extract<ToolResult, { kind: "pjp_week" }>;
type PjpSuggestions = Extract<ToolResult, { kind: "pjp_suggestions" }>;
type DealerMatches = Extract<ToolResult, { kind: "dealer_matches" }>;
type Link = Extract<ToolResult, { kind: "link" }>;

export const PJP_LIST_BUTTON = "Stop kholo";
const DAY_LIST_BUTTON = "Din kholo";

const id = (...parts: string[]) => `ast:pjp:${parts.join(":")}`;
const btn = (bid: string, title: string) => ({ id: bid, title: fit(title, 20) });

export function stopEmoji(status: string): string {
    return STATUS_EMOJI[status as StopStatus] ?? "•";
}

/** "✅ Rk Agency · Onboarding" (+ " – dukaan band" when it was skipped). */
export function stopText(s: PjpStopSummary): string {
    const why = s.skip_reason ? ` – ${s.skip_reason}` : "";
    return `${stopEmoji(s.status)} ${s.dealer_name} · ${s.purpose_label}${why}`;
}

export function stopRow(s: PjpStopSummary): ListRow {
    return {
        id: id("stop", s.stop_id),
        title: fit(s.dealer_name, RENDER_LIMITS.rowTitle),
        description: fit(`${s.purpose_label} · ${s.status_label}${s.remark ? ` · ${s.remark}` : ""}`, RENDER_LIMITS.rowDescription),
    };
}

function dayHead(d: PjpDaySummary): string {
    return `${d.label}${d.lock === "today" ? " 🔒" : ""}`;
}

/** One day: its stops as a list (tap → the stop card), then what the ASM may still do that day. */
export function renderPjpDay(d: PjpDaySummary, lead = ""): WaPayload {
    const head = `*${dayHead(d)}*`;
    const intro = lead ? `${lead}\n` : "";
    if (d.off) {
        const body = `${intro}${head}\nOff – ${OFF_REASON_LABEL[d.off as keyof typeof OFF_REASON_LABEL] ?? d.off}`;
        return d.lock === "open"
            ? { kind: "buttons", body: fit(body, RENDER_LIMITS.previewBody), buttons: [btn(id("working", d.date), "Working day karo"), btn(id("week"), "Week dekho")] }
            : { kind: "text", body: fit(body, RENDER_LIMITS.text) };
    }
    if (d.stops.length === 0) {
        const body = `${intro}${head}\nKoi stop nahi.${d.lock === "past" ? `\n${PAST_MESSAGE}` : ""}`;
        if (d.lock === "past") return { kind: "text", body: fit(body, RENDER_LIMITS.text) };
        // 5 Dec: today can still take a stop (a closed shop → another one); Off is for open days only.
        const buttons = d.lock === "today" ? [btn(id("add", d.date), "+ Add stop"), btn(id("week"), "Week dekho")] : [btn(id("add", d.date), "+ Add stop"), btn(id("off", d.date), "Din Off"), btn(id("week"), "Week dekho")];
        return { kind: "buttons", body: fit(body, RENDER_LIMITS.previewBody), buttons };
    }
    const lines = d.stops.map(stopText);
    const note = d.lock === "today" ? "Stop par tap karo – check-in ya cancel. Koi shop band mile to naya stop add kar sakte ho." : d.lock === "past" ? PAST_MESSAGE : "Stop par tap karo – cancel, move ya purpose badalne ke liye.";
    const body = fit(`${intro}${head} · ${d.stops.length} stop${d.stops.length === 1 ? "" : "s"}\n${lines.join("\n")}\n\n${note}`, RENDER_LIMITS.listBody);
    const list: WaPayload = {
        kind: "list",
        header: fit(dayHead(d), RENDER_LIMITS.header),
        body,
        button: PJP_LIST_BUTTON,
        rows: d.stops.slice(0, RENDER_LIMITS.rows).map(stopRow),
    };
    if (d.lock !== "past") {
        list.followUp = {
            kind: "buttons",
            body: d.lock === "today" ? "Aaj aur kahin jaana hai?" : `${shortDate(d.date)} mein aur kuch?`,
            buttons: [btn(id("add", d.date), "+ Add stop"), btn(id("week"), "Week dekho")],
        };
    }
    return list;
}

/** The week: one line per day, then a list of the days (tap → that day). */
export function renderPjpWeek(w: PjpWeek, lead = ""): WaPayload {
    const s = w.summary;
    const status = w.plan_status === "closed" ? "Closed" : w.plan_status === "active" ? "Active" : "Koi plan nahi";
    const pct = s.adherence_pct == null ? "" : ` · ${s.adherence_pct}%`;
    const head = `*PJP ${w.label}* · ${status}${w.plan_status ? ` · ${s.planned} planned · ${s.verified} ✅${pct}` : ""}`;
    const dayLines = w.days.map((d) => {
        const h = `${d.label.replace(/ \d+ \w+$/, "")} ${d.date.slice(8)}${d.lock === "today" ? " 🔒" : ""}`;
        if (d.off) return `${h}: Off – ${OFF_REASON_LABEL[d.off as keyof typeof OFF_REASON_LABEL] ?? d.off}`;
        if (d.stops.length === 0) return `${h}: —`;
        return `${h}: ${d.stops.map((x) => `${stopEmoji(x.status)} ${x.dealer_name} (${x.purpose_label})`).join(", ")}`;
    });
    // E-403: the week goes to the manager with the typed "PJP submit" (a list card has one button).
    const tail = w.plan_status === "active" ? "Din par tap karke stops dekho. Review ke liye bhejna ho to 'PJP submit' likho." : w.plan_status ? "Din par tap karke stops dekho." : "Day-wise likho (Mon – A, B; Tue – C) ya 'suggest karo'.";
    const body = fit(`${lead ? `${lead}\n` : ""}${head}\n${dayLines.join("\n")}\n\n${tail}\n${w.crm_url}`, RENDER_LIMITS.listBody);
    const rows: ListRow[] = w.days.map((d) => ({
        id: id("dm", d.date),
        title: fit(d.label, RENDER_LIMITS.rowTitle),
        description: fit(d.off ? `Off – ${d.off}` : d.stops.length ? `${d.stops.length} stop(s) · ${d.stops.filter((x) => x.status === "verified").length} ✅` : "koi stop nahi", RENDER_LIMITS.rowDescription),
    }));
    if (!w.plan_status) {
        return {
            kind: "buttons",
            body: fit(`${head}\n${dayLines.join("\n")}\n\n${tail}`, RENDER_LIMITS.previewBody),
            buttons: [btn(id("suggest"), "Suggest karo"), btn(id("write"), "Khud likhunga"), btn(id("leave"), "Is hafte leave")],
        };
    }
    return { kind: "list", header: fit(`PJP ${w.label}`, RENDER_LIMITS.header), body, button: DAY_LIST_BUTTON, rows };
}

export function renderPjpSuggestions(r: PjpSuggestions, lead = ""): WaPayload {
    if (r.rows.length === 0) {
        return { kind: "text", body: fit(`${lead ? `${lead}\n` : ""}${r.label} ke liye abhi koi suggestion nahi hai. Din ke hisaab se khud likh do (Mon – A, B; Tue – C).`, RENDER_LIMITS.text) };
    }
    const lines = r.rows.map((s, i) => `${i + 1}. ${s.dealer_name}${s.purpose_label ? ` · ${s.purpose_label}` : ""} – ${s.note}`);
    const body = `${lead ? `${lead}\n` : ""}*Suggestions · ${r.label}*\n${lines.join("\n")}\n\nJo chahiye uska number aur din likho (e.g. "1, 3 Mon; 2 Tue").`;
    return { kind: "text", body: fit(body, RENDER_LIMITS.report) };
}

export function renderDealerMatches(r: DealerMatches): WaPayload {
    if (r.total === 0) {
        // 5 Dec (Kartik): plain words, no explanation of where we looked.
        return { kind: "text", body: fit(`Lead not found: "${r.query}".\nYou can create a new lead or share the contact number to search.`, RENDER_LIMITS.text) };
    }
    const grp = (title: string, rows: DealerMatches["accounts"]) =>
        rows.length ? `*${title}*\n${rows.map((h) => `• ${h.name}${h.city ? `, ${h.city}` : ""}${h.last_visit ? ` · last visit ${shortDate(h.last_visit)}` : ""}`).join("\n")}` : null;
    const parts = [grp("Aapke dealers", r.accounts), grp("Aapki leads", r.leads), grp("Kisi ke paas nahi (aapke area mein) – add karne par aapke naam ho jayegi", r.unowned)].filter(Boolean);
    return { kind: "text", body: fit(`"${r.query}":\n${parts.join("\n")}\n\nKaunsa wala? Din aur purpose bhi batao.`, RENDER_LIMITS.report) };
}

export function renderLink(r: Link, lead = ""): WaPayload {
    const body = `${lead ? `${lead}\n` : ""}*${r.title}*${r.note ? `\n${r.note}` : ""}\n${r.url}`;
    return { kind: "text", body: fit(body, RENDER_LIMITS.text) };
}

/**
 * The PJP result of a turn, if any, as the message. `null` = nothing PJP to
 * render, or the model's words answer it better (dealer matches with text).
 */
export function renderPjpResult(result: ToolResult, text: string): WaPayload | null {
    const lead = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
    switch (result.kind) {
        case "pjp_week": {
            const day = result.focus_day ? result.days.find((d) => d.date === result.focus_day) : null;
            return day ? renderPjpDay(day, lead) : renderPjpWeek(result, lead);
        }
        case "pjp_suggestions":
            return renderPjpSuggestions(result, lead);
        case "dealer_matches":
            return text ? null : renderDealerMatches(result);
        case "link":
            return renderLink(result, lead);
        default:
            return null;
    }
}

// ── Stop card and its pick lists (taps) ─────────────────────────────────────

export type LastChange = { by: string | null; source: string | null; at: string | null } | null;

const SOURCE_TEXT: Record<string, string> = { whatsapp: "WhatsApp", crm: "CRM", auto: "system" };

/** One stop with what the ASM may do with it on its day. Today → Check-in + Cancel only (the lock). */
export function renderPjpStopCard(s: PjpStopSummary, lock: "past" | "today" | "open", last: LastChange): WaPayload {
    const lines = [`*${s.dealer_name}*`, `${shortDate(s.date)} · ${s.purpose_label} · ${stopEmoji(s.status)} ${s.status_label}`];
    if (s.remark) lines.push(s.remark);
    if (s.skip_reason) lines.push(`Reason: ${s.skip_reason}`);
    if (last) lines.push(`Last changed: ${last.by ?? (last.source === "auto" ? "system" : "–")} · ${SOURCE_TEXT[last.source ?? ""] ?? last.source ?? ""}${last.at ? ` · ${last.at}` : ""}`);
    if (lock === "today") lines.push("", LOCK_MESSAGE);
    if (lock === "past") lines.push("", PAST_MESSAGE);
    const body = fit(lines.join("\n"), RENDER_LIMITS.previewBody);
    if (s.status !== "planned" || lock === "past") {
        const canOutcome = ["verified", "partial", "off_plan"].includes(s.status) && lock !== "past";
        // E-403: "Visit report" = the ASM's voice note / words about the visit (the AI pulls out done / pending).
        return canOutcome
            ? { kind: "buttons", body, buttons: [btn(id("vr", s.stop_id), "🎤 Visit report"), btn(id("out", s.stop_id), "Outcome likho"), btn(id("dm", s.date), "Din dekho")] }
            : { kind: "text", body };
    }
    const buttons =
        lock === "today"
            ? [btn(id("ci", s.stop_id), "📍 Check-in"), btn(id("drop", s.stop_id), "Cancel (reason)")]
            : [btn(id("drop", s.stop_id), "Cancel"), btn(id("mv", s.stop_id), "Move"), btn(id("pp", s.stop_id), "Purpose")];
    return { kind: "buttons", body, buttons };
}

export function renderReasonList(s: PjpStopSummary): WaPayload {
    return {
        kind: "list",
        header: fit(`Cancel – ${s.dealer_name}`, RENDER_LIMITS.header),
        body: fit(`${s.dealer_name} (${shortDate(s.date)}) kyun cancel?`, RENDER_LIMITS.listBody),
        button: "Reason chuno",
        rows: DROP_REASONS.map((r) => ({ id: id("dr", s.stop_id, r), title: fit(DROP_REASON_LABEL[r], RENDER_LIMITS.rowTitle) })),
    };
}

export function renderMoveDays(s: PjpStopSummary, days: PjpDaySummary[]): WaPayload {
    const rows = days
        .filter((d) => d.lock === "open" && !d.off && d.date !== s.date)
        .map((d) => ({ id: id("mvd", s.stop_id, d.date), title: fit(d.label, RENDER_LIMITS.rowTitle), description: fit(`${d.stops.length} stop(s)`, RENDER_LIMITS.rowDescription) }));
    if (rows.length === 0) return { kind: "text", body: "Is hafte koi aur open din nahi hai – agle hafte ke liye naya stop add karo." };
    return {
        kind: "list",
        header: fit(`Move – ${s.dealer_name}`, RENDER_LIMITS.header),
        body: fit(`${s.dealer_name} ko ${shortDate(s.date)} se kis din le jaana hai?`, RENDER_LIMITS.listBody),
        button: "Din chuno",
        rows,
    };
}

export function renderPurposeList(s: PjpStopSummary): WaPayload {
    return {
        kind: "list",
        header: fit(`Purpose – ${s.dealer_name}`, RENDER_LIMITS.header),
        body: fit(`Abhi: ${s.purpose_label}. Naya purpose?`, RENDER_LIMITS.listBody),
        button: "Purpose chuno",
        rows: PJP_PURPOSES.map((p) => ({ id: id("ppv", s.stop_id, p), title: fit(PURPOSE_LABEL[p], RENDER_LIMITS.rowTitle) })),
    };
}

export function renderOffReasons(date: string): WaPayload {
    return {
        kind: "list",
        header: fit(`${shortDate(date)} Off`, RENDER_LIMITS.header),
        body: fit(`${shortDate(date)} kyun off?`, RENDER_LIMITS.listBody),
        button: "Reason chuno",
        rows: OFF_REASONS.map((r) => ({ id: id("ofr", date, r), title: fit(OFF_REASON_LABEL[r], RENDER_LIMITS.rowTitle) })),
    };
}

// ── Push cards (pjpJobs.ts) — the same ids, so a tap lands in pjpTaps.ts ───

export type PushCard = { payload: WaPayload; template: { bodyParams: string[]; buttons: string[] } };

/** Meta refuses newlines, tabs and 4+ spaces inside a template parameter. */
export function templateParam(s: string): string {
    return s.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
}

/** Monday 09:00: "let's plan the week" with the three ways in. */
// The TEMPLATE (pjp_week_prompt, submitted 4 Dec as a Utility reminder) has 3
// variables — week label, pending count, due count. No name and no greeting:
// with those Meta classed it as Marketing. The in-window interactive card may greet.
export function weekPromptCard(name: string, label: string, counts: { pending: number; due: number }): PushCard {
    const buttons = [id("suggest"), id("write"), id("leave")];
    const body = `Good morning ${name} 👋 Is hafte ${label} ka PJP banate hain.\nPending (pichle hafte ke) ${counts.pending} · Follow-up due ${counts.due}.\n\nSuggest karun, khud likhoge, ya is hafte leave?`;
    return {
        payload: { kind: "buttons", body: fit(body, RENDER_LIMITS.previewBody), buttons: [btn(buttons[0]!, "Suggest karo"), btn(buttons[1]!, "Khud likhunga"), btn(buttons[2]!, "Is hafte leave")] },
        template: { bodyParams: [templateParam(label), String(counts.pending), String(counts.due)], buttons },
    };
}

/** 19:00: tomorrow's stops — confirm, add, or open the day to change. */
export function tomorrowCard(date: string, stops: PjpStopSummary[]): PushCard {
    const label = shortDate(date);
    const list = stops.length ? stops.map((s) => `• ${s.dealer_name} (${s.purpose_label})`).join("\n") : "• koi stop nahi";
    const body = stops.length
        ? `Kal ${label} ka plan:\n${list}\n\nTheek hai? (Kal subah ke baad yeh stops sirf cancel ho sakte hain; naya stop add kar sakte ho.)`
        : `Kal ${label} ka koi stop nahi hai. Add karna hai ya kal off?`;
    const buttons = stops.length ? [id("ok", date), id("add", date), id("dm", date)] : [id("add", date), id("off", date), id("week")];
    const titles = stops.length ? ["Theek hai 👍", "+ Add stop", "Change"] : ["+ Add stop", "Kal Off", "Week dekho"];
    return {
        payload: { kind: "buttons", body: fit(body, RENDER_LIMITS.previewBody), buttons: buttons.map((b, i) => btn(b, titles[i]!)) },
        template: { bodyParams: [templateParam(label), templateParam(stops.length ? stops.map((s) => s.dealer_name).join(", ") : "koi stop nahi"), String(stops.length)], buttons },
    };
}

/** 07:00: today's stops with a Check-in button each (≤ 3), else a list. */
export function todayCard(date: string, stops: PjpStopSummary[]): PushCard {
    const label = shortDate(date);
    const planned = stops.filter((s) => s.status === "planned");
    const list = stops.map((s) => `• ${s.dealer_name} (${s.purpose_label})`).join("\n");
    const body = `🕖 Aaj ${label} – ${stops.length} stop${stops.length === 1 ? "" : "s"}\n${list}\n\nShop par pahunch ke Check-in dabao (live location + photo). Koi shop band mile to "PJP" likh ke naya stop add kar sakte ho.`;
    const buttons = planned.slice(0, 3).map((s) => id("ci", s.stop_id));
    const payload: WaPayload =
        planned.length > 0 && planned.length <= 3
            ? { kind: "buttons", body: fit(body, RENDER_LIMITS.previewBody), buttons: planned.map((s) => btn(id("ci", s.stop_id), `📍 ${s.dealer_name}`)) }
            : {
                  kind: "list",
                  header: fit(`Aaj ${label}`, RENDER_LIMITS.header),
                  body: fit(body, RENDER_LIMITS.listBody),
                  button: PJP_LIST_BUTTON,
                  rows: stops.slice(0, RENDER_LIMITS.rows).map(stopRow),
              };
    return { payload, template: { bodyParams: [templateParam(label), String(stops.length), templateParam(stops.map((s) => s.dealer_name).join(", "))], buttons: buttons.length ? buttons : [id("today")] } };
}

/** 19:00: a stop still "planned" at the end of its day — what happened? */
export function eodCard(s: PjpStopSummary): PushCard {
    const buttons = [id("eod", s.stop_id, "dukaan_band"), id("eod", s.stop_id, "kal_jaunga"), id("eod", s.stop_id, "visit_kiya_tha")];
    const body = `Aaj ${s.dealer_name} (${s.purpose_label}) ka check-in nahi aaya – kya hua?\n(Aur reason ke liye "PJP" likho aur stop kholo.)`;
    return {
        payload: { kind: "buttons", body: fit(body, RENDER_LIMITS.previewBody), buttons: [btn(buttons[0]!, "Dukaan band"), btn(buttons[1]!, "Kal jaunga"), btn(buttons[2]!, "Visit kiya tha")] },
        template: { bodyParams: [templateParam(s.dealer_name), templateParam(s.purpose_label)], buttons },
    };
}
